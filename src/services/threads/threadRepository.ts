import type { AgentRun } from "@beaver/agent-core/agents/types";
import { logger } from "@beaver/agent-core/platform/logger";
import type {
    ThreadModel,
    ThreadRunsResponse,
    ZoteroInstanceRef,
} from "@beaver/agent-core/types/threads";
import { ApiError } from "@beaver/agent-core/types/apiErrors";
import { classifyChatLoadError } from "./chatLoadError";
import type { LocalThreadStore, LocalThreadMeta } from "./localThreadStore";
import {
    isThreadInstanceMismatch,
    threadDataToThreadModel,
} from "./threadMatches";
import type {
    PinLock,
    ThreadData,
    ThreadItemFilter,
    ThreadListViewState,
    ThreadWriteStamp,
} from "./types";

export type {
    PinLock,
    ThreadData,
    ThreadListViewState,
    ThreadWriteStamp,
} from "./types";

interface LoadPageParams {
    key: string;
    query: string;
    scope?: ZoteroInstanceRef;
    includeOtherCount: boolean;
    force?: boolean;
}

export interface ThreadRepositorySnapshot {
    revision: number;
    entities: Map<string, ThreadData>;
    views: Map<string, ThreadListViewState>;
    generation: number;
    pinSeq: number;
    pins: Map<string, PinLock>;
}

export const PIN_LOCK_TTL_MS = 30000;

export function isPinPending(
    pins: Map<string, PinLock>,
    threadId: string,
): boolean {
    const lock = pins.get(threadId);
    return lock !== undefined && Date.now() - lock.claimedAt < PIN_LOCK_TTL_MS;
}

export const EMPTY_THREAD_VIEW: ThreadListViewState = {
    ids: [],
    cursor: null,
    hasMore: false,
    otherInstanceCount: null,
    pinnedLoadedAt: 0,
    status: "idle",
    error: null,
    loadedAt: 0,
};

export const THREAD_PAGE_SIZE = 15;
export const MAX_PINNED = 50;
export const THREAD_VIEW_TTL = 60000;

const DEFAULT_THREAD_TITLE = "New chat";

const EMPTY_RUNS_RESPONSE: ThreadRunsResponse = {
    runs: [],
    agent_actions: null,
    tail_run_id: null,
    activity: { state: "idle", run_id: null },
};

export function threadViewKey(params: {
    userId: string;
    query?: string;
    showAll: boolean;
    scope?: ZoteroInstanceRef | null;
    filter?: ThreadItemFilter | null;
}): string {
    const { userId, query = "", showAll, scope, filter } = params;
    if (filter) {
        return `${userId}|item:${filter.libraryId}:${filter.keys.join("+")}|${query}|unscoped`;
    }
    const scopePart = showAll
        ? "all"
        : `scoped:${scope?.zoteroUserId ?? ""}:${scope?.zoteroLocalId ?? ""}`;
    return `${userId}||${query}|${scopePart}`;
}

function mergeIds(existing: string[], incoming: string[]): string[] {
    if (incoming.length === 0) return existing;
    const seen = new Set(existing);
    const added = incoming.filter((id) => !seen.has(id));
    return added.length === 0 ? existing : [...existing, ...added];
}

export function sortThreadsByUpdatedAt(threads: ThreadData[]): ThreadData[] {
    return [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function resolveThreadView(
    view: ThreadListViewState,
    entities: Map<string, ThreadData>,
): ThreadData[] {
    const rows: ThreadData[] = [];
    for (const id of view.ids) {
        const entity = entities.get(id);
        if (entity) rows.push(entity);
    }
    return sortThreadsByUpdatedAt(rows);
}

export function selectPinnedThreads(
    entities: Map<string, ThreadData>,
    scope: ZoteroInstanceRef | null | undefined,
): ThreadData[] {
    const pinned: ThreadData[] = [];
    for (const thread of entities.values()) {
        if (thread.isPinned && !isThreadInstanceMismatch(scope ?? null, thread))
            pinned.push(thread);
    }
    return sortThreadsByUpdatedAt(pinned);
}

function threadEntityEquals(a: ThreadData | undefined, b: ThreadData): boolean {
    if (!a) return false;
    return (
        a.id === b.id &&
        a.name === b.name &&
        a.createdAt === b.createdAt &&
        a.updatedAt === b.updatedAt &&
        (a.zoteroUserId ?? null) === (b.zoteroUserId ?? null) &&
        (a.zoteroLocalId ?? null) === (b.zoteroLocalId ?? null) &&
        a.isPinned === b.isPinned &&
        (a.agentName ?? null) === (b.agentName ?? null)
    );
}

/**
 * Plugin-owned SQLite thread repository and reactive projection store.
 * Reads and writes flow directly through `LocalThreadStore` and keep
 * `Zotero.Beaver.presence` synchronized across open windows.
 */
export class ThreadRepository {
    private store: LocalThreadStore | null = null;
    private revision = 0;
    private invalidationSeq = 0;
    private viewLoadSeq = 0;
    private writeSeq = 0;
    private deleted = new Set<string>();
    private entityWriteSeq = new Map<string, number>();
    private writeTails = new Map<string, Promise<unknown>>();
    private entities = new Map<string, ThreadData>();
    private views = new Map<string, ThreadListViewState>();
    private readonly generation = 0;
    private readonly pinSeq = 0;
    private readonly pins = new Map<string, PinLock>();
    private inFlight = new Set<string>();
    private listeners = new Set<(snapshot: ThreadRepositorySnapshot) => void>();

    /** Wire the repository to its `LocalThreadStore` after `beaverDB.initDatabase`. */
    public start(store: LocalThreadStore): void {
        this.store = store;
        this.deleted.clear();
        if (this.views.size > 0) {
            this.invalidateViews();
        }
    }

    public getSnapshot(): ThreadRepositorySnapshot {
        return {
            revision: this.revision,
            entities: new Map(
                [...this.entities].map(([id, value]) => [id, { ...value }]),
            ),
            views: new Map(
                [...this.views].map(([id, value]) => [
                    id,
                    {
                        ...value,
                        ids: [...value.ids],
                        error: value.error ? { ...value.error } : null,
                    },
                ]),
            ),
            generation: this.generation,
            pinSeq: this.pinSeq,
            pins: new Map(
                [...this.pins].map(([id, value]) => [id, { ...value }]),
            ),
        };
    }

    public subscribe(
        listener: (snapshot: ThreadRepositorySnapshot) => void,
    ): () => void {
        this.listeners.add(listener);
        listener(this.getSnapshot());
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emit(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(this.getSnapshot());
            } catch (error) {
                logger(`Thread projection: ${error}`, 1);
            }
        }
    }

    private isThreadDeleted(threadId: string): boolean {
        return (
            this.deleted.has(threadId) ||
            (Zotero.Beaver?.presence
                ?.getSnapshot()
                .deleted.includes(threadId) ??
                false)
        );
    }

    private bumpThreadWriteSeq(threadId: string): number {
        const seq = ++this.writeSeq;
        this.entityWriteSeq.set(threadId, seq);
        return seq;
    }

    private withThreadWrite<T>(
        threadId: string,
        operation: () => Promise<T>,
    ): Promise<T> {
        const previous = this.writeTails.get(threadId);
        const result = previous
            ? previous.catch(() => {}).then(operation)
            : operation();
        this.writeTails.set(threadId, result);
        void result
            .finally(() => {
                if (this.writeTails.get(threadId) === result) {
                    this.writeTails.delete(threadId);
                }
            })
            .catch(() => {});
        return result;
    }

    private async awaitPendingWrites(threadId?: string): Promise<void> {
        if (threadId !== undefined) {
            const pending = this.writeTails.get(threadId);
            if (pending) {
                await pending.catch(() => {});
            }
            return;
        }
        while (this.writeTails.size > 0) {
            const pending = [...this.writeTails.values()];
            await Promise.allSettled(pending);
            const next = [...this.writeTails.values()];
            if (next.length === 0 || next.every((p) => pending.includes(p))) {
                break;
            }
        }
    }

    private buildInvalidatedViews(
        removeThreadId?: string,
    ): Map<string, ThreadListViewState> {
        const invalidatedAt = -++this.invalidationSeq;
        const nextViews = new Map<string, ThreadListViewState>();
        for (const [key, view] of this.views) {
            nextViews.set(key, {
                ...view,
                ids: removeThreadId
                    ? view.ids.filter((id) => id !== removeThreadId)
                    : view.ids,
                loadedAt: invalidatedAt,
                pinnedLoadedAt: invalidatedAt,
            });
        }
        return nextViews;
    }

    private patchView(
        key: string,
        patch: (view: ThreadListViewState) => ThreadListViewState,
    ): void {
        const next = new Map(this.views);
        next.set(key, patch(this.views.get(key) ?? EMPTY_THREAD_VIEW));
        this.views = next;
        this.emit();
    }

    private upsertEntitiesFromRead(
        rows: ThreadData[],
        readStartSeq: number,
    ): void {
        if (rows.length === 0) return;
        const next = new Map(this.entities);
        let changed = false;
        for (const thread of rows) {
            if (this.isThreadDeleted(thread.id)) continue;
            if ((this.entityWriteSeq.get(thread.id) ?? 0) > readStartSeq) {
                continue;
            }
            const copy = { ...thread };
            if (!threadEntityEquals(next.get(thread.id), copy)) {
                next.set(thread.id, copy);
                changed = true;
            }
        }
        if (changed) {
            this.entities = next;
            this.emit();
        }
    }

    private async runViewLoad(options: {
        label: string;
        key: string;
        requestKey: string;
        skip: (view: ThreadListViewState) => boolean;
        tracksStatus?: boolean;
        run: (
            store: LocalThreadStore,
            view: ThreadListViewState,
        ) => Promise<(view: ThreadListViewState) => ThreadListViewState>;
    }): Promise<void> {
        const {
            label,
            key,
            requestKey,
            skip,
            tracksStatus = true,
            run,
        } = options;
        const store = this.store;
        if (!store) return;
        const view = this.views.get(key) ?? EMPTY_THREAD_VIEW;
        if (skip(view)) return;
        if (this.inFlight.has(requestKey)) return;

        this.inFlight.add(requestKey);
        const startRevision = this.revision;
        try {
            if (tracksStatus) {
                this.patchView(key, (v) => ({ ...v, status: "loading" }));
            }
            await this.awaitPendingWrites();
            const patch = await run(store, view);
            if (this.store !== store) return;
            this.patchView(key, (v) => {
                const result = patch(v);
                if (this.revision === startRevision) {
                    return result;
                }
                const invalidatedAt = -++this.invalidationSeq;
                return {
                    ...result,
                    loadedAt: invalidatedAt,
                    pinnedLoadedAt: invalidatedAt,
                };
            });
        } catch (error) {
            logger(`${label}: ${error}`, 1);
            if (tracksStatus && this.store === store) {
                this.patchView(key, (v) => ({
                    ...v,
                    status: "error",
                    error: classifyChatLoadError(error),
                }));
            }
        } finally {
            this.inFlight.delete(requestKey);
        }
    }

    public async loadThreadPage({
        key,
        query,
        scope,
        includeOtherCount,
        force = false,
    }: LoadPageParams): Promise<void> {
        scope = scope ? { ...scope } : undefined;
        return this.runViewLoad({
            label: "loadThreadPageAtom",
            key,
            requestKey: `${key}|page`,
            skip: (view) =>
                !force && view.status === "ready" && view.loadedAt > 0,
            run: async (store) => {
                const readStartSeq = this.writeSeq;
                const result = await store.listThreads({
                    query,
                    limit: THREAD_PAGE_SIZE,
                    offset: 0,
                    scope,
                });
                const rows = result.threads.filter(
                    (t) => !this.isThreadDeleted(t.id),
                );
                this.upsertEntitiesFromRead(rows, readStartSeq);
                const nextCursor = result.hasMore ? String(rows.length) : null;
                return (v) => ({
                    ...v,
                    ids: rows.map((t) => t.id),
                    cursor: nextCursor,
                    hasMore: result.hasMore,
                    otherInstanceCount: includeOtherCount
                        ? result.otherInstanceCount
                        : v.otherInstanceCount,
                    status: "ready",
                    error: null,
                    loadedAt: ++this.viewLoadSeq,
                });
            },
        });
    }

    public async loadMoreThreads({
        key,
        query,
        scope,
    }: {
        key: string;
        query: string;
        scope?: ZoteroInstanceRef;
    }): Promise<void> {
        scope = scope ? { ...scope } : undefined;
        return this.runViewLoad({
            label: "loadMoreThreadsAtom",
            key,
            requestKey: `${key}|page`,
            skip: (view) => !view.hasMore || !view.cursor,
            run: async (store, view) => {
                const parsedOffset = view.cursor
                    ? Number.parseInt(view.cursor, 10)
                    : Number.NaN;
                const offset =
                    Number.isFinite(parsedOffset) && parsedOffset >= 0
                        ? parsedOffset
                        : view.ids.length;
                const readStartSeq = this.writeSeq;
                const result = await store.listThreads({
                    query,
                    limit: THREAD_PAGE_SIZE,
                    offset,
                    scope,
                });
                const rows = result.threads.filter(
                    (t) => !this.isThreadDeleted(t.id),
                );
                this.upsertEntitiesFromRead(rows, readStartSeq);
                const nextCursor = result.hasMore
                    ? String(offset + rows.length)
                    : null;
                return (v) => ({
                    ...v,
                    ids: mergeIds(
                        v.ids,
                        rows.map((t) => t.id),
                    ),
                    cursor: nextCursor,
                    hasMore: result.hasMore,
                    status: "ready",
                    error: null,
                    loadedAt: ++this.viewLoadSeq,
                });
            },
        });
    }

    public async loadPinnedThreads({
        key,
        scope,
        force = false,
    }: {
        key: string;
        scope?: ZoteroInstanceRef;
        force?: boolean;
    }): Promise<void> {
        scope = scope ? { ...scope } : undefined;
        return this.runViewLoad({
            label: "loadPinnedThreadsAtom",
            key,
            requestKey: `${key}|pinned`,
            tracksStatus: false,
            skip: (view) => !force && view.pinnedLoadedAt > 0,
            run: async (store) => {
                const readStartSeq = this.writeSeq;
                const rows = (await store.listPinnedThreads(scope)).filter(
                    (t) => !this.isThreadDeleted(t.id),
                );
                this.upsertEntitiesFromRead(rows, readStartSeq);
                const stillPinned = new Set(rows.map((t) => t.id));
                const next = new Map(this.entities);
                let changed = false;
                for (const [id, thread] of next) {
                    if (!thread.isPinned || stillPinned.has(id)) continue;
                    if (isThreadInstanceMismatch(scope ?? null, thread))
                        continue;
                    if ((this.entityWriteSeq.get(id) ?? 0) > readStartSeq) {
                        continue;
                    }
                    next.set(id, { ...thread, isPinned: false });
                    changed = true;
                }
                if (changed) {
                    this.entities = next;
                    this.emit();
                }
                return (v) => ({ ...v, pinnedLoadedAt: ++this.viewLoadSeq });
            },
        });
    }

    public async loadThreadsByItem({
        key,
        filter,
        force = false,
    }: {
        key: string;
        filter: ThreadItemFilter;
        force?: boolean;
    }): Promise<void> {
        filter = { ...filter, keys: [...filter.keys] };
        return this.runViewLoad({
            label: "loadThreadsByItemAtom",
            key,
            requestKey: `${key}|by-item`,
            skip: (view) =>
                !force && view.status === "ready" && view.loadedAt > 0,
            run: async (store) => {
                const readStartSeq = this.writeSeq;
                const rows = (await store.findThreadsByItem(filter)).filter(
                    (t) => !this.isThreadDeleted(t.id),
                );
                this.upsertEntitiesFromRead(rows, readStartSeq);
                return (v) => ({
                    ...v,
                    ids: rows.map((t) => t.id),
                    cursor: null,
                    hasMore: false,
                    status: "ready",
                    error: null,
                    loadedAt: ++this.viewLoadSeq,
                });
            },
        });
    }

    public async getThread(id: string): Promise<ThreadModel> {
        await this.awaitPendingWrites(id);
        const store = this.store;
        if (!store) {
            throw new Error("Local thread store is not initialized");
        }
        if (this.isThreadDeleted(id)) {
            throw new ApiError(404, "Not Found", `Thread not found: ${id}`);
        }
        const readStartSeq = this.writeSeq;
        const row = await store.getThread(id);
        if (!this.store) {
            throw new Error("Local thread store is not initialized");
        }
        if (!row || this.isThreadDeleted(id)) {
            throw new ApiError(404, "Not Found", `Thread not found: ${id}`);
        }
        this.upsertEntitiesFromRead([row], readStartSeq);
        const current = this.entities.get(id) ?? row;
        return threadDataToThreadModel(current);
    }

    public async getLocalThreadRuns(
        threadId: string,
    ): Promise<ThreadRunsResponse> {
        await this.awaitPendingWrites(threadId);
        const store = this.store;
        if (!store || this.isThreadDeleted(threadId)) {
            return {
                runs: [],
                agent_actions: null,
                tail_run_id: null,
                activity: { state: "idle", run_id: null },
            };
        }
        return store.getThreadRuns(threadId);
    }

    /**
     * Synchronously update repository snapshots and `Zotero.Beaver.presence`,
     * then transactionally persist the thread/run/items to SQLite.
     * Refuses to recreate a thread that has been deleted here or in `presence`.
     */
    public saveLocalRun(meta: LocalThreadMeta, run: AgentRun): Promise<void> {
        const threadId = meta.threadId;
        if (this.isThreadDeleted(threadId)) {
            return Promise.resolve();
        }
        const store = this.store;
        const now = new Date().toISOString();
        const existing = this.entities.get(threadId);
        const fallbackTitle = meta.initialTitle.trim() || DEFAULT_THREAD_TITLE;
        const name = existing?.name?.trim() ? existing.name : fallbackTitle;
        const runCreatedAt = run.created_at || now;
        const candidateUpdatedAt = run.completed_at || run.created_at || now;
        const updatedAt =
            existing && existing.updatedAt > candidateUpdatedAt
                ? existing.updatedAt
                : candidateUpdatedAt;

        const nextEntity: ThreadData = {
            id: threadId,
            name,
            createdAt: existing?.createdAt ?? runCreatedAt,
            updatedAt,
            zoteroUserId: existing?.zoteroUserId ?? meta.zoteroUserId ?? null,
            zoteroLocalId:
                existing?.zoteroLocalId ?? meta.zoteroLocalId ?? null,
            isPinned: existing?.isPinned ?? false,
            agentName:
                existing?.agentName ?? meta.agentName ?? run.agent_name ?? null,
            awaitingInput: null,
        };

        this.bumpThreadWriteSeq(threadId);
        this.revision++;
        const nextEntities = new Map(this.entities);
        nextEntities.set(threadId, nextEntity);
        this.entities = nextEntities;
        this.views = this.buildInvalidatedViews();
        this.emit();
        Zotero.Beaver?.presence?.invalidate(threadId);

        if (!store) {
            return Promise.resolve();
        }

        return this.withThreadWrite(threadId, async () => {
            if (this.isThreadDeleted(threadId)) return;
            const saved = await store.upsertThreadAndRun(meta, run);
            if (this.isThreadDeleted(threadId)) return;
            const copy = { ...saved };
            if (!threadEntityEquals(this.entities.get(threadId), copy)) {
                const synced = new Map(this.entities);
                synced.set(threadId, copy);
                this.entities = synced;
                this.emit();
            }
        });
    }

    /**
     * Persist local Retry / Regenerate run removals to SQLite, invalidate
     * views, and notify `Zotero.Beaver.presence` so other windows reload.
     */
    public truncateLocalRuns(
        threadId: string,
        deletedRunIds: string[],
    ): Promise<void> {
        if (this.isThreadDeleted(threadId)) {
            return Promise.resolve();
        }
        const uniqueIds = Array.from(new Set(deletedRunIds.filter(Boolean)));
        if (uniqueIds.length === 0) {
            return Promise.resolve();
        }
        const store = this.store;
        this.bumpThreadWriteSeq(threadId);
        this.invalidateViews();
        Zotero.Beaver?.presence?.invalidate(threadId);

        if (!store) {
            return Promise.resolve();
        }

        return this.withThreadWrite(threadId, async () => {
            if (this.isThreadDeleted(threadId)) return;
            await store.truncateRuns(threadId, uniqueIds);
        });
    }

    public renameThread(id: string, name: string): Promise<void> {
        const trimmed = name.trim();
        if (!trimmed) {
            return Promise.reject(new Error("Thread name cannot be empty"));
        }
        if (this.isThreadDeleted(id)) {
            return Promise.reject(new Error("Chat is no longer available"));
        }
        const store = this.store;
        return this.withThreadWrite(id, async () => {
            if (!store || this.isThreadDeleted(id)) {
                throw new Error("Chat is no longer available");
            }
            const updated = await store.renameThread(id, trimmed);
            if (this.isThreadDeleted(id)) {
                throw new Error("Chat is no longer available");
            }
            this.bumpThreadWriteSeq(id);
            this.revision++;
            const nextEntities = new Map(this.entities);
            nextEntities.set(id, { ...updated });
            this.entities = nextEntities;
            this.views = this.buildInvalidatedViews();
            this.emit();
        });
    }

    public async setThreadPinned({
        threadId,
        pinned,
        viewKey,
    }: {
        threadId: string;
        pinned: boolean;
        viewKey?: string;
    }): Promise<boolean> {
        if (this.isThreadDeleted(threadId)) return false;
        const store = this.store;
        if (!store) return false;

        try {
            return await this.withThreadWrite(threadId, async () => {
                if (this.isThreadDeleted(threadId)) return false;
                const updated = await store.setThreadPinned(threadId, pinned);
                if (this.isThreadDeleted(threadId)) return false;
                this.bumpThreadWriteSeq(threadId);
                this.revision++;
                const nextEntities = new Map(this.entities);
                nextEntities.set(threadId, { ...updated });
                const nextViews = this.buildInvalidatedViews();
                if (!updated.isPinned && viewKey) {
                    const existingView = nextViews.get(viewKey);
                    if (existingView) {
                        nextViews.set(viewKey, {
                            ...existingView,
                            ids: mergeIds(existingView.ids, [threadId]),
                        });
                    }
                }
                this.entities = nextEntities;
                this.views = nextViews;
                this.emit();
                return updated.isPinned === pinned;
            });
        } catch (error) {
            logger(`setThreadPinnedAtom: ${error}`, 1);
            return false;
        }
    }

    public deleteThread(
        id: string,
        windowId: string,
        generation: number,
    ): Promise<void> {
        const presence = Zotero.Beaver?.presence;
        const claim = presence
            ? presence.claim(windowId, id, generation)
            : null;
        if (presence && !claim) {
            return Promise.reject(
                Object.assign(new Error("Responding in another window"), {
                    code: "thread_busy",
                }),
            );
        }
        const store = this.store;
        return this.withThreadWrite(id, async () => {
            if (presence && claim && !presence.owns(claim)) {
                throw new Error("Chat operation was canceled");
            }
            this.deleted.add(id);
            try {
                if (store) {
                    await store.deleteThread(id);
                }
            } catch (error) {
                if (!(presence?.getSnapshot().deleted.includes(id) ?? false)) {
                    this.deleted.delete(id);
                }
                throw error;
            }
            this.bumpThreadWriteSeq(id);
            this.revision++;
            const nextEntities = new Map(this.entities);
            nextEntities.delete(id);
            this.entities = nextEntities;
            this.views = this.buildInvalidatedViews(id);
            this.emit();
            presence?.invalidate(id, true);
        }).finally(() => {
            if (presence && claim) {
                presence.release(claim);
            }
        });
    }

    public markThreadDeleted(id: string): void {
        this.deleted.add(id);
        this.bumpThreadWriteSeq(id);
        this.revision++;
        const nextEntities = new Map(this.entities);
        nextEntities.delete(id);
        this.entities = nextEntities;
        this.views = this.buildInvalidatedViews(id);
        this.emit();
        Zotero.Beaver?.presence?.invalidate(id, true);
    }

    public patchThread(id: string, patch: Partial<ThreadData>): void {
        if (this.isThreadDeleted(id)) return;
        const existing = this.entities.get(id);
        if (!existing) return;
        this.bumpThreadWriteSeq(id);
        this.revision++;
        const next = new Map(this.entities);
        next.set(id, { ...existing, ...patch, id });
        this.entities = next;
        this.emit();
    }

    public invalidateViews(): void {
        this.revision++;
        this.views = this.buildInvalidatedViews();
        this.emit();
    }

    /** Drain all pending SQLite thread writes (e.g. before closing the DB on shutdown). */
    public flushPendingWrites(): Promise<void> {
        return this.awaitPendingWrites();
    }

    public dispose(): void {
        this.store = null;
        this.listeners.clear();
        this.revision++;
        this.entities = new Map();
        this.views = new Map();
        this.inFlight.clear();
        this.entityWriteSeq.clear();
    }
}
