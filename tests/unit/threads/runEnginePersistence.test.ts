import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "jotai";
import type { WSCallbacks } from "@beaver/agent-core/protocol/agentProtocol";
import type { AgentRun } from "@beaver/agent-core/agents/types";
import type { AgentRunTransport } from "@beaver/agent-core/types/threads";
import {
    activeRunAtom,
    currentThreadIdAtom,
    threadRunsAtom,
} from "@beaver/agent-core/run-state/atoms";
import { setClientIdentityProvider } from "@beaver/agent-core/transport/clientIdentity";

const { getPrefMock } = vi.hoisted(() => ({
    getPrefMock: vi.fn(),
}));

vi.mock("@beaver/agent-core/platform/logger", () => ({ logger: vi.fn() }));
vi.mock("../../../src/utils/prefs", () => ({
    getPref: (...args: unknown[]) => getPrefMock(...args),
    setPref: vi.fn(),
    clearPref: vi.fn(),
}));
vi.mock("../../../src/beaver-extract", () => ({
    prewarmMuPDFWorker: vi.fn(),
}));
vi.mock("../../../src/utils/interruptedThreadPrefs", () => ({
    saveInterruptedThread: vi.fn(),
}));
vi.mock("../../../src/services/searchIndexState", () => ({
    getSearchIndexState: vi.fn(async () => undefined),
}));

import { MockDBConnection } from "../../mocks/mockDBConnection";
import { BeaverDB } from "../../../src/services/database";
import { LocalThreadStore } from "../../../src/services/threads/localThreadStore";
import { ThreadPresence } from "../../../src/services/threads/threadPresence";
import { ThreadRepository } from "../../../src/services/threads/threadRepository";
import {
    RunSession,
    installRunSession,
} from "../../../src/services/agentRuns/runSession";
import type { RunHost } from "../../../src/services/agentRuns/runHost";
import { viewedHistoryRevisionAtom } from "../../../src/services/agentRuns/threadAdmission";
import {
    autoRetryErroredRunAtom,
    closeWSConnectionAtom,
    regenerateFromRunAtom,
    startMessageRun,
    withThreadWriter,
} from "../../../src/services/agentRuns/runEngine";

function makeModel() {
    return {
        id: "m1",
        name: "gpt-4o",
        provider: "openai",
        access_mode: "byok",
        is_custom: true,
        custom_model: {
            id: "m1",
            name: "gpt-4o",
            provider: "openai",
            api_key: "sk-test",
            base_url: "https://api.openai.com/v1",
        },
    } as any;
}

function makeHost(overrides: Partial<RunHost> = {}): RunHost {
    const methods: Record<string, unknown> = {
        windowId: () => "win-1",
        getModel: () => makeModel(),
        getUserId: () => "local",
        navigationSeq: () => 1,
        actionChanges: () => undefined,
        agentActions: () => [],
        chatFillSnapshot: () => undefined,
        confirmUndo: () => "skip",
        undoAppliedActions: vi.fn(async () => {}),
        cleanupTemporaryAnnotations: vi.fn(async () => {}),
        preloadPageLabels: vi.fn(async () => ({})),
        upgradeToolReturn: vi.fn(async (part: unknown) => part),
        processToolReturn: vi.fn(async () => {}),
        prepareAgentActions: vi.fn(async () => {}),
        ...overrides,
    };
    return new Proxy({} as RunHost, {
        get: (_target, name: string) => (methods[name] ??= vi.fn()),
    });
}

function makeStoredRun(
    id: string,
    overrides: Partial<AgentRun> = {},
): AgentRun {
    return {
        id,
        user_id: "local",
        thread_id: "t-existing",
        agent_name: "beaver",
        user_prompt: { content: `Prompt for ${id}` },
        status: "completed",
        model_messages: [
            {
                kind: "request",
                run_id: id,
                parts: [
                    { part_kind: "user-prompt", content: `Prompt for ${id}` },
                ],
                instructions: "",
            },
            {
                kind: "response",
                run_id: id,
                parts: [{ part_kind: "text", content: `Response for ${id}` }],
            },
        ],
        model_name: "gpt-4o",
        created_at: "2026-12-01T10:00:00.000Z",
        completed_at: "2026-12-01T10:00:05.000Z",
        consent_to_share: false,
        ...overrides,
    };
}

describe("runEngine persistence & local truncation", () => {
    let conn: MockDBConnection;
    let db: BeaverDB;
    let localStore: LocalThreadStore;
    let presence: ThreadPresence;
    let repo: ThreadRepository;
    let sessionStore: ReturnType<typeof createStore>;
    let connectHandler: (request: any, callbacks: WSCallbacks) => Promise<void>;
    let cancelSpy: ReturnType<typeof vi.fn>;
    let closeSpy: ReturnType<typeof vi.fn>;
    let session: RunSession;
    let host: RunHost;
    let confirmUndoSpy: ReturnType<typeof vi.fn<RunHost["confirmUndo"]>>;
    let previousUsers: unknown;

    beforeEach(async () => {
        vi.clearAllMocks();
        getPrefMock.mockImplementation((key: unknown) =>
            key === "installedVersion" ? "0.28.0" : undefined,
        );
        previousUsers = (Zotero as any).Users;
        (Zotero as any).Users = {
            getCurrentUserID: vi.fn(() => 0),
            getLocalUserKey: vi.fn(() => "LOCAL-KEY-1"),
            getCurrentUsername: vi.fn(() => ""),
        };

        conn = new MockDBConnection();
        db = new BeaverDB(conn);
        await db.initDatabase("0.28.0");
        localStore = new LocalThreadStore(db);
        presence = new ThreadPresence();
        repo = new ThreadRepository();
        (Zotero as any).Beaver = {
            ...(Zotero as any).Beaver,
            threads: repo,
            presence,
            localMode: true,
            account: { getGeneration: () => 0 },
        };
        repo.start(localStore);
        setClientIdentityProvider(() => ({
            frontendVersion: "0.28.0",
            clientType: "zotero-plugin",
            clientFeatures: [],
        }));

        sessionStore = createStore();
        cancelSpy = vi.fn(async () => {});
        closeSpy = vi.fn();
        connectHandler = async () => {};
        const agentService = {
            connect: vi.fn((req: any, cb: WSCallbacks) =>
                connectHandler(req, cb),
            ),
            send: vi.fn(() => true),
            cancel: cancelSpy,
            close: closeSpy,
            isConnected: vi.fn(() => true),
        } as unknown as AgentRunTransport;

        confirmUndoSpy = vi.fn<RunHost["confirmUndo"]>(() => "skip");
        host = makeHost({ confirmUndo: confirmUndoSpy });
        session = new RunSession(sessionStore, agentService, host);
        installRunSession(session);
    });

    afterEach(async () => {
        repo.dispose();
        presence.dispose();
        (Zotero as any).Users = previousUsers;
        await conn.closeDatabase();
    });

    it("persists a completed run via saveLocalRun with a <=60-char prompt title and preserves user rename on turn 2", async () => {
        const saveSpy = vi.spyOn(repo, "saveLocalRun");
        const longPrompt =
            "/summarize   Explain how   retrieval augmented generation\nworks across large Zotero libraries with annotations";

        connectHandler = async (request, callbacks) => {
            callbacks.onReady({
                subscriptionStatus: "free" as any,
                processingMode: "frontend" as any,
                indexingComplete: false,
            });
            if (!request.thread_id) {
                callbacks.onThread("thread-new-1");
            }
            await callbacks.onPart({
                event: "part",
                run_id: request.run_id,
                message_index: 0,
                part_index: 0,
                part: {
                    part_kind: "text",
                    content: "Here is the explanation.",
                },
            });
            await callbacks.onRunComplete({
                event: "run_complete",
                run_id: request.run_id,
                usage: null,
                cost: null,
                citations: null,
                agent_actions: null,
            });
            callbacks.onDone();
        };

        await withThreadWriter(
            sessionStore.set,
            async (_set, sessionSet) => {
                await startMessageRun(session, sessionStore.get, sessionSet, {
                    prompt: { content: longPrompt },
                    threadId: null,
                    userId: "local",
                    model: makeModel(),
                    modelOptions: {},
                });
            },
            session,
        );

        expect(saveSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                threadId: "thread-new-1",
                zoteroLocalId: "LOCAL-KEY-1",
            }),
            expect.objectContaining({
                thread_id: "thread-new-1",
                status: "completed",
            }),
        );

        const thread = await localStore.getThread("thread-new-1");
        expect(thread).not.toBeNull();
        expect(Array.from(thread!.name).length).toBeLessThanOrEqual(60);
        expect(thread!.name).not.toContain("/summarize");

        const savedRuns = await repo.getLocalThreadRuns("thread-new-1");
        expect(savedRuns.runs).toHaveLength(1);
        expect(savedRuns.runs[0].status).toBe("completed");
        // Writer window's viewed revision stays synced so it is not marked stale.
        expect(sessionStore.get(viewedHistoryRevisionAtom)).toBe(
            presence.getSnapshot().history["thread-new-1"] ?? 0,
        );

        // User renames the thread, then sends turn 2.
        await repo.renameThread("thread-new-1", "User Edited Title");

        await withThreadWriter(
            sessionStore.set,
            async (_set, sessionSet) => {
                await startMessageRun(session, sessionStore.get, sessionSet, {
                    prompt: { content: "Second turn question" },
                    threadId: "thread-new-1",
                    userId: "local",
                    model: makeModel(),
                    modelOptions: {},
                });
            },
            session,
        );

        expect((await localStore.getThread("thread-new-1"))?.name).toBe(
            "User Edited Title",
        );
        expect(
            (await repo.getLocalThreadRuns("thread-new-1")).runs,
        ).toHaveLength(2);
    });

    it("persists an errored run via saveLocalRun when onError fires", async () => {
        const saveSpy = vi.spyOn(repo, "saveLocalRun");

        connectHandler = async (request, callbacks) => {
            callbacks.onReady({
                subscriptionStatus: "free" as any,
                processingMode: "frontend" as any,
                indexingComplete: false,
            });
            callbacks.onThread("thread-err-1");
            await callbacks.onPart({
                event: "part",
                run_id: request.run_id,
                message_index: 0,
                part_index: 0,
                part: { part_kind: "text", content: "Partial before failure" },
            });
            callbacks.onError({
                event: "error",
                run_id: request.run_id,
                type: "local_provider_network",
                message: "Cannot reach Ollama",
                is_retryable: false,
            });
        };

        await withThreadWriter(
            sessionStore.set,
            async (_set, sessionSet) => {
                await startMessageRun(session, sessionStore.get, sessionSet, {
                    prompt: { content: "Trigger error" },
                    threadId: null,
                    userId: "local",
                    model: makeModel(),
                    modelOptions: {},
                });
            },
            session,
        );

        expect(saveSpy).toHaveBeenCalledWith(
            expect.objectContaining({ threadId: "thread-err-1" }),
            expect.objectContaining({
                status: "error",
                error: expect.objectContaining({
                    type: "local_provider_network",
                    message: "Cannot reach Ollama",
                }),
            }),
        );

        const savedRuns = await repo.getLocalThreadRuns("thread-err-1");
        expect(savedRuns.runs).toHaveLength(1);
        expect(savedRuns.runs[0].status).toBe("error");
        expect(savedRuns.runs[0].error?.message).toBe("Cannot reach Ollama");
    });

    it("persists a canceled run via saveLocalRun when the user stops an active run", async () => {
        const saveSpy = vi.spyOn(repo, "saveLocalRun");

        connectHandler = async (request, callbacks) => {
            callbacks.onReady({
                subscriptionStatus: "free" as any,
                processingMode: "frontend" as any,
                indexingComplete: false,
            });
            callbacks.onThread("thread-cancel-1");
            await callbacks.onPart({
                event: "part",
                run_id: request.run_id,
                message_index: 0,
                part_index: 0,
                part: { part_kind: "text", content: "Partial answer" },
            });
        };

        await withThreadWriter(
            sessionStore.set,
            async (_set, sessionSet) => {
                await startMessageRun(session, sessionStore.get, sessionSet, {
                    prompt: { content: "Long question" },
                    threadId: null,
                    userId: "local",
                    model: makeModel(),
                    modelOptions: {},
                });
            },
            session,
        );

        await sessionStore.set(closeWSConnectionAtom);

        expect(saveSpy).toHaveBeenCalledWith(
            expect.objectContaining({ threadId: "thread-cancel-1" }),
            expect.objectContaining({
                status: "canceled",
            }),
        );
        const savedRuns = await repo.getLocalThreadRuns("thread-cancel-1");
        expect(savedRuns.runs).toHaveLength(1);
        expect(savedRuns.runs[0].status).toBe("canceled");
        expect(sessionStore.get(viewedHistoryRevisionAtom)).toBe(
            presence.getSnapshot().history["thread-cancel-1"] ?? 0,
        );
    });

    it("calls truncateLocalRuns (and skips truncateThreadOnServer) during local Regenerate and Auto-Retry", async () => {
        const run1 = makeStoredRun("run-1", {
            created_at: "2026-12-01T10:00:00.000Z",
            completed_at: "2026-12-01T10:00:05.000Z",
        });
        const run2 = makeStoredRun("run-2", {
            status: "error",
            error: {
                type: "local_provider_network",
                message: "Timed out",
                is_retryable: true,
            },
            created_at: "2026-12-01T10:01:00.000Z",
            completed_at: "2026-12-01T10:01:05.000Z",
        });
        await repo.saveLocalRun(
            { threadId: "t-existing", initialTitle: "Existing Chat" },
            run1,
        );
        await repo.saveLocalRun(
            { threadId: "t-existing", initialTitle: "Existing Chat" },
            run2,
        );

        sessionStore.set(currentThreadIdAtom, "t-existing");
        sessionStore.set(threadRunsAtom, [run1, run2]);
        sessionStore.set(activeRunAtom, null);
        sessionStore.set(
            viewedHistoryRevisionAtom,
            presence.getSnapshot().history["t-existing"] ?? 0,
        );

        const truncateSpy = vi.spyOn(repo, "truncateLocalRuns");

        connectHandler = async (request, callbacks) => {
            callbacks.onReady({
                subscriptionStatus: "free" as any,
                processingMode: "frontend" as any,
                indexingComplete: false,
            });
            await callbacks.onRunComplete({
                event: "run_complete",
                run_id: request.run_id,
                usage: null,
                cost: null,
                citations: null,
                agent_actions: null,
            });
            callbacks.onDone();
        };

        await sessionStore.set(regenerateFromRunAtom, { runId: "run-2" });

        expect(truncateSpy).toHaveBeenCalledWith("t-existing", ["run-2"]);
        let persisted = await repo.getLocalThreadRuns("t-existing");
        expect(persisted.runs.map((r) => r.id)).toHaveLength(2);
        expect(persisted.runs.map((r) => r.id)).not.toContain("run-2");

        // Now mark the new second run as errored and run autoRetryErroredRunAtom.
        const currentRuns = sessionStore.get(threadRunsAtom);
        const replacementRun = {
            ...currentRuns[1],
            status: "error" as const,
            error: {
                type: "local_provider_network",
                message: "Retry me",
                is_retryable: true,
            },
        };
        await repo.saveLocalRun(
            { threadId: "t-existing", initialTitle: "Existing Chat" },
            replacementRun,
        );
        sessionStore.set(threadRunsAtom, [currentRuns[0], replacementRun]);
        sessionStore.set(
            viewedHistoryRevisionAtom,
            presence.getSnapshot().history["t-existing"] ?? 0,
        );
        truncateSpy.mockClear();

        await sessionStore.set(autoRetryErroredRunAtom, replacementRun.id);

        expect(truncateSpy).toHaveBeenCalledWith("t-existing", [
            replacementRun.id,
        ]);
        persisted = await repo.getLocalThreadRuns("t-existing");
        expect(persisted.runs.map((r) => r.id)).not.toContain(
            replacementRun.id,
        );
        expect(persisted.runs).toHaveLength(2);
    });

    it("persists canceled active run if user cancels undo confirmation during regenerate, and truncates it when confirmed", async () => {
        const run1 = makeStoredRun("run-1", {
            thread_id: "t-live-regen",
        });
        await repo.saveLocalRun(
            { threadId: "t-live-regen", initialTitle: "Live Regen" },
            run1,
        );
        const liveRun = makeStoredRun("run-live", {
            thread_id: "t-live-regen",
            status: "in_progress",
            completed_at: undefined,
        });
        sessionStore.set(currentThreadIdAtom, "t-live-regen");
        sessionStore.set(threadRunsAtom, [run1]);
        sessionStore.set(activeRunAtom, liveRun);
        sessionStore.set(
            viewedHistoryRevisionAtom,
            presence.getSnapshot().history["t-live-regen"] ?? 0,
        );

        confirmUndoSpy.mockReturnValueOnce("cancel");
        await sessionStore.set(regenerateFromRunAtom, { runId: "run-live" });

        // Canceled run was preserved when user aborted the undo confirmation.
        let persisted = await repo.getLocalThreadRuns("t-live-regen");
        expect(
            persisted.runs.map((r) => ({ id: r.id, status: r.status })),
        ).toEqual([
            { id: "run-1", status: "completed" },
            { id: "run-live", status: "canceled" },
        ]);

        // Now confirm regeneration from run-live -> truncates run-live and saves replacement.
        confirmUndoSpy.mockReturnValueOnce("skip");
        connectHandler = async (request, callbacks) => {
            callbacks.onReady({
                subscriptionStatus: "free" as any,
                processingMode: "frontend" as any,
                indexingComplete: false,
            });
            await callbacks.onRunComplete({
                event: "run_complete",
                run_id: request.run_id,
                usage: null,
                cost: null,
                citations: null,
                agent_actions: null,
            });
            callbacks.onDone();
        };

        await sessionStore.set(regenerateFromRunAtom, { runId: "run-live" });
        persisted = await repo.getLocalThreadRuns("t-live-regen");
        expect(persisted.runs.map((r) => r.id)).not.toContain("run-live");
        expect(persisted.runs).toHaveLength(2);
    });
});
