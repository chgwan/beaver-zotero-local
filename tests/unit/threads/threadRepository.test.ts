import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun } from "@beaver/agent-core/agents/types";
import { ApiError } from "@beaver/agent-core/types/apiErrors";
import { MockDBConnection } from "../../mocks/mockDBConnection";
import { BeaverDB } from "../../../src/services/database";
import { LocalThreadStore } from "../../../src/services/threads/localThreadStore";
import { ThreadPresence } from "../../../src/services/threads/threadPresence";
import {
    ThreadRepository,
    THREAD_PAGE_SIZE,
    type ThreadRepositorySnapshot,
} from "../../../src/services/threads/threadRepository";

vi.mock("../../../src/utils/prefs", () => ({
    getPref: vi.fn(() => "0.28.0"),
    setPref: vi.fn(),
    clearPref: vi.fn(),
}));

function makeRun(overrides: Partial<AgentRun> = {}): AgentRun {
    const id = overrides.id ?? "run-1";
    return {
        id,
        user_id: "local",
        thread_id: overrides.thread_id ?? "t-1",
        agent_name: "beaver",
        user_prompt: {
            content: "Summarize this paper",
        },
        status: "completed",
        model_messages: [
            {
                kind: "request",
                run_id: id,
                parts: [
                    {
                        part_kind: "user-prompt",
                        content: "Summarize this paper",
                    },
                ],
                instructions: "",
            },
            {
                kind: "response",
                run_id: id,
                parts: [{ part_kind: "text", content: "Summary output." }],
            },
        ],
        model_name: "gpt-4o",
        created_at: "2026-12-01T10:00:00.000Z",
        completed_at: "2026-12-01T10:00:05.000Z",
        consent_to_share: false,
        ...overrides,
    };
}

describe("ThreadRepository (SQLite-backed)", () => {
    let conn: MockDBConnection;
    let db: BeaverDB;
    let store: LocalThreadStore;
    let presence: ThreadPresence;
    let repo: ThreadRepository;

    beforeEach(async () => {
        vi.clearAllMocks();
        conn = new MockDBConnection();
        db = new BeaverDB(conn);
        await db.initDatabase("0.28.0");
        store = new LocalThreadStore(db);
        presence = new ThreadPresence();
        repo = new ThreadRepository();
        (Zotero as any).Beaver = {
            ...(Zotero as any).Beaver,
            threads: repo,
            presence,
            localMode: true,
        };
        repo.start(store);
    });

    afterEach(async () => {
        repo.dispose();
        presence.dispose();
        await conn.closeDatabase();
    });

    it("updates repository snapshots synchronously and notifies presence on saveLocalRun, while refusing to resurrect threads deleted in presence", async () => {
        const snapshots: ThreadRepositorySnapshot[] = [];
        const presenceSnapshots: number[] = [];
        repo.subscribe((s) => snapshots.push(s));
        presence.subscribe((s) =>
            presenceSnapshots.push(s.history["t-sync"] ?? 0),
        );

        const run = makeRun({ id: "run-sync", thread_id: "t-sync" });
        const pending = repo.saveLocalRun(
            {
                threadId: "t-sync",
                initialTitle: "Synchronous title",
                zoteroUserId: "u1",
                zoteroLocalId: "l1",
                agentName: "beaver",
            },
            run,
        );

        // Synchronous update before awaiting SQLite persistence.
        const immediate = repo.getSnapshot();
        expect(immediate.entities.get("t-sync")).toMatchObject({
            id: "t-sync",
            name: "Synchronous title",
            zoteroUserId: "u1",
            zoteroLocalId: "l1",
            isPinned: false,
            agentName: "beaver",
        });
        expect(snapshots.at(-1)?.entities.get("t-sync")?.name).toBe(
            "Synchronous title",
        );
        expect(presence.getSnapshot().history["t-sync"]).toBeGreaterThan(0);
        expect(presenceSnapshots.at(-1)).toBeGreaterThan(0);

        await pending;

        const stored = await store.getThread("t-sync");
        expect(stored?.name).toBe("Synchronous title");
        const loadedRuns = await repo.getLocalThreadRuns("t-sync");
        expect(loadedRuns.runs.map((r) => r.id)).toEqual(["run-sync"]);

        // Now mark another thread deleted directly in ThreadPresence (e.g. from another surface)
        presence.invalidate("t-deleted-in-presence", true);
        await repo.saveLocalRun(
            {
                threadId: "t-deleted-in-presence",
                initialTitle: "Should never resurrect",
            },
            makeRun({
                id: "run-resurrect",
                thread_id: "t-deleted-in-presence",
            }),
        );

        expect(repo.getSnapshot().entities.has("t-deleted-in-presence")).toBe(
            false,
        );
        expect(await store.getThread("t-deleted-in-presence")).toBeNull();
        expect(
            (await repo.getLocalThreadRuns("t-deleted-in-presence")).runs,
        ).toEqual([]);
    });

    it("preserves user rename via renameThread when a subsequent saveLocalRun arrives", async () => {
        await repo.saveLocalRun(
            {
                threadId: "t-rename",
                initialTitle: "Initial prompt snippet",
            },
            makeRun({
                id: "run-1",
                thread_id: "t-rename",
                created_at: "2026-12-01T10:00:00.000Z",
                completed_at: "2026-12-01T10:00:05.000Z",
            }),
        );

        await repo.loadThreadPage({
            key: "local||scoped::",
            query: "",
            includeOtherCount: false,
        });
        const historyRevBeforeRename =
            presence.getSnapshot().history["t-rename"] ?? 0;

        await repo.renameThread("t-rename", "Custom Paper Notes");

        expect(repo.getSnapshot().entities.get("t-rename")?.name).toBe(
            "Custom Paper Notes",
        );
        expect(
            repo.getSnapshot().views.get("local||scoped::")!.loadedAt,
        ).toBeLessThan(0);
        // Renaming metadata must not mark the open window's message history stale.
        expect(presence.getSnapshot().history["t-rename"]).toBe(
            historyRevBeforeRename,
        );

        const turn2Pending = repo.saveLocalRun(
            {
                threadId: "t-rename",
                initialTitle: "Follow-up prompt that should not overwrite",
            },
            makeRun({
                id: "run-2",
                thread_id: "t-rename",
                created_at: "2026-12-01T10:01:00.000Z",
                completed_at: "2026-12-01T10:01:10.000Z",
            }),
        );

        expect(repo.getSnapshot().entities.get("t-rename")?.name).toBe(
            "Custom Paper Notes",
        );
        await turn2Pending;

        expect(repo.getSnapshot().entities.get("t-rename")?.name).toBe(
            "Custom Paper Notes",
        );
        expect((await store.getThread("t-rename"))?.name).toBe(
            "Custom Paper Notes",
        );
        expect(
            (await repo.getLocalThreadRuns("t-rename")).runs.map((r) => r.id),
        ).toEqual(["run-1", "run-2"]);
    });

    it("persists deleteThread and truncateLocalRuns to LocalThreadStore and invalidates Zotero.Beaver.presence for second viewer windows", async () => {
        await repo.saveLocalRun(
            { threadId: "t-1", initialTitle: "Chat 1" },
            makeRun({ id: "r1", thread_id: "t-1" }),
        );
        await repo.saveLocalRun(
            { threadId: "t-1", initialTitle: "Chat 1" },
            makeRun({ id: "r2", thread_id: "t-1" }),
        );
        await repo.saveLocalRun(
            { threadId: "t-1", initialTitle: "Chat 1" },
            makeRun({ id: "r3", thread_id: "t-1" }),
        );

        await repo.loadThreadPage({
            key: "view-1",
            query: "",
            includeOtherCount: false,
        });
        presence.view("win-2", "t-1");
        const revBeforeTruncate = presence.getSnapshot().history["t-1"] ?? 0;

        await repo.truncateLocalRuns("t-1", ["r2", "r3"]);

        expect(presence.getSnapshot().history["t-1"]).toBeGreaterThan(
            revBeforeTruncate,
        );
        expect(repo.getSnapshot().views.get("view-1")!.loadedAt).toBeLessThan(
            0,
        );
        const afterTruncate = await repo.getLocalThreadRuns("t-1");
        expect(afterTruncate.runs.map((r) => r.id)).toEqual(["r1"]);
        expect(afterTruncate.tail_run_id).toBe("r1");

        // Deleting while another window owns the writer claim is rejected.
        const claim = presence.claim("win-2", "t-1", 0)!;
        await expect(
            repo.deleteThread("t-1", "win-1", 0),
        ).rejects.toMatchObject({ code: "thread_busy" });
        expect(await store.getThread("t-1")).not.toBeNull();
        presence.release(claim);

        // Once unowned, deleteThread removes from SQLite, repository, and presence.
        await repo.deleteThread("t-1", "win-1", 0);

        expect(presence.getSnapshot().deleted).toContain("t-1");
        expect(presence.claim("win-2", "t-1", 0)).toBeNull();
        expect(repo.getSnapshot().entities.has("t-1")).toBe(false);
        expect(repo.getSnapshot().views.get("view-1")!.ids).not.toContain(
            "t-1",
        );
        expect(repo.getSnapshot().views.get("view-1")!.loadedAt).toBeLessThan(
            0,
        );
        expect(await store.getThread("t-1")).toBeNull();
        expect((await repo.getLocalThreadRuns("t-1")).runs).toEqual([]);

        // Subsequent saveLocalRun for the deleted thread is rejected.
        await repo.saveLocalRun(
            { threadId: "t-1", initialTitle: "Late write" },
            makeRun({ id: "r4", thread_id: "t-1" }),
        );
        expect(await store.getThread("t-1")).toBeNull();
        expect(repo.getSnapshot().entities.has("t-1")).toBe(false);
    });

    it("supports offset pagination, search, pinned threads, item filters, and getThread against SQLite without 60s TTL refetch loops", async () => {
        const listSpy = vi.spyOn(store, "listThreads");
        for (let i = 1; i <= THREAD_PAGE_SIZE + 2; i++) {
            const id = `t-${String(i).padStart(2, "0")}`;
            await repo.saveLocalRun(
                {
                    threadId: id,
                    initialTitle:
                        i === 1 ? "Special Search Target" : `Thread ${i}`,
                    zoteroLocalId: "local-a",
                },
                makeRun({
                    id: `r-${id}`,
                    thread_id: id,
                    created_at: `2026-12-01T10:${String(i).padStart(2, "0")}:00.000Z`,
                    completed_at: `2026-12-01T10:${String(i).padStart(2, "0")}:05.000Z`,
                    user_prompt: {
                        content: "Prompt",
                        ...(i === 2
                            ? {
                                  attachments: [
                                      {
                                          type: "source",
                                          library_id: 1,
                                          library_ref: "u",
                                          zotero_key: "ITEM0002",
                                          include: "fulltext",
                                      },
                                  ],
                              }
                            : {}),
                    },
                }),
            );
        }

        const key = "local||scoped::";
        await repo.loadThreadPage({
            key,
            query: "",
            scope: { zoteroLocalId: "local-a" },
            includeOtherCount: true,
        });

        const page1 = repo.getSnapshot().views.get(key)!;
        expect(page1.ids).toHaveLength(THREAD_PAGE_SIZE);
        expect(page1.hasMore).toBe(true);
        expect(page1.cursor).not.toBeNull();
        expect(page1.loadedAt).toBeGreaterThan(0);

        // Calling loadThreadPage again without force does NOT re-query SQLite once loaded.
        await repo.loadThreadPage({
            key,
            query: "",
            scope: { zoteroLocalId: "local-a" },
            includeOtherCount: true,
        });
        expect(listSpy).toHaveBeenCalledTimes(1);

        await repo.loadMoreThreads({
            key,
            query: "",
            scope: { zoteroLocalId: "local-a" },
        });
        const page2 = repo.getSnapshot().views.get(key)!;
        expect(page2.ids).toHaveLength(THREAD_PAGE_SIZE + 2);
        expect(page2.hasMore).toBe(false);
        expect(page2.cursor).toBeNull();

        // Search
        await repo.loadThreadPage({
            key: "search",
            query: "Target",
            includeOtherCount: false,
        });
        expect(repo.getSnapshot().views.get("search")!.ids).toEqual(["t-01"]);

        // Pin & unpin
        expect(
            await repo.setThreadPinned({
                threadId: "t-01",
                pinned: true,
                viewKey: key,
            }),
        ).toBe(true);
        await repo.loadPinnedThreads({
            key,
            scope: { zoteroLocalId: "local-a" },
        });
        expect(repo.getSnapshot().entities.get("t-01")?.isPinned).toBe(true);

        // By-item lookup
        await repo.loadThreadsByItem({
            key: "by-item",
            filter: {
                libraryId: 1,
                libraryRef: "u",
                itemKey: "ITEM0002",
                keys: ["ITEM0002"],
                itemType: "journalArticle",
                label: "Paper 2",
            },
        });
        expect(repo.getSnapshot().views.get("by-item")!.ids).toEqual(["t-02"]);

        // getThread returns ThreadModel compatible fields & updates entities
        const model = await repo.getThread("t-01");
        expect(model).toMatchObject({
            id: "t-01",
            name: "Special Search Target",
            starred: true,
            zotero_local_id: "local-a",
        });
        await expect(repo.getThread("does-not-exist")).rejects.toSatisfy(
            (err: unknown) => err instanceof ApiError && err.status === 404,
        );
    });

    it("flushPendingWrites waits for all in-flight and queued SQLite writes before resolving", async () => {
        let releaseFirst!: () => void;
        let releaseSecond!: () => void;
        const originalUpsert = store.upsertThreadAndRun.bind(store);
        let callCount = 0;
        vi.spyOn(store, "upsertThreadAndRun").mockImplementation(
            async (meta, run) => {
                callCount++;
                if (callCount === 1) {
                    await new Promise<void>((resolve) => {
                        releaseFirst = resolve;
                    });
                } else if (callCount === 2) {
                    await new Promise<void>((resolve) => {
                        releaseSecond = resolve;
                    });
                }
                return originalUpsert(meta, run);
            },
        );

        void repo.saveLocalRun(
            { threadId: "t-flush", initialTitle: "Turn 1" },
            makeRun({ id: "run-f1", thread_id: "t-flush" }),
        );
        void repo.saveLocalRun(
            { threadId: "t-flush", initialTitle: "Turn 2" },
            makeRun({ id: "run-f2", thread_id: "t-flush" }),
        );

        let settled = false;
        const flushing = repo.flushPendingWrites().then(() => {
            settled = true;
        });

        await vi.waitFor(() => {
            expect(releaseFirst).toBeTypeOf("function");
        });
        expect(settled).toBe(false);

        releaseFirst();
        await vi.waitFor(() => {
            expect(releaseSecond).toBeTypeOf("function");
        });
        expect(settled).toBe(false);

        releaseSecond();
        await flushing;
        expect(settled).toBe(true);

        const storedRuns = await store.getThreadRuns("t-flush");
        expect(storedRuns.runs.map((r) => r.id)).toEqual(["run-f1", "run-f2"]);
    });

    it("getThread throws a non-404 Error when unstarted or disposed while reserving ApiError(404) for missing/deleted threads", async () => {
        const unstarted = new ThreadRepository();
        await expect(unstarted.getThread("t-any")).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof Error &&
                !(err instanceof ApiError) &&
                err.message === "Local thread store is not initialized",
        );

        await repo.saveLocalRun(
            { threadId: "t-keep", initialTitle: "Valid thread" },
            makeRun({ id: "run-keep", thread_id: "t-keep" }),
        );
        repo.dispose();

        await expect(repo.getThread("t-keep")).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof Error &&
                !(err instanceof ApiError) &&
                err.message === "Local thread store is not initialized",
        );
        expect(presence.getSnapshot().deleted).not.toContain("t-keep");

        // Also guard against dispose() occurring mid-read while store.getThread is pending.
        repo.start(store);
        let finishRead!: (thread: any) => void;
        vi.spyOn(store, "getThread").mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishRead = resolve;
                }),
        );
        const midRead = repo.getThread("t-keep");
        await Promise.resolve();
        repo.dispose();
        finishRead(null);
        await expect(midRead).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof Error &&
                !(err instanceof ApiError) &&
                err.message === "Local thread store is not initialized",
        );

        // Once re-started, deleted or absent threads still reject with ApiError(404).
        repo.start(store);
        await repo.deleteThread("t-keep", "win-1", 0);
        await expect(repo.getThread("t-keep")).rejects.toSatisfy(
            (err: unknown) => err instanceof ApiError && err.status === 404,
        );
    });
});
