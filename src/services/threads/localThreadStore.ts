import type { AgentRun } from "@beaver/agent-core/agents/types";
import { CITATION_TAG_PATTERN } from "@beaver/agent-core/citations/citationGrammar";
import { parseItemReference } from "@beaver/agent-core/identity/libraryRef";
import { logger } from "@beaver/agent-core/platform/logger";
import type {
    ThreadRunsResponse,
    ZoteroInstanceRef,
} from "@beaver/agent-core/types/threads";
import {
    getRequestedRef,
    getResolvedRef,
} from "@beaver/agent-core/types/citations";
import type { BeaverDB } from "../database";
import type {
    ListThreadsParams,
    ListThreadsResult,
    LocalThreadMeta,
    ThreadData,
    ThreadItemFilter,
} from "./types";

export type { ListThreadsParams, ListThreadsResult, LocalThreadMeta };

const DEFAULT_THREAD_TITLE = "New chat";
const DEFAULT_TITLE_MAX_LEN = 60;
const SQLITE_PARAM_CHUNK = 500;

const THREAD_SELECT_COLUMNS = `
    id, name, starred, created_at, updated_at,
    zotero_user_id, zotero_local_id, agent_name
`;

const THREAD_SELECT_COLUMNS_ALIASED = `
    t.id, t.name, t.starred, t.created_at, t.updated_at,
    t.zotero_user_id, t.zotero_local_id, t.agent_name
`;

type ThreadItemMatchType = "user_attachment" | "citation";

interface IndexedThreadItem {
    libraryId: number;
    libraryRef: string | null;
    itemKey: string;
    matchType: ThreadItemMatchType;
}

/**
 * Derive a single-line thread title from the user's first prompt.
 *
 * Collapses newlines and whitespace, strips leading slash-command tokens
 * (falling back to `'New chat'` for empty, whitespace-only, or slash-only
 * prompts), and slices by Unicode codepoint so surrogate pairs are never split.
 */
export function deriveThreadTitle(
    promptContent: string,
    maxLen: number = DEFAULT_TITLE_MAX_LEN,
): string {
    const collapsed = (typeof promptContent === "string" ? promptContent : "")
        .replace(/\s+/g, " ")
        .trim();
    const cleaned = collapsed
        .replace(/^(?:\/+[A-Za-z0-9_-]*(?:\s+|$))+/, "")
        .trim();
    if (!cleaned) return DEFAULT_THREAD_TITLE;
    if (maxLen <= 0) return "";

    const codepoints = Array.from(cleaned);
    if (codepoints.length <= maxLen) return cleaned;
    if (maxLen === 1) return codepoints[0];

    const prefix = codepoints
        .slice(0, maxLen - 1)
        .join("")
        .trimEnd();
    return `${prefix || codepoints[0]}…`;
}

function rowToThreadData(row: any): ThreadData {
    return {
        id: String(row.getResultByIndex(0)),
        name: String(row.getResultByIndex(1) ?? ""),
        isPinned: Boolean(row.getResultByIndex(2)),
        createdAt: String(row.getResultByIndex(3)),
        updatedAt: String(row.getResultByIndex(4)),
        zoteroUserId: row.getResultByIndex(5) ?? null,
        zoteroLocalId: row.getResultByIndex(6) ?? null,
        agentName: row.getResultByIndex(7) ?? null,
        awaitingInput: null,
    };
}

function buildScopeClause(scope?: ZoteroInstanceRef): {
    clause: string;
    params: unknown[];
    isScoped: boolean;
} {
    const userId = scope?.zoteroUserId || null;
    const localId = scope?.zoteroLocalId || null;
    if (!userId && !localId) {
        return { clause: "", params: [], isScoped: false };
    }
    const branches = ["(zotero_user_id IS NULL AND zotero_local_id IS NULL)"];
    const params: unknown[] = [];
    if (userId) {
        branches.push("zotero_user_id = ?");
        params.push(userId);
    }
    if (localId) {
        branches.push("zotero_local_id = ?");
        params.push(localId);
    }
    return {
        clause: `(${branches.join(" OR ")})`,
        params,
        isScoped: true,
    };
}

function escapeLikePattern(value: string): string {
    return value
        .replace(/\\/g, "\\\\")
        .replace(/%/g, "\\%")
        .replace(/_/g, "\\_");
}

function isValidAgentRunShape(value: unknown): value is AgentRun {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return false;
    const candidate = value as Record<string, unknown>;
    return (
        typeof candidate.id === "string" &&
        candidate.id.length > 0 &&
        typeof candidate.status === "string" &&
        !!candidate.user_prompt &&
        typeof candidate.user_prompt === "object" &&
        !Array.isArray(candidate.user_prompt) &&
        Array.isArray(candidate.model_messages)
    );
}

function extractThreadItems(run: AgentRun): IndexedThreadItem[] {
    const deduped = new Map<string, IndexedThreadItem>();
    const add = (
        libraryId: number,
        libraryRef: string | null | undefined,
        itemKey: string | null | undefined,
        matchType: ThreadItemMatchType,
    ) => {
        if (!itemKey) return;
        const normalizedRef = libraryRef || null;
        const key = `${matchType}:${normalizedRef ?? libraryId}:${itemKey}`;
        const existing = deduped.get(key);
        if (!existing || (existing.libraryId <= 0 && libraryId > 0)) {
            deduped.set(key, {
                libraryId,
                libraryRef: normalizedRef,
                itemKey,
                matchType,
            });
        }
    };

    for (const att of run.user_prompt?.attachments ?? []) {
        if (
            att.type !== "item" &&
            att.type !== "source" &&
            att.type !== "annotation" &&
            att.type !== "note"
        ) {
            continue;
        }
        const libId = Number.isInteger(att.library_id) ? att.library_id : 0;
        const libRef = att.library_ref ?? null;
        add(libId, libRef, att.zotero_key, "user_attachment");

        if (
            (att.type === "annotation" || att.type === "note") &&
            att.parent_key
        ) {
            add(libId, libRef, att.parent_key, "user_attachment");
        }
        if (att.type === "source" && att.parent_item?.item_id) {
            const parsed = parseItemReference(att.parent_item.item_id);
            if (parsed) {
                add(
                    parsed.library_id ?? libId,
                    parsed.library_ref ?? att.parent_item.library_ref ?? libRef,
                    parsed.zotero_key,
                    "user_attachment",
                );
            }
        }
    }

    const citations = run.metadata?.citations ?? [];
    for (const citation of citations) {
        const ref = getResolvedRef(citation) ?? getRequestedRef(citation);
        if (ref?.kind === "zotero") {
            add(
                ref.library_id ?? 0,
                ref.library_ref,
                ref.zotero_key,
                "citation",
            );
        }
        if (citation.parent_ref?.kind === "zotero") {
            add(
                citation.parent_ref.library_id ?? 0,
                citation.parent_ref.library_ref,
                citation.parent_ref.zotero_key,
                "citation",
            );
        }
    }

    if (citations.length === 0) {
        for (const msg of run.model_messages ?? []) {
            if (msg.kind !== "response") continue;
            for (const part of msg.parts ?? []) {
                if (part.part_kind !== "text" || !part.content) continue;
                const tagRe = new RegExp(CITATION_TAG_PATTERN);
                let match: RegExpExecArray | null;
                while ((match = tagRe.exec(part.content)) !== null) {
                    const ref = getRequestedRef({ raw_tag: match[0] });
                    if (ref?.kind === "zotero") {
                        add(
                            ref.library_id ?? 0,
                            ref.library_ref,
                            ref.zotero_key,
                            "citation",
                        );
                    }
                }
            }
        }
    }

    return Array.from(deduped.values());
}

/**
 * Direct SQLite persistence store for local chat threads, runs, and indexed
 * Zotero item references inside `beaver.sqlite`.
 */
export class LocalThreadStore {
    constructor(private readonly db: BeaverDB) {}

    /** Ensure the local chat history tables and indexes exist on `db`. */
    public async initSchema(db: BeaverDB = this.db): Promise<void> {
        await db.initLocalThreadTables();
    }

    /** List or search threads ordered newest-first, optionally scoped to a Zotero instance. */
    public async listThreads(
        params: ListThreadsParams,
    ): Promise<ListThreadsResult> {
        const {
            clause: scopeClause,
            params: scopeParams,
            isScoped,
        } = buildScopeClause(params.scope);
        const otherInstanceCount = isScoped
            ? await this.countOtherInstanceThreads(scopeClause, scopeParams)
            : 0;

        const safeLimit = Number.isFinite(params.limit)
            ? Math.floor(params.limit)
            : 0;
        if (safeLimit <= 0) {
            return { threads: [], hasMore: false, otherInstanceCount };
        }

        const offset = Number.isFinite(params.offset)
            ? Math.max(0, Math.floor(params.offset!))
            : 0;
        const trimmedQuery = params.query?.trim() ?? "";

        const whereParts: string[] = [];
        const queryParams: unknown[] = [];

        if (isScoped) {
            whereParts.push(scopeClause);
            queryParams.push(...scopeParams);
        }
        if (trimmedQuery.length > 0) {
            whereParts.push(`LOWER(name) LIKE ? ESCAPE '\\'`);
            queryParams.push(
                `%${escapeLikePattern(trimmedQuery.toLowerCase())}%`,
            );
        }

        const whereSql =
            whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
        const rows = await this.selectThreads(
            `SELECT ${THREAD_SELECT_COLUMNS}
             FROM local_threads
             ${whereSql}
             ORDER BY updated_at DESC, id DESC
             LIMIT ? OFFSET ?`,
            [...queryParams, safeLimit + 1, offset],
        );

        return {
            threads: rows.slice(0, safeLimit),
            hasMore: rows.length > safeLimit,
            otherInstanceCount,
        };
    }

    /** List all pinned threads visible to `scope`, ordered newest-first. */
    public async listPinnedThreads(
        scope?: ZoteroInstanceRef,
    ): Promise<ThreadData[]> {
        const {
            clause: scopeClause,
            params: scopeParams,
            isScoped,
        } = buildScopeClause(scope);
        const whereParts = ["starred = 1"];
        if (isScoped) {
            whereParts.push(scopeClause);
        }
        return this.selectThreads(
            `SELECT ${THREAD_SELECT_COLUMNS}
             FROM local_threads
             WHERE ${whereParts.join(" AND ")}
             ORDER BY updated_at DESC, id DESC`,
            scopeParams,
        );
    }

    /** Find threads referencing any of `filter.keys` via user attachments or citations. */
    public async findThreadsByItem(
        filter: ThreadItemFilter,
    ): Promise<ThreadData[]> {
        const keys = Array.from(
            new Set(
                (filter.keys.length > 0
                    ? filter.keys
                    : [filter.itemKey]
                ).filter(Boolean),
            ),
        );
        if (keys.length === 0) return [];

        const libraryClause = filter.libraryRef
            ? `(i.library_ref = ? OR (i.library_ref IS NULL AND i.library_id = ?))`
            : `i.library_id = ?`;
        const libraryParams: unknown[] = filter.libraryRef
            ? [filter.libraryRef, filter.libraryId]
            : [filter.libraryId];

        const matchedById = new Map<string, ThreadData>();
        for (let start = 0; start < keys.length; start += SQLITE_PARAM_CHUNK) {
            const chunk = keys.slice(start, start + SQLITE_PARAM_CHUNK);
            const placeholders = chunk.map(() => "?").join(", ");
            const rows = await this.selectThreads(
                `SELECT DISTINCT ${THREAD_SELECT_COLUMNS_ALIASED}
                 FROM local_threads t
                 JOIN local_thread_items i ON i.thread_id = t.id
                 WHERE ${libraryClause}
                   AND i.item_key IN (${placeholders})
                 ORDER BY t.updated_at DESC, t.id DESC`,
                [...libraryParams, ...chunk],
            );
            for (const row of rows) {
                if (!matchedById.has(row.id)) matchedById.set(row.id, row);
            }
        }

        const compareDesc = (a: string, b: string): number =>
            a === b ? 0 : a > b ? -1 : 1;
        return Array.from(matchedById.values()).sort(
            (a, b) =>
                compareDesc(a.updatedAt, b.updatedAt) ||
                compareDesc(a.id, b.id),
        );
    }

    /** Read one thread's metadata by ID, or `null` if missing. */
    public async getThread(threadId: string): Promise<ThreadData | null> {
        const rows = await this.selectThreads(
            `SELECT ${THREAD_SELECT_COLUMNS}
             FROM local_threads
             WHERE id = ?
             LIMIT 1`,
            [threadId],
        );
        return rows[0] ?? null;
    }

    /**
     * Load all valid runs for a thread in chronological order, converting any
     * orphaned `in_progress` runs to `canceled` and skipping corrupt `run_json`.
     */
    public async getThreadRuns(threadId: string): Promise<ThreadRunsResponse> {
        const rawRows: Array<{
            id: string;
            status: string;
            runJson: string;
            completedAt: string | null;
        }> = [];
        await this.db.queryAsync(
            `SELECT id, status, run_json, completed_at
             FROM local_runs
             WHERE thread_id = ?
             ORDER BY seq ASC, created_at ASC, id ASC`,
            [threadId],
            {
                onRow: (row: any) => {
                    rawRows.push({
                        id: String(row.getResultByIndex(0)),
                        status: String(row.getResultByIndex(1) ?? ""),
                        runJson: String(row.getResultByIndex(2) ?? ""),
                        completedAt: row.getResultByIndex(3) ?? null,
                    });
                },
            },
        );

        const runs: AgentRun[] = [];
        for (const row of rawRows) {
            let parsed: unknown;
            try {
                parsed = JSON.parse(row.runJson);
            } catch (error) {
                logger(
                    `LocalThreadStore: skipping corrupt run_json for run ${row.id} in thread ${threadId}: ${error}`,
                    2,
                );
                continue;
            }
            if (!isValidAgentRunShape(parsed)) {
                logger(
                    `LocalThreadStore: skipping malformed run payload for run ${row.id} in thread ${threadId}`,
                    2,
                );
                continue;
            }

            if (
                parsed.status === "in_progress" ||
                row.status === "in_progress"
            ) {
                runs.push({
                    ...parsed,
                    status: "canceled",
                    completed_at:
                        parsed.completed_at ||
                        row.completedAt ||
                        new Date().toISOString(),
                });
            } else {
                runs.push(parsed);
            }
        }

        const tailRunId = runs.length > 0 ? runs[runs.length - 1].id : null;
        return {
            runs,
            agent_actions: null,
            tail_run_id: tailRunId,
            activity: { state: "idle", run_id: null },
        };
    }

    /**
     * Transactionally upsert a thread row (preserving any existing non-empty
     * title), insert or update the run row, and refresh its item index rows.
     */
    public async upsertThreadAndRun(
        meta: LocalThreadMeta,
        run: AgentRun,
    ): Promise<ThreadData> {
        const threadId = meta.threadId;
        const initialTitle = meta.initialTitle.trim() || DEFAULT_THREAD_TITLE;
        const now = new Date().toISOString();
        const runCreatedAt = run.created_at || now;
        const threadUpdatedAt = run.completed_at || run.created_at || now;
        const storedRun: AgentRun =
            run.thread_id === threadId ? run : { ...run, thread_id: threadId };
        const runJson = JSON.stringify(storedRun);
        const runCompletedAt = storedRun.completed_at ?? null;
        const zoteroUserId = meta.zoteroUserId || null;
        const zoteroLocalId = meta.zoteroLocalId || null;
        const agentName = meta.agentName || storedRun.agent_name || null;
        const items = extractThreadItems(storedRun);

        return this.db.executeTransaction(async () => {
            await this.db.queryAsync(
                `INSERT INTO local_threads (
                    id, name, starred, created_at, updated_at,
                    zotero_user_id, zotero_local_id, agent_name
                ) VALUES (?, ?, 0, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = CASE
                        WHEN local_threads.name IS NULL OR TRIM(local_threads.name) = '' THEN excluded.name
                        ELSE local_threads.name
                    END,
                    updated_at = CASE
                        WHEN excluded.updated_at > local_threads.updated_at THEN excluded.updated_at
                        ELSE local_threads.updated_at
                    END,
                    zotero_user_id = COALESCE(local_threads.zotero_user_id, excluded.zotero_user_id),
                    zotero_local_id = COALESCE(local_threads.zotero_local_id, excluded.zotero_local_id),
                    agent_name = COALESCE(local_threads.agent_name, excluded.agent_name)`,
                [
                    threadId,
                    initialTitle,
                    runCreatedAt,
                    threadUpdatedAt,
                    zoteroUserId,
                    zoteroLocalId,
                    agentName,
                ],
            );

            let existingThreadId: string | null = null;
            await this.db.queryAsync(
                `SELECT thread_id FROM local_runs WHERE id = ?`,
                [storedRun.id],
                {
                    onRow: (row: any) => {
                        existingThreadId = row.getResultByIndex(0) ?? null;
                    },
                },
            );

            if (existingThreadId === threadId) {
                await this.db.queryAsync(
                    `UPDATE local_runs
                     SET status = ?, run_json = ?, created_at = ?, completed_at = ?
                     WHERE id = ?`,
                    [
                        storedRun.status,
                        runJson,
                        runCreatedAt,
                        runCompletedAt,
                        storedRun.id,
                    ],
                );
            } else {
                if (existingThreadId !== null) {
                    await this.db.queryAsync(
                        `DELETE FROM local_runs WHERE id = ?`,
                        [storedRun.id],
                    );
                }
                let nextSeq = 1;
                await this.db.queryAsync(
                    `SELECT COALESCE(MAX(seq), 0) + 1 FROM local_runs WHERE thread_id = ?`,
                    [threadId],
                    {
                        onRow: (row: any) => {
                            nextSeq = Number(row.getResultByIndex(0));
                        },
                    },
                );
                await this.db.queryAsync(
                    `INSERT INTO local_runs (
                        id, thread_id, seq, status, run_json, created_at, completed_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [
                        storedRun.id,
                        threadId,
                        nextSeq,
                        storedRun.status,
                        runJson,
                        runCreatedAt,
                        runCompletedAt,
                    ],
                );
            }

            await this.db.queryAsync(
                `DELETE FROM local_thread_items WHERE run_id = ?`,
                [storedRun.id],
            );
            for (const item of items) {
                await this.db.queryAsync(
                    `INSERT OR IGNORE INTO local_thread_items (
                        thread_id, run_id, library_id, library_ref, item_key, match_type
                    ) VALUES (?, ?, ?, ?, ?, ?)`,
                    [
                        threadId,
                        storedRun.id,
                        item.libraryId,
                        item.libraryRef,
                        item.itemKey,
                        item.matchType,
                    ],
                );
            }

            return this.getThreadOrThrow(threadId);
        });
    }

    /** Delete the specified run IDs from `threadId` (cascading to `local_thread_items`). */
    public async truncateRuns(
        threadId: string,
        deletedRunIds: string[],
    ): Promise<void> {
        const uniqueIds = Array.from(new Set(deletedRunIds.filter(Boolean)));
        if (uniqueIds.length === 0) return;

        await this.db.executeTransaction(async () => {
            for (
                let start = 0;
                start < uniqueIds.length;
                start += SQLITE_PARAM_CHUNK
            ) {
                const chunk = uniqueIds.slice(
                    start,
                    start + SQLITE_PARAM_CHUNK,
                );
                const placeholders = chunk.map(() => "?").join(", ");
                await this.db.queryAsync(
                    `DELETE FROM local_runs
                     WHERE thread_id = ? AND id IN (${placeholders})`,
                    [threadId, ...chunk],
                );
            }
        });
    }

    /** Rename an existing thread and return its updated metadata. */
    public async renameThread(
        threadId: string,
        name: string,
    ): Promise<ThreadData> {
        const trimmed = name.trim();
        if (!trimmed) {
            throw new Error("Thread name cannot be empty");
        }
        await this.db.queryAsync(
            `UPDATE local_threads SET name = ? WHERE id = ?`,
            [trimmed, threadId],
        );
        return this.getThreadOrThrow(threadId);
    }

    /** Pin or unpin an existing thread and return its updated metadata. */
    public async setThreadPinned(
        threadId: string,
        isPinned: boolean,
    ): Promise<ThreadData> {
        await this.db.queryAsync(
            `UPDATE local_threads SET starred = ? WHERE id = ?`,
            [isPinned ? 1 : 0, threadId],
        );
        return this.getThreadOrThrow(threadId);
    }

    /** Delete a thread and cascade-delete all its runs and item index rows. */
    public async deleteThread(threadId: string): Promise<void> {
        await this.db.queryAsync(`DELETE FROM local_threads WHERE id = ?`, [
            threadId,
        ]);
    }

    private async getThreadOrThrow(threadId: string): Promise<ThreadData> {
        const thread = await this.getThread(threadId);
        if (!thread) {
            throw new Error(`Thread not found: ${threadId}`);
        }
        return thread;
    }

    private async countOtherInstanceThreads(
        scopeClause: string,
        scopeParams: unknown[],
    ): Promise<number> {
        let count = 0;
        await this.db.queryAsync(
            `SELECT COUNT(*) FROM local_threads WHERE NOT COALESCE(${scopeClause}, 0)`,
            scopeParams,
            {
                onRow: (row: any) => {
                    count = Number(row.getResultByIndex(0));
                },
            },
        );
        return count;
    }

    private async selectThreads(
        sql: string,
        params: readonly unknown[] = [],
    ): Promise<ThreadData[]> {
        const rows: ThreadData[] = [];
        await this.db.queryAsync(sql, params, {
            onRow: (row: any) => {
                rows.push(rowToThreadData(row));
            },
        });
        return rows;
    }
}
