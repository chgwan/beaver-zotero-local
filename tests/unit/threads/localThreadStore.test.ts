import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun } from "@beaver/agent-core/agents/types";
import { MockDBConnection } from "../../mocks/mockDBConnection";
import {
    BeaverDB,
    LOCAL_THREADS_SCHEMA_VERSION,
} from "../../../src/services/database";
import {
    deriveThreadTitle,
    LocalThreadStore,
} from "../../../src/services/threads/localThreadStore";

vi.mock("../../../src/utils/prefs", () => ({
    getPref: vi.fn(() => "0.28.0"),
    setPref: vi.fn(),
    clearPref: vi.fn(),
}));

function hasLoneSurrogate(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(i + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
            i++;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            return true;
        }
    }
    return false;
}

function makeRun(overrides: Partial<AgentRun> = {}): AgentRun {
    const id = overrides.id ?? "run-1";
    return {
        id,
        user_id: "local",
        thread_id: overrides.thread_id ?? "thread-1",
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
                parts: [{ part_kind: "text", content: "Here is a summary." }],
            },
        ],
        model_name: "gpt-4o",
        created_at: "2026-12-01T10:00:00.000Z",
        completed_at: "2026-12-01T10:00:05.000Z",
        consent_to_share: false,
        ...overrides,
    };
}

describe("deriveThreadTitle", () => {
    it('falls back to "New chat" for empty, whitespace-only, and slash-only prompts', () => {
        expect(deriveThreadTitle("")).toBe("New chat");
        expect(deriveThreadTitle("   \n\t\r  ")).toBe("New chat");
        expect(deriveThreadTitle("/")).toBe("New chat");
        expect(deriveThreadTitle("///   ")).toBe("New chat");
        expect(deriveThreadTitle("/summarize")).toBe("New chat");
        expect(deriveThreadTitle("  /summarize-paper  \n ")).toBe("New chat");
    });

    it("collapses newlines and repeated whitespace and strips leading slash-command noise", () => {
        expect(deriveThreadTitle("  Hello\n\n  world\t\tfrom   Beaver  ")).toBe(
            "Hello world from Beaver",
        );
        expect(
            deriveThreadTitle(
                "/summarize-paper   Focus on\nmethods and\tresults",
            ),
        ).toBe("Focus on methods and results");
        expect(deriveThreadTitle("Compare /path/one and /path/two")).toBe(
            "Compare /path/one and /path/two",
        );
    });

    it("truncates long prompts cleanly to <= maxLen chars", () => {
        const long =
            "Explain how multi-turn retrieval augmented generation works across large Zotero libraries with annotations";
        const title = deriveThreadTitle(long);
        expect(Array.from(title).length).toBeLessThanOrEqual(60);
        expect(title.length).toBeLessThanOrEqual(60);
        expect(title.endsWith("…")).toBe(true);

        const custom = deriveThreadTitle("abcdefghijklmno", 10);
        expect(Array.from(custom).length).toBeLessThanOrEqual(10);
        expect(custom).toBe("abcdefghi…");
    });

    it("slices by codepoint so emoji surrogate pairs are never split", () => {
        const boundaryPrompt = `${"a".repeat(59)}😀😀`;
        const boundaryTitle = deriveThreadTitle(boundaryPrompt);
        expect(Array.from(boundaryTitle).length).toBeLessThanOrEqual(60);
        expect(hasLoneSurrogate(boundaryTitle)).toBe(false);

        const emojiOnly = "😀".repeat(65);
        const emojiTitle = deriveThreadTitle(emojiOnly);
        expect(Array.from(emojiTitle).length).toBe(60);
        expect(hasLoneSurrogate(emojiTitle)).toBe(false);

        const exact60 = `${"a".repeat(58)}😀😀`;
        expect(deriveThreadTitle(exact60)).toBe(exact60);
    });
});

describe("LocalThreadStore", () => {
    let conn: MockDBConnection;
    let db: BeaverDB;
    let store: LocalThreadStore;

    beforeEach(async () => {
        vi.clearAllMocks();
        conn = new MockDBConnection();
        db = new BeaverDB(conn);
        await db.initDatabase("0.28.0");
        store = new LocalThreadStore(db);
    });

    afterEach(async () => {
        await conn.closeDatabase();
    });

    it("registers schema version and creates local_threads tables and indexes", async () => {
        const raw = conn.getRawDB();
        const versionRow = raw
            .prepare(
                `SELECT version FROM schema_versions WHERE component = 'local_threads'`,
            )
            .get() as { version: number } | undefined;
        expect(versionRow?.version).toBe(LOCAL_THREADS_SCHEMA_VERSION);

        const tables = raw
            .prepare(
                `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'local_%' ORDER BY name`,
            )
            .all() as Array<{ name: string }>;
        expect(tables.map((t) => t.name)).toEqual([
            "local_runs",
            "local_thread_items",
            "local_threads",
        ]);

        // Re-running initSchema on an already-initialized DB is idempotent.
        await store.initSchema(db);
    });

    it("upserts thread, run, and indexed items across turns without overwriting a user rename", async () => {
        const run1 = makeRun({
            id: "run-1",
            thread_id: "t-1",
            created_at: "2026-12-01T10:00:00.000Z",
            completed_at: "2026-12-01T10:00:10.000Z",
            user_prompt: {
                content: "Analyze attached paper",
                attachments: [
                    {
                        type: "source",
                        library_id: 1,
                        library_ref: "u",
                        zotero_key: "ATT00001",
                        include: "fulltext",
                    },
                    {
                        type: "external_file",
                        ext_key: "EXT12345",
                        filename: "notes.pdf",
                        content_kind: "pdf",
                        mime_type: "application/pdf",
                        file_size: 100,
                    },
                ],
            },
            metadata: {
                citations: [
                    {
                        citation_id: "c1",
                        resolved_ref: {
                            kind: "zotero",
                            library_id: 1,
                            library_ref: "u",
                            zotero_key: "CIT00001",
                        },
                        parent_ref: {
                            kind: "zotero",
                            library_id: 1,
                            library_ref: "u",
                            zotero_key: "PAR00001",
                        },
                    },
                    {
                        citation_id: "c2",
                        resolved_ref: {
                            kind: "external",
                            external_id: "oa:123",
                            source: "openalex",
                        },
                    },
                ],
            },
        });

        const t1 = await store.upsertThreadAndRun(
            {
                threadId: "t-1",
                initialTitle: "Analyze attached paper",
                zoteroUserId: "user-1",
                zoteroLocalId: "local-1",
                agentName: "beaver",
            },
            run1,
        );
        expect(t1).toMatchObject({
            id: "t-1",
            name: "Analyze attached paper",
            createdAt: "2026-12-01T10:00:00.000Z",
            updatedAt: "2026-12-01T10:00:10.000Z",
            zoteroUserId: "user-1",
            zoteroLocalId: "local-1",
            isPinned: false,
            agentName: "beaver",
        });

        const renamed = await store.renameThread(
            "t-1",
            "My Custom Research Title",
        );
        expect(renamed.name).toBe("My Custom Research Title");

        const run2 = makeRun({
            id: "run-2",
            thread_id: "t-1",
            created_at: "2026-12-01T10:05:00.000Z",
            completed_at: "2026-12-01T10:05:15.000Z",
            user_prompt: {
                content: "Second turn question that must not overwrite title",
            },
        });

        const t2 = await store.upsertThreadAndRun(
            {
                threadId: "t-1",
                initialTitle:
                    "Second turn question that must not overwrite title",
                zoteroUserId: "user-1",
                zoteroLocalId: "local-1",
                agentName: "beaver",
            },
            run2,
        );

        expect(t2.name).toBe("My Custom Research Title");
        expect(t2.updatedAt).toBe("2026-12-01T10:05:15.000Z");

        // Survives creating a fresh store instance (simulates Zotero restart)
        const reloadedStore = new LocalThreadStore(db);
        const fetched = await reloadedStore.getThread("t-1");
        expect(fetched?.name).toBe("My Custom Research Title");

        const raw = conn.getRawDB();
        const runRows = raw
            .prepare(
                `SELECT id, seq FROM local_runs WHERE thread_id = ? ORDER BY seq ASC`,
            )
            .all("t-1") as Array<{ id: string; seq: number }>;
        expect(runRows).toEqual([
            { id: "run-1", seq: 1 },
            { id: "run-2", seq: 2 },
        ]);

        const itemRows = raw
            .prepare(
                `SELECT library_id, library_ref, item_key, match_type
                 FROM local_thread_items
                 WHERE thread_id = ?
                 ORDER BY match_type, item_key`,
            )
            .all("t-1") as Array<{
            library_id: number;
            library_ref: string | null;
            item_key: string;
            match_type: string;
        }>;
        expect(itemRows).toEqual([
            {
                library_id: 1,
                library_ref: "u",
                item_key: "CIT00001",
                match_type: "citation",
            },
            {
                library_id: 1,
                library_ref: "u",
                item_key: "PAR00001",
                match_type: "citation",
            },
            {
                library_id: 1,
                library_ref: "u",
                item_key: "ATT00001",
                match_type: "user_attachment",
            },
        ]);
    });

    it("returns ordered runs, converts orphaned in_progress to canceled, and skips corrupt run_json", async () => {
        await store.upsertThreadAndRun(
            { threadId: "t-runs", initialTitle: "Runs test" },
            makeRun({ id: "r1", thread_id: "t-runs", status: "completed" }),
        );
        await store.upsertThreadAndRun(
            { threadId: "t-runs", initialTitle: "Runs test" },
            makeRun({
                id: "r2",
                thread_id: "t-runs",
                status: "in_progress",
                completed_at: undefined,
                created_at: "2026-12-01T11:00:00.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            { threadId: "t-runs", initialTitle: "Runs test" },
            makeRun({
                id: "r3",
                thread_id: "t-runs",
                status: "completed",
                created_at: "2026-12-01T12:00:00.000Z",
            }),
        );

        // Corrupt r2? No, insert a corrupt row between r2 and r3 to verify r1, r2, r3 survive.
        conn.getRawDB()
            .prepare(
                `INSERT INTO local_runs (id, thread_id, seq, status, run_json, created_at, completed_at)
                 VALUES (?, ?, ?, ?, ?, ?, NULL)`,
            )
            .run(
                "r-corrupt",
                "t-runs",
                2,
                "completed",
                "{broken json",
                "2026-12-01T10:30:00.000Z",
            );

        const res = await store.getThreadRuns("t-runs");
        expect(res.agent_actions).toBeNull();
        expect(res.activity).toEqual({ state: "idle", run_id: null });
        expect(res.runs.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
        expect(res.runs[1].status).toBe("canceled");
        expect(res.runs[1].completed_at).toBeTruthy();
        expect(res.tail_run_id).toBe("r3");
    });

    it("lists, searches, paginates, and scopes threads by Zotero instance with otherInstanceCount", async () => {
        await store.upsertThreadAndRun(
            {
                threadId: "t-a",
                initialTitle: "Alpha paper",
                zoteroUserId: "u1",
                zoteroLocalId: "l1",
            },
            makeRun({
                id: "ra",
                thread_id: "t-a",
                completed_at: "2026-12-01T10:00:01.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            {
                threadId: "t-b",
                initialTitle: "Beta 100%_match",
                zoteroUserId: null,
                zoteroLocalId: null,
            },
            makeRun({
                id: "rb",
                thread_id: "t-b",
                completed_at: "2026-12-01T10:00:02.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            {
                threadId: "t-c",
                initialTitle: "Gamma notes",
                zoteroUserId: "u1",
                zoteroLocalId: "l-other-device",
            },
            makeRun({
                id: "rc",
                thread_id: "t-c",
                completed_at: "2026-12-01T10:00:03.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            {
                threadId: "t-foreign",
                initialTitle: "Foreign chat",
                zoteroUserId: "u2",
                zoteroLocalId: "l2",
            },
            makeRun({
                id: "rf",
                thread_id: "t-foreign",
                completed_at: "2026-12-01T10:00:04.000Z",
            }),
        );

        const scope = { zoteroUserId: "u1", zoteroLocalId: "l1" };
        const page1 = await store.listThreads({ limit: 2, offset: 0, scope });
        expect(page1.threads.map((t) => t.id)).toEqual(["t-c", "t-b"]);
        expect(page1.hasMore).toBe(true);
        expect(page1.otherInstanceCount).toBe(1);

        const page2 = await store.listThreads({ limit: 2, offset: 2, scope });
        expect(page2.threads.map((t) => t.id)).toEqual(["t-a"]);
        expect(page2.hasMore).toBe(false);
        expect(page2.otherInstanceCount).toBe(1);

        const unscoped = await store.listThreads({ limit: 10 });
        expect(unscoped.threads.map((t) => t.id)).toEqual([
            "t-foreign",
            "t-c",
            "t-b",
            "t-a",
        ]);
        expect(unscoped.otherInstanceCount).toBe(0);

        // Search escapes LIKE wildcards % and _
        const searchWildcard = await store.listThreads({
            query: "100%_",
            limit: 10,
            scope,
        });
        expect(searchWildcard.threads.map((t) => t.id)).toEqual(["t-b"]);
        expect(searchWildcard.otherInstanceCount).toBe(1);

        const searchAlpha = await store.listThreads({
            query: "alpha",
            limit: 10,
            scope,
        });
        expect(searchAlpha.threads.map((t) => t.id)).toEqual(["t-a"]);
    });

    it("counts unsynced and partial-identity foreign threads in otherInstanceCount", async () => {
        await store.upsertThreadAndRun(
            {
                threadId: "t-local-match",
                initialTitle: "Same profile",
                zoteroUserId: "u1",
                zoteroLocalId: "l1",
            },
            makeRun({
                id: "rl1",
                thread_id: "t-local-match",
                completed_at: "2026-12-01T10:00:01.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            {
                threadId: "t-unsynced-foreign",
                initialTitle: "Unsynced other profile",
                zoteroUserId: null,
                zoteroLocalId: "l-other",
            },
            makeRun({
                id: "ruf",
                thread_id: "t-unsynced-foreign",
                completed_at: "2026-12-01T10:00:02.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            {
                threadId: "t-user-only-foreign",
                initialTitle: "Other user without local id",
                zoteroUserId: "u2",
                zoteroLocalId: null,
            },
            makeRun({
                id: "ru2",
                thread_id: "t-user-only-foreign",
                completed_at: "2026-12-01T10:00:03.000Z",
            }),
        );

        const scoped = await store.listThreads({
            limit: 10,
            scope: { zoteroUserId: "u1", zoteroLocalId: "l1" },
        });
        expect(scoped.threads.map((t) => t.id)).toEqual(["t-local-match"]);
        expect(scoped.otherInstanceCount).toBe(2);
    });

    it("lists pinned threads respecting instance scope and updates pin state cleanly", async () => {
        await store.upsertThreadAndRun(
            {
                threadId: "p1",
                initialTitle: "Pinned local",
                zoteroUserId: "u1",
                zoteroLocalId: "l1",
            },
            makeRun({
                id: "rp1",
                thread_id: "p1",
                completed_at: "2026-12-01T10:00:01.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            {
                threadId: "p2",
                initialTitle: "Pinned foreign",
                zoteroUserId: "u2",
                zoteroLocalId: "l2",
            },
            makeRun({
                id: "rp2",
                thread_id: "p2",
                completed_at: "2026-12-01T10:00:02.000Z",
            }),
        );
        await store.upsertThreadAndRun(
            {
                threadId: "u1",
                initialTitle: "Unpinned local",
                zoteroUserId: "u1",
                zoteroLocalId: "l1",
            },
            makeRun({
                id: "ru1",
                thread_id: "u1",
                completed_at: "2026-12-01T10:00:03.000Z",
            }),
        );

        const pinned = await store.setThreadPinned("p1", true);
        expect(pinned.isPinned).toBe(true);
        await store.setThreadPinned("p2", true);

        const scopedPinned = await store.listPinnedThreads({
            zoteroUserId: "u1",
            zoteroLocalId: "l1",
        });
        expect(scopedPinned.map((t) => t.id)).toEqual(["p1"]);

        const allPinned = await store.listPinnedThreads();
        expect(allPinned.map((t) => t.id)).toEqual(["p2", "p1"]);

        const unpinned = await store.setThreadPinned("p1", false);
        expect(unpinned.isPinned).toBe(false);
        expect(
            await store.listPinnedThreads({
                zoteroUserId: "u1",
                zoteroLocalId: "l1",
            }),
        ).toEqual([]);
    });

    it("finds threads by item across user attachments, citations, expanded keys, and portable libraryRef", async () => {
        // Thread 1: user attached child PDF ATT1 in personal library (u, id 1)
        await store.upsertThreadAndRun(
            { threadId: "t-att", initialTitle: "Attachment thread" },
            makeRun({
                id: "r-att",
                thread_id: "t-att",
                completed_at: "2026-12-01T10:00:01.000Z",
                user_prompt: {
                    content: "Read PDF",
                    attachments: [
                        {
                            type: "source",
                            library_id: 1,
                            library_ref: "u",
                            zotero_key: "ATT1",
                            include: "fulltext",
                        },
                    ],
                },
            }),
        );

        // Thread 2: cited parent item KEY1 in group library g555 (stored with old device local library_id 9)
        await store.upsertThreadAndRun(
            { threadId: "t-cit", initialTitle: "Citation thread" },
            makeRun({
                id: "r-cit",
                thread_id: "t-cit",
                completed_at: "2026-12-01T10:00:02.000Z",
                metadata: {
                    citations: [
                        {
                            citation_id: "c1",
                            resolved_ref: {
                                kind: "zotero",
                                library_id: 9,
                                library_ref: "g555",
                                zotero_key: "KEY1",
                            },
                        },
                    ],
                },
            }),
        );

        // Thread 3: same local numeric library_id 2 as query below, but DIFFERENT portable library_ref g999 -> must NOT match g555!
        await store.upsertThreadAndRun(
            { threadId: "t-other-group", initialTitle: "Wrong group thread" },
            makeRun({
                id: "r-og",
                thread_id: "t-other-group",
                completed_at: "2026-12-01T10:00:03.000Z",
                user_prompt: {
                    content: "Other group",
                    attachments: [
                        {
                            type: "item",
                            library_id: 2,
                            library_ref: "g999",
                            zotero_key: "KEY1",
                        },
                    ],
                },
            }),
        );

        const byParent = await store.findThreadsByItem({
            libraryId: 1,
            libraryRef: "u",
            itemKey: "PARENT1",
            keys: ["PARENT1", "ATT1"],
            itemType: "journalArticle",
            label: "Paper",
        });
        expect(byParent.map((t) => t.id)).toEqual(["t-att"]);

        const byGroupPortable = await store.findThreadsByItem({
            libraryId: 2,
            libraryRef: "g555",
            itemKey: "KEY1",
            keys: ["KEY1"],
            itemType: "journalArticle",
            label: "Group Paper",
        });
        expect(byGroupPortable.map((t) => t.id)).toEqual(["t-cit"]);
    });

    it("truncates runs and cascades local_thread_items cleanup, and deletes threads with full cascade", async () => {
        await store.upsertThreadAndRun(
            { threadId: "t-del", initialTitle: "Cascade test" },
            makeRun({
                id: "run-keep",
                thread_id: "t-del",
                user_prompt: {
                    content: "Turn 1",
                    attachments: [
                        {
                            type: "item",
                            library_id: 1,
                            library_ref: "u",
                            zotero_key: "KEEPKEY",
                        },
                    ],
                },
            }),
        );
        await store.upsertThreadAndRun(
            { threadId: "t-del", initialTitle: "Cascade test" },
            makeRun({
                id: "run-drop",
                thread_id: "t-del",
                user_prompt: {
                    content: "Turn 2",
                    attachments: [
                        {
                            type: "item",
                            library_id: 1,
                            library_ref: "u",
                            zotero_key: "DROPKEY",
                        },
                    ],
                },
            }),
        );

        await store.truncateRuns("t-del", ["run-drop"]);
        const afterTruncate = await store.getThreadRuns("t-del");
        expect(afterTruncate.runs.map((r) => r.id)).toEqual(["run-keep"]);
        expect(afterTruncate.tail_run_id).toBe("run-keep");

        expect(
            await store.findThreadsByItem({
                libraryId: 1,
                libraryRef: "u",
                itemKey: "DROPKEY",
                keys: ["DROPKEY"],
                itemType: "document",
                label: "Dropped",
            }),
        ).toEqual([]);
        expect(
            (
                await store.findThreadsByItem({
                    libraryId: 1,
                    libraryRef: "u",
                    itemKey: "KEEPKEY",
                    keys: ["KEEPKEY"],
                    itemType: "document",
                    label: "Kept",
                })
            ).map((t) => t.id),
        ).toEqual(["t-del"]);

        await store.deleteThread("t-del");
        expect(await store.getThread("t-del")).toBeNull();
        expect((await store.getThreadRuns("t-del")).runs).toEqual([]);

        const raw = conn.getRawDB();
        expect(
            raw
                .prepare(
                    `SELECT COUNT(*) AS c FROM local_runs WHERE thread_id = ?`,
                )
                .get("t-del"),
        ).toEqual({
            c: 0,
        });
        expect(
            raw
                .prepare(
                    `SELECT COUNT(*) AS c FROM local_thread_items WHERE thread_id = ?`,
                )
                .get("t-del"),
        ).toEqual({ c: 0 });
    });

    it("updates an existing run in place without duplicating seq or indexed items, and handles edge guards", async () => {
        // initSchema works even on a raw BeaverDB without initDatabase()
        const rawConn = new MockDBConnection();
        try {
            const rawDb = new BeaverDB(rawConn);
            const rawStore = new LocalThreadStore(rawDb);
            await rawStore.initSchema(rawDb);
            const thread = await rawStore.upsertThreadAndRun(
                { threadId: "t-raw", initialTitle: "" },
                makeRun({
                    id: "r-raw",
                    thread_id: null,
                    status: "in_progress",
                    completed_at: undefined,
                }),
            );
            expect(thread.name).toBe("New chat");

            // Re-upsert same run as completed with citation text fallback and annotation parent_key
            await rawStore.upsertThreadAndRun(
                { threadId: "t-raw", initialTitle: "Ignored second title" },
                makeRun({
                    id: "r-raw",
                    thread_id: "t-raw",
                    status: "completed",
                    completed_at: "2026-12-01T10:01:00.000Z",
                    user_prompt: {
                        content: "Explain annotation",
                        attachments: [
                            {
                                type: "annotation",
                                library_id: 1,
                                zotero_key: "ANN001",
                                parent_key: "PDF001",
                                annotation_type: "highlight",
                                color: "#ffff00",
                                page_label: "1",
                                position: {
                                    page_index: 0,
                                    rects: [[0, 0, 10, 10]],
                                },
                                date_modified: "2026-12-01T10:00:00.000Z",
                            },
                        ],
                    },
                    model_messages: [
                        {
                            kind: "response",
                            run_id: "r-raw",
                            parts: [
                                {
                                    part_kind: "text",
                                    content:
                                        'See <citation id="u-TAG001"/> for details.',
                                },
                            ],
                        },
                    ],
                }),
            );

            const runs = await rawStore.getThreadRuns("t-raw");
            expect(runs.runs).toHaveLength(1);
            expect(runs.runs[0].status).toBe("completed");
            expect(runs.runs[0].thread_id).toBe("t-raw");

            // Legacy row without library_ref still matches on numeric library_id
            const byAnnotation = await rawStore.findThreadsByItem({
                libraryId: 1,
                libraryRef: "u",
                itemKey: "PDF001",
                keys: ["PDF001"],
                itemType: "attachmentPDF",
                label: "PDF",
            });
            expect(byAnnotation.map((t) => t.id)).toEqual(["t-raw"]);

            // Fallback text citation tag matches
            const byTagCitation = await rawStore.findThreadsByItem({
                libraryId: 1,
                libraryRef: "u",
                itemKey: "TAG001",
                keys: ["TAG001"],
                itemType: "document",
                label: "Cited Paper",
            });
            expect(byTagCitation.map((t) => t.id)).toEqual(["t-raw"]);

            // Validation guards & no-op edges
            await expect(
                rawStore.renameThread("t-raw", "   "),
            ).rejects.toThrow();
            await expect(
                rawStore.renameThread("missing", "Valid"),
            ).rejects.toThrow();
            await expect(
                rawStore.setThreadPinned("missing", true),
            ).rejects.toThrow();
            await rawStore.truncateRuns("t-raw", []);
            expect((await rawStore.listThreads({ limit: 0 })).threads).toEqual(
                [],
            );
        } finally {
            await rawConn.closeDatabase();
        }
    });

    it("rejects opening local_threads if database carries a newer schema version", async () => {
        conn.getRawDB()
            .prepare(
                `UPDATE schema_versions SET version = 999 WHERE component = 'local_threads'`,
            )
            .run();
        await expect(store.initSchema(db)).rejects.toThrow(
            /newer Beaver version/,
        );
    });

    it("normalizes empty-string scope and agent metadata to null on write", async () => {
        const tNorm = await store.upsertThreadAndRun(
            {
                threadId: "t-norm",
                initialTitle: "Normalized thread",
                zoteroUserId: "",
                zoteroLocalId: "",
                agentName: "",
            },
            makeRun({ id: "r-norm", thread_id: "t-norm", agent_name: "" }),
        );
        expect(tNorm.zoteroUserId).toBeNull();
        expect(tNorm.zoteroLocalId).toBeNull();
        expect(tNorm.agentName).toBeNull();
    });

    it("skips malformed run_json with array user_prompt or non-string status", async () => {
        await store.upsertThreadAndRun(
            { threadId: "t-shape", initialTitle: "Shape check" },
            makeRun({ id: "r-valid", thread_id: "t-shape" }),
        );
        conn.getRawDB()
            .prepare(
                `INSERT INTO local_runs (id, thread_id, seq, status, run_json, created_at, completed_at)
                 VALUES (?, ?, ?, ?, ?, ?, NULL)`,
            )
            .run(
                "r-bad-prompt",
                "t-shape",
                2,
                "completed",
                JSON.stringify({ id: "r-bad-prompt", status: "completed", user_prompt: [], model_messages: [] }),
                "2026-12-01T10:01:00.000Z",
            );
        conn.getRawDB()
            .prepare(
                `INSERT INTO local_runs (id, thread_id, seq, status, run_json, created_at, completed_at)
                 VALUES (?, ?, ?, ?, ?, ?, NULL)`,
            )
            .run(
                "r-bad-status",
                "t-shape",
                3,
                "completed",
                JSON.stringify({ id: "r-bad-status", status: 123, user_prompt: { content: "hi" }, model_messages: [] }),
                "2026-12-01T10:02:00.000Z",
            );
        const runs = await store.getThreadRuns("t-shape");
        expect(runs.runs.map((r) => r.id)).toEqual(["r-valid"]);
    });

    it("returns empty listThreads result for fractional (<1) and NaN limits", async () => {
        await store.upsertThreadAndRun(
            { threadId: "t-lim", initialTitle: "Limit check" },
            makeRun({ id: "r-lim", thread_id: "t-lim" }),
        );
        expect(await store.listThreads({ limit: 0.5 })).toEqual({
            threads: [],
            hasMore: false,
            otherInstanceCount: 0,
        });
        expect(await store.listThreads({ limit: Number.NaN })).toEqual({
            threads: [],
            hasMore: false,
            otherInstanceCount: 0,
        });
    });

    it("sorts multi-chunk findThreadsByItem results with locale-independent code-unit DESC order", async () => {
        const ts = "2026-12-02T00:00:00.000Z";
        await store.upsertThreadAndRun(
            { threadId: "B", initialTitle: "Upper B" },
            makeRun({
                id: "r-b",
                thread_id: "B",
                created_at: ts,
                completed_at: ts,
                user_prompt: {
                    content: "Paper B",
                    attachments: [{ type: "item", library_id: 1, library_ref: "u", zotero_key: "KEY_000" }],
                },
            }),
        );
        await store.upsertThreadAndRun(
            { threadId: "a", initialTitle: "Lower a" },
            makeRun({
                id: "r-a",
                thread_id: "a",
                created_at: ts,
                completed_at: ts,
                user_prompt: {
                    content: "Paper a",
                    attachments: [{ type: "item", library_id: 1, library_ref: "u", zotero_key: "KEY_550" }],
                },
            }),
        );
        const manyKeys = Array.from({ length: 560 }, (_, idx) => `KEY_${String(idx).padStart(3, "0")}`);
        const multiChunkMatches = await store.findThreadsByItem({
            libraryId: 1,
            libraryRef: "u",
            itemKey: "KEY_000",
            keys: manyKeys,
            itemType: "journalArticle",
            label: "Multi chunk",
        });
        expect(multiChunkMatches.map((t) => t.id)).toEqual(["a", "B"]);
    });
});
