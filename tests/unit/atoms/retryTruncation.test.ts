import { viewedHistoryRevisionAtom } from '../../../src/services/agentRuns/threadAdmission';
import { initializeWindowRuntime } from '../../../react/runtime/windowRuntime';
import { currentWriter, releaseWriter } from '../../../src/services/agentRuns/threadWriter';
import { getRunSession } from '../../../src/services/agentRuns/runSession';
import { threadAdmissionAtom, threadConflictAtom } from '../../../src/services/agentRuns/threadAdmission';
import { accountRevisionAtom, isProfileLoadedAtom, localZoteroLibrariesAtom } from '../../../react/atoms/profile';
/**
 * A retry commits its removal in local SQLite before anything in memory
 * changes: confirm dialog (consent) -> `Zotero.Beaver.threads.truncateLocalRuns`
 * (commit) -> undo -> local removal -> send. If truncation rejects, nothing
 * moves on disk or in UI state.
 *
 * Every retry surface — the run-footer retry button, the error-card retry,
 * edit-and-retry, and auto-retry — goes through the same code
 * (`startRegenerateRun` / `startAutoRetryRun` + `truncateLocalRuns`), so
 * these tests drive the public atoms of each surface.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    connectMock,
    truncateMock,
    loadThreadRunsMock,
    undoEditMetadataMock,
    undoMergeItemsMock,
    cleanupAnnotationsMock,
    cancelMock,
    historyMock,
    runtimeState,
    mockAgentService,
} = vi.hoisted(() => {
    const connectMock = vi.fn().mockResolvedValue(undefined);
    const cancelMock = vi.fn().mockResolvedValue(undefined);
    const mockAgentService = {
        connect: connectMock,
        close: vi.fn(),
        cancel: cancelMock,
        cancelHandoff: () => null,
        canLeaveRun: () => false,
        leaveRun: () => false,
        isReattaching: () => false,
        isConnected: () => false,
    } as any;
    return {
        runtimeState: { value: undefined as any },
        historyMock: vi.fn(),
        connectMock,
        truncateMock: vi.fn(),
        loadThreadRunsMock: vi.fn(),
        undoEditMetadataMock: vi.fn().mockResolvedValue(undefined),
        undoMergeItemsMock: vi.fn().mockResolvedValue(undefined),
        // The last await before a replacement writes anything — and on the
        // new-thread path, the only one.
        cleanupAnnotationsMock: vi.fn().mockResolvedValue(undefined),
        // The FIRST await, reached only when the retried run is still live.
        cancelMock,
        mockAgentService,
    };
});
vi.mock('../../../react/runtime/localAgentService', () => ({
    localAgentService: mockAgentService,
    activeAgentService: () => mockAgentService,
}));
vi.mock('@beaver/agent-core/run-state/loadThreadRuns', () => ({
    loadThreadRuns: loadThreadRunsMock,
}));
vi.mock('@beaver/agent-core/transport/clientIdentity', () => ({
    resolveClientIdentity: vi.fn(() => ({
        frontendVersion: '0.0.0-test',
        clientType: 'zotero-plugin',
        clientFeatures: [],
        zoteroInstance: {},
    })),
}));
vi.mock('../../../react/atoms/applicationState', () => ({
    getApplicationStateProvider: vi.fn(() => async () => ({})),
}));
vi.mock('../../../src/services/systemNotifications', () => ({
    notifyRunComplete: vi.fn(),
    notifyUserQuestion: vi.fn(),
}));
vi.mock('@beaver/agent-core/transport/clients/diagnosticsService', () => ({
    reportConnectionFailure: vi.fn(),
}));
vi.mock('../../../src/beaver-extract', () => ({ prewarmMuPDFWorker: vi.fn() }));
vi.mock('../../../react/utils/annotationUtils', () => ({
    BeaverTemporaryAnnotations: { cleanupAll: cleanupAnnotationsMock },
}));
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

import type { AgentRun } from '@beaver/agent-core/agents/types';
import { store } from '../../../react/store';
import {
    activeRunAtom,
    currentThreadIdAtom,
    threadRunsAtom,
} from '@beaver/agent-core/run-state/atoms';
import { citationsAtom } from '@beaver/agent-core/citations/atoms';
import { threadAgentActionsAtom } from '../../../react/agents/agentActions';
import { popupMessagesAtom } from '../../../react/atoms/ui';
import type { PopupMessage } from '../../../react/types/popupMessage';
import { newThreadAtom, threadNavigationSeqAtom } from '../../../react/atoms/threads';
import {
    autoRetryErroredRunAtom,
    isWSChatPendingAtom,
    regenerateFromRunAtom,
    regenerateWithEditedPromptAtom,
    autoResumeErroredRunAtom,
    resumeFromRunAtom,
    retryPendingRunIdAtom,
    sendWSMessageAtom,
    wsErrorAtom,
    closeWSConnectionAtom,
    createWSCallbacks,
} from '../../../react/atoms/agentRunAtoms';
import { selectedModelAtom } from '../../../react/atoms/models';
import { sessionAtom } from '../../../react/atoms/auth';
import {
    currentMessageContentAtom, currentMessageItemsAtom,
    currentMessageFiltersAtom, currentReaderAttachmentAtom, readerActionContextAtom,
} from '../../../react/atoms/messageComposition';

import { currentNoteItemAtom } from '../../../react/atoms/zoteroContext';
import { chatStore } from '../../helpers/runSession';

function makeRun(id: string, overrides: Partial<AgentRun> = {}): AgentRun {
    return {
        id,
        user_id: 'user-1',
        thread_id: 'thread-1',
        agent_name: 'beaver',
        user_prompt: { content: `prompt for ${id}` },
        status: 'completed',
        model_messages: [],
        created_at: new Date().toISOString(),
        consent_to_share: false,
        model_name: 'test-model',
        ...overrides,
    } as AgentRun;
}

function makeAppliedMerge(id: string, runId: string, createdAt = new Date().toISOString()) {
    return {
        id,
        run_id: runId,
        action_type: 'merge_items',
        status: 'applied',
        created_at: createdAt,
    } as any;
}

function makeAppliedMetadataEdit(id: string, runId: string) {
    return {
        id,
        run_id: runId,
        action_type: 'edit_metadata',
        status: 'applied',
        created_at: new Date().toISOString(),
    } as any;
}

/**
 * What a chat switch looks like from inside an awaited call.
 *
 * Models the real ordering rather than the convenient one: `loadThreadAtom`
 * bumps the navigation counter before its own awaits and writes the new thread
 * id only after them, so a replacement checking mid-flight sees the counter
 * move while the id still reads as the chat being left. `newThreadAtom` from an
 * unnamed first run never changes the id at all.
 */
function beginNavigation() {
    store.set(threadNavigationSeqAtom, (seq: number) => seq + 1);
    // What `cancelActiveRunIfNeeded` does on the way out of the old chat. The
    // guard relies on it: the pending flag it does not own is released here,
    // not by the abandoned replacement.
    chatStore().set(isWSChatPendingAtom, false);
}

/** A successful truncation report naming exactly the given runs. */
function okReport(deletedRunIds: string[]) {
    return { deleted_run_ids: deletedRunIds, refused_run_ids: [], reason: null };
}

/** The request handed to the transport by the most recent send. */
function sentRequest(): any {
    expect(connectMock).toHaveBeenCalled();
    return connectMock.mock.calls[connectMock.mock.calls.length - 1][0];
}

function threadRunIds(): string[] {
    return store.get(threadRunsAtom).map((run: AgentRun) => run.id);
}

function popupTitles(): Array<string | undefined> {
    return store.get(popupMessagesAtom).map((m: PopupMessage) => m.title);
}

const promptConfirmMock = vi.fn();

describe('retry via synchronous truncation', () => {
    beforeEach(() => {
        releaseWriter(getRunSession());
        runtimeState.value = undefined;
        delete (Zotero as any).Beaver?.presence;
        chatStore().set(viewedHistoryRevisionAtom, 0);
        chatStore().set(threadAdmissionAtom, {
            threadId: "thread-1", tailRunId: null, activity: { state: "idle", run_id: null },
        });
        chatStore().set(threadConflictAtom, null);
        vi.clearAllMocks();
        connectMock.mockResolvedValue(undefined);
        truncateMock.mockResolvedValue(undefined);
        loadThreadRunsMock.mockResolvedValue({
            runs: [],
            citations: [],
            agentActions: [],
        });
        undoEditMetadataMock.mockResolvedValue(undefined);
        undoMergeItemsMock.mockResolvedValue(undefined);
        // The session undoes through the instance's library operations.
        (globalThis as any).Zotero.Beaver = {
            ...((globalThis as any).Zotero.Beaver ?? {}),
            localMode: true,
            threads: {
                truncateLocalRuns: truncateMock,
                saveLocalRun: vi.fn().mockResolvedValue(undefined),
                getThread: vi.fn().mockResolvedValue({ id: 'thread-1', name: 'Test thread' }),
                getLocalThreadRuns: historyMock,
                invalidateViews: vi.fn(),
            },
            libraryOperations: {
                run: (name: string, args: unknown[]) =>
                    name === 'undoEditMetadataAction' ? undoEditMetadataMock(...args)
                        : name === 'undoMergeItemsAction' ? undoMergeItemsMock(...args)
                            : Promise.resolve(undefined),
            },
        };
        cleanupAnnotationsMock.mockResolvedValue(undefined);
        cancelMock.mockResolvedValue(undefined);
        // 'Undo && Retry' = 0, cancel = 1, 'Retry' (skip undo) = 2.
        promptConfirmMock.mockReturnValue(2);
        (globalThis as any).Zotero.Prompt = {
            confirm: promptConfirmMock,
            BUTTON_TITLE_CANCEL: "Cancel",
        };

        store.set(sessionAtom, { user: { id: "user-1" } } as any);
        store.set(selectedModelAtom, {
            name: "test-model",
            provider: "test",
        } as any);
        // The store is a module singleton, so a send left pending by the
        // previous test would silently block the next one.
        chatStore().set(isWSChatPendingAtom, false);
        chatStore().set(wsErrorAtom, null);
        chatStore().set(currentThreadIdAtom, "thread-1");
        chatStore().set(activeRunAtom, null);
        chatStore().set(threadRunsAtom, []);
        store.set(threadAgentActionsAtom, []);
        chatStore().set(citationsAtom, []);
        store.set(popupMessagesAtom, []);
        chatStore().set(retryPendingRunIdAtom, null);
        store.set(threadNavigationSeqAtom, 0);
    });

    describe('stop while the removal commits', () => {
        beforeEach(() => {
            initializeWindowRuntime({
                id: 'stop-during-commit',
                status: 'ready',
                hostWindow: Zotero.getMainWindow(),
            } as any);
            chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
            chatStore().set(activeRunAtom, null);
        });

        /** The user presses Stop while `truncateLocalRuns` is in flight. */
        function stopDuringTruncate() {
            truncateMock.mockImplementation(async () => {
                await store.set(closeWSConnectionAtom);
            });
        }

        function lastRun(): AgentRun {
            return store.get(threadRunsAtom).at(-1)!;
        }

        it('keeps an edited prompt as a stopped message once the turn is removed', async () => {
            stopDuringTruncate();

            await store.set(regenerateWithEditedPromptAtom, {
                runId: 'b',
                editedPrompt: { content: 'rewritten' },
            });

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['b']);
            expect(connectMock).not.toHaveBeenCalled();
            expect(cancelMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toHaveLength(2);
            expect(threadRunIds()[0]).toBe('a');
            expect(lastRun().status).toBe('canceled');
            expect(lastRun().user_prompt.content).toBe('rewritten');
            expect(store.get(activeRunAtom)).toBeNull();
            expect(store.get(isWSChatPendingAtom)).toBe(false);
            expect(store.get(retryPendingRunIdAtom)).toBeNull();
            expect(currentWriter(getRunSession())).toBeUndefined();
        });

        it('keeps a retried prompt as a stopped message when the only turn is removed', async () => {
            chatStore().set(threadRunsAtom, [makeRun('b')]);
            stopDuringTruncate();

            await store.set(regenerateFromRunAtom, { runId: 'b' });

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['b']);
            expect(connectMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toHaveLength(1);
            expect(lastRun().id).not.toBe('b');
            expect(lastRun().status).toBe('canceled');
            expect(lastRun().user_prompt.content).toBe('prompt for b');
        });

        it('finishes the confirmed undo before applying a Stop pressed during it', async () => {
            store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('edit', 'b')]);
            promptConfirmMock.mockReturnValue(0);
            truncateMock.mockResolvedValue(undefined);
            undoEditMetadataMock.mockImplementation(async () => {
                await store.set(closeWSConnectionAtom);
            });

            await store.set(regenerateFromRunAtom, { runId: 'b' });

            expect(undoEditMetadataMock).toHaveBeenCalledOnce();
            expect(store.get(threadAgentActionsAtom)).toEqual([]);
            expect(connectMock).not.toHaveBeenCalled();
            expect(lastRun().status).toBe('canceled');
        });

        it("keeps an automatic retry's prompt as a stopped message", async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b', { status: 'error' })]);
            stopDuringTruncate();

            await store.set(autoRetryErroredRunAtom, 'b');

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['b']);
            expect(connectMock).not.toHaveBeenCalled();
            expect(cancelMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toHaveLength(2);
            expect(lastRun().status).toBe('canceled');
            expect(lastRun().user_prompt.content).toBe('prompt for b');
            expect(store.get(isWSChatPendingAtom)).toBe(false);
            expect(store.get(retryPendingRunIdAtom)).toBeNull();
        });
    });

    it("restores only the normal send that receives an admission conflict", async () => {
        store.set(currentMessageContentAtom, "original draft");
        await store.set(sendWSMessageAtom, "expanded prompt");
        const callbacks = connectMock.mock.calls.at(-1)![1];
        expect(store.get(currentMessageContentAtom)).toBe("");
        callbacks.onError({ type: "thread_tail_mismatch", run_id: store.get(activeRunAtom)!.id, error: "Changed" });
        expect(store.get(currentMessageContentAtom)).toBe("original draft");
        expect(store.get(isWSChatPendingAtom)).toBe(false);
    });
    it.each(["navigation", "run", "ordinary error", "cancellation"])("invalidates restoration after %s", async (transition) => {
        chatStore().set(activeRunAtom, makeRun("restore", { status: "in_progress" }));
        const restore = vi.fn();
        const callbacks = createWSCallbacks(chatStore().set, () => null, restore);
        if (transition === "navigation") store.set(threadNavigationSeqAtom, 1);
        if (transition === "run") chatStore().set(activeRunAtom, makeRun("different", { status: "in_progress" }));
        if (transition === "ordinary error") callbacks.onError!({ type: "connection_error", error: "Offline" } as any);
        if (transition === "cancellation") await store.set(closeWSConnectionAtom);
        callbacks.onError!({ type: "thread_tail_mismatch", run_id: "restore", error: "Changed" } as any);
        expect(restore).not.toHaveBeenCalled();
    });

    describe('new-run continuation offers', () => {
        function offeredRun() {
            return makeRun('batch-run', {
                continuation: {
                    kind: 'batch_next_tranche',
                    mode: 'new_run',
                    prompt: 'Continue with the next tranche of tagging papers.',
                    title: 'Continue batch job',
                    message: '100 items handled; 374 remained.',
                    continue_label: 'Continue with the next tranche',
                    payload: { batch_id: 'b1' },
                },
            });
        }

        it('sends the persisted prompt as a normal message and preserves the completed run', async () => {
            const run = offeredRun();
            chatStore().set(activeRunAtom, run);

            await store.set(resumeFromRunAtom, {
                runId: run.id, userMessage: 'Only use existing tags.',
            });

            const request = sentRequest();
            expect(request.user_prompt.content).toBe(
                `${run.continuation!.prompt}\n\nOnly use existing tags.`,
            );
            expect(request.user_prompt.is_resume).toBe(false);
            expect(request.user_prompt.resumes_run_id).toBeUndefined();
            expect(request.user_prompt.resume_trigger).toBeUndefined();
            expect(request.user_prompt.continuation).toEqual({
                kind: 'batch_next_tranche', payload: { batch_id: 'b1' },
            });
            expect(threadRunIds()).toContain(run.id);
            expect(truncateMock).not.toHaveBeenCalled();
            expect(store.get(activeRunAtom)?.user_prompt.content).toBe(request.user_prompt.content);

            await store.set(resumeFromRunAtom, run.id);
            expect(connectMock).toHaveBeenCalledTimes(1);
        });

        it.each([false, true])('preserves composer input when connection failure is %s', async (fails) => {
            const run = offeredRun();
            chatStore().set(threadRunsAtom, [run]);
            const draft = 'My unrelated follow-up';
            const items = [{ id: 1 }, { id: 2 }] as any;
            const reader = { id: 3 } as any;
            const filters = { libraryIds: [1], collectionIds: [], tagSelections: [] };
            store.set(currentMessageContentAtom, draft);
            store.set(currentMessageItemsAtom, items);
            store.set(currentMessageFiltersAtom, filters);
            store.set(currentReaderAttachmentAtom, reader);
            if (fails) connectMock.mockRejectedValue(new Error('connection failed'));
            try {
                await store.set(resumeFromRunAtom, run.id);
                const request = sentRequest();
                expect(request.user_prompt.attachments).toBeUndefined();
                expect(request.user_prompt.filters).toBeUndefined();
                expect(store.get(currentMessageContentAtom)).toBe(draft);
                expect(store.get(currentMessageItemsAtom)).toBe(items);
                expect(store.get(currentMessageFiltersAtom)).toBe(filters);
                expect(store.get(currentReaderAttachmentAtom)).toBe(reader);
            } finally {
                store.set(currentMessageContentAtom, '');
                store.set(currentMessageItemsAtom, []);
                store.set(currentMessageFiltersAtom, { libraryIds: [], collectionIds: [], tagSelections: [] });
                store.set(currentReaderAttachmentAtom, null);
            }
        });

        it('submits an offer reloaded from thread history', async () => {
            const run = JSON.parse(JSON.stringify(offeredRun()));
            chatStore().set(threadRunsAtom, [run]);
            await store.set(resumeFromRunAtom, run.id);
            expect(sentRequest().user_prompt.content).toBe(run.continuation.prompt);
        });

        it('does not submit an offer from an earlier run', async () => {
            const run = offeredRun();
            chatStore().set(threadRunsAtom, [run, makeRun('later-run')]);
            await store.set(resumeFromRunAtom, run.id);
            expect(connectMock).not.toHaveBeenCalled();
        });

        it('does not fall back to resume when the new-run prompt is missing', async () => {
            const run = offeredRun();
            delete run.continuation!.prompt;
            chatStore().set(threadRunsAtom, [run]);
            await store.set(resumeFromRunAtom, run.id);
            expect(connectMock).not.toHaveBeenCalled();
        });

        it('keeps approval-timeout offers on the resume path', async () => {
            const run = offeredRun();
            run.continuation = {
                ...run.continuation!, kind: 'batch_approval', mode: 'resume', prompt: null,
            };
            chatStore().set(threadRunsAtom, [run]);
            await store.set(resumeFromRunAtom, run.id);
            expect(sentRequest().user_prompt.is_resume).toBe(true);
            expect(sentRequest().user_prompt.resumes_run_id).toBe(run.id);
            expect(sentRequest().user_prompt.content).toBe('');
        });
    });

    it('cancel in the confirm dialog aborts with no POST and no local change', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
        store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('act-1', 'b')]);
        promptConfirmMock.mockReturnValue(1); // cancel

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        expect(promptConfirmMock).toHaveBeenCalled();
        expect(truncateMock).not.toHaveBeenCalled();
        expect(connectMock).not.toHaveBeenCalled();
        expect(threadRunIds()).toEqual(['a', 'b']);
        expect(store.get(threadAgentActionsAtom)).toHaveLength(1);
        expect(store.get(isWSChatPendingAtom)).toBe(false);
    });

    it('retrying the first turn stops and removes its streaming follow-up before sending', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a')]);
        chatStore().set(activeRunAtom, makeRun('b', { status: 'in_progress' }));
        chatStore().set(isWSChatPendingAtom, true);
        store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('act-b', 'b')]);
        chatStore().set(citationsAtom, [{ run_id: 'b' } as any]);
        promptConfirmMock.mockReturnValue(0);
        truncateMock.mockImplementation(async (_thread, ids) => {
            expect(cancelMock).toHaveBeenCalledOnce();
            expect(store.get(activeRunAtom)).toBeNull();
            expect(ids).toEqual(['a', 'b']);
            return okReport(ids);
        });

        await store.set(regenerateFromRunAtom, { runId: 'a' });

        expect(truncateMock).toHaveBeenCalledOnce();
        expect(undoEditMetadataMock).toHaveBeenCalledOnce();
        expect(threadRunIds()).toEqual([]);
        expect(store.get(threadAgentActionsAtom)).toEqual([]);
        expect(store.get(citationsAtom)).toEqual([]);
        expect(sentRequest().user_prompt.content).toBe('prompt for a');
        expect(loadThreadRunsMock).not.toHaveBeenCalled();
        expect(popupTitles()).not.toContain('Chat changed elsewhere');
        expect(promptConfirmMock).toHaveBeenCalledOnce();
    });

    it('retains the stopped follow-up when truncation fails', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a')]);
        chatStore().set(activeRunAtom, makeRun('b', { status: 'in_progress' }));
        chatStore().set(isWSChatPendingAtom, true);
        truncateMock.mockRejectedValue(new Error('network down'));

        await store.set(regenerateFromRunAtom, { runId: 'a' });

        expect(threadRunIds()).toEqual(['a', 'b']);
        expect(store.get(threadRunsAtom)[1].status).toBe('canceled');
        expect(store.get(activeRunAtom)).toBeNull();
        expect(store.get(isWSChatPendingAtom)).toBe(false);
        expect(connectMock).not.toHaveBeenCalled();
    });

    it('sets regeneration_error over an intact thread when local truncation fails', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b'), makeRun('c')]);
        chatStore().set(citationsAtom, [{ run_id: 'c' } as any]);
        truncateMock.mockRejectedValue(new Error('sqlite failed'));

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        expect(truncateMock).toHaveBeenCalledWith('thread-1', ['b', 'c']);
        expect(connectMock).not.toHaveBeenCalled();
        // Nothing moved: runs, citations, and the loading flags are untouched.
        expect(threadRunIds()).toEqual(['a', 'b', 'c']);
        expect(store.get(citationsAtom)).toHaveLength(1);
        expect(store.get(isWSChatPendingAtom)).toBe(false);
        expect(store.get(retryPendingRunIdAtom)).toBeNull();
        expect(store.get(wsErrorAtom)?.type).toBe('regeneration_error');
    });

    it('shows the retry loading state exactly while the removal commits', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
        truncateMock.mockImplementation(async () => {
            // The clicked run's retry is pending during the commit — this is
            // what the retry buttons render their spinner from.
            expect(store.get(retryPendingRunIdAtom)).toBe('b');
            expect(store.get(isWSChatPendingAtom)).toBe(true);
            return okReport(['b']);
        });

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        // Cleared once the replacement run shell took over.
        expect(store.get(retryPendingRunIdAtom)).toBeNull();
        expect(connectMock).toHaveBeenCalled();
    });

    it('offers to undo an applied duplicate merge and undoes it on confirm', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
        const merge = makeAppliedMerge('merge-1', 'b');
        store.set(threadAgentActionsAtom, [merge]);
        promptConfirmMock.mockReturnValue(0); // Undo && Retry
        truncateMock.mockImplementation(async (_thread, ids) => okReport(ids));

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        expect(promptConfirmMock).toHaveBeenCalledOnce();
        expect(promptConfirmMock.mock.calls[0][0].text).toContain('1 duplicate merge');
        expect(undoMergeItemsMock).toHaveBeenCalledWith(merge);
        expect(threadRunIds()).toEqual(['a']);
    });

    describe('table changes', () => {
        /** A run whose create_table call returned a table record. */
        function makeTableRun(id: string): AgentRun {
            return makeRun(id, {
                model_messages: [
                    {
                        kind: 'response',
                        parts: [{ part_kind: 'tool-call', tool_name: 'create_table', tool_call_id: 'tc-1', args: {} }],
                    },
                    {
                        kind: 'request',
                        parts: [{
                            part_kind: 'tool-return',
                            tool_name: 'create_table',
                            tool_call_id: 'tc-1',
                            content: { ok: true },
                            metadata: {
                                view: {
                                    view_type: 'table',
                                    record: { reference: { kind: 'table', key: 'TABLE001', title: 'Effect sizes' } },
                                },
                            },
                        }],
                    },
                ],
            } as any);
        }

        const TABLES_NOTE = 'This response created or filled tables. Retrying leaves those tables unchanged, '
            + 'but Beaver might create or fill a table again.';

        it('notes that tables are kept when the dialog lists other changes', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeTableRun('b')]);
            store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('edit-1', 'b')]);
            truncateMock.mockImplementation(async (_thread, ids) => okReport(ids));

            await store.set(regenerateFromRunAtom, { runId: 'b' });

            expect(promptConfirmMock).toHaveBeenCalledOnce();
            const text: string = promptConfirmMock.mock.calls[0][0].text;
            expect(text).toContain('1 metadata edit');
            expect(text).toContain(TABLES_NOTE);
        });

        it('leaves the note out when no removed run wrote a table', async () => {
            // The kept run wrote a table; only the removed runs count.
            chatStore().set(threadRunsAtom, [makeTableRun('a'), makeRun('b')]);
            store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('edit-1', 'b')]);
            truncateMock.mockImplementation(async (_thread, ids) => okReport(ids));

            await store.set(regenerateFromRunAtom, { runId: 'b' });

            expect(promptConfirmMock.mock.calls[0][0].text).not.toContain('tables');
        });

        it('asks before retrying a response whose only changes are to tables', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeTableRun('b')]);
            truncateMock.mockImplementation(async (_thread, ids) => okReport(ids));
            promptConfirmMock.mockReturnValue(0); // 'Retry'

            await store.set(regenerateFromRunAtom, { runId: 'b' });

            expect(promptConfirmMock).toHaveBeenCalledOnce();
            const options = promptConfirmMock.mock.calls[0][0];
            expect(options.text).toContain(TABLES_NOTE);
            expect(options.text).not.toMatch(/credit|cost/i);
            expect(options.button0).toBe('Retry');
            expect(options.button2).toBeUndefined();
            expect(connectMock).toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a']);
        });

        it('leaves the thread intact when that confirmation is canceled', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeTableRun('b')]);
            promptConfirmMock.mockReturnValue(1); // cancel, also Escape

            await store.set(regenerateFromRunAtom, { runId: 'b' });

            expect(truncateMock).not.toHaveBeenCalled();
            expect(connectMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'b']);
            expect(store.get(isWSChatPendingAtom)).toBe(false);
        });
    });

    describe('a failed answer to a parked run\'s cards', () => {
        const ANSWER = { type: 'ask_user_question_response', question_id: 'q-1', answers: ['Yes'] };
        const JOB_ANSWER = { type: 'job_wait_response', request_id: 'resume-tc-job', job_id: 'job-1', status: 'done', result: { kind: 'table_fill' } };

        /** A run that parked on a question and a fill, after writing a table. */
        function makeParkedRun(id: string): AgentRun {
            const deferral = (toolCallId: string, kind: string) => ({
                kind, tool_call_id: toolCallId, tool_name: kind, correlation_id: `corr-${toolCallId}`,
                request: { toolcall_id: toolCallId, question_id: 'q-1' },
            });
            return makeRun(id, {
                status: 'parked',
                model_messages: [
                    { kind: 'response', parts: [{ part_kind: 'tool-call', tool_name: 'create_table', tool_call_id: 'tc-create', args: {} }] },
                    {
                        kind: 'request',
                        parts: [{
                            part_kind: 'tool-return', tool_name: 'create_table', tool_call_id: 'tc-create', content: { ok: true },
                            metadata: { view: { view_type: 'table', record: { reference: { kind: 'table', key: 'TABLE001', title: 'Papers' } } } },
                        }],
                    },
                    {
                        kind: 'response',
                        parts: [
                            { part_kind: 'tool-call', tool_name: 'ask_user_question', tool_call_id: 'tc-q', args: {} },
                            { part_kind: 'tool-call', tool_name: 'fill_table', tool_call_id: 'tc-job', args: {} },
                        ],
                    },
                ],
                parked: {
                    version: 1, parked_at: '2026-11-28T10:00:00Z', reason: 'timeout',
                    requests: [deferral('tc-q', 'ask_user_question'), deferral('tc-job', 'table_fill')],
                },
            } as any);
        }

        function makeAnswerRun(id: string, deferredResults: Record<string, any>): AgentRun {
            return makeRun(id, {
                status: 'error',
                error: { type: 'authentication_error', message: '401' },
                user_prompt: { content: '', resumes_run_id: 'parked', deferred_results: deferredResults },
            } as any);
        }

        beforeEach(() => {
            truncateMock.mockImplementation(async (_thread, ids) => okReport(ids));
            (Zotero as any).Beaver.tableFills = { sendable: () => true, agent: { resendAnswer: (answer: unknown) => answer } };
        });

        it('Retry starts the whole response over, after asking about its table', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeParkedRun('parked'), makeAnswerRun('answer', { 'tc-q': ANSWER })]);
            promptConfirmMock.mockReturnValue(0); // Retry

            await store.set(regenerateFromRunAtom, { runId: 'answer' });

            expect(promptConfirmMock.mock.calls[0][0].text).toContain('created or filled tables');
            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['parked', 'answer']);
            expect(sentRequest().user_prompt).toEqual({ content: 'prompt for parked' });
        });

        it('Retry of a response that finished after its cards starts it over', async () => {
            const answer = { ...makeAnswerRun('answer', { 'tc-q': ANSWER }), status: 'completed', error: undefined } as AgentRun;
            chatStore().set(threadRunsAtom, [makeRun('a'), makeParkedRun('parked'), answer]);
            promptConfirmMock.mockReturnValue(0); // Retry

            await store.set(regenerateFromRunAtom, { runId: 'answer' });

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['parked', 'answer']);
            expect(sentRequest().user_prompt.content).toBe('prompt for parked');
        });

        it('Resume removes only the answer and sends it to the parked run again', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeParkedRun('parked'), makeAnswerRun('answer', { 'tc-q': ANSWER })]);

            await store.set(resumeFromRunAtom, { runId: 'answer' });

            // The parked run wrote a table, but it is not removed: no dialog.
            expect(promptConfirmMock).not.toHaveBeenCalled();
            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['answer']);
            expect(threadRunIds()).toEqual(['a', 'parked']);
            const request = sentRequest();
            expect(request.expected_tail_run_id).toBe('parked');
            expect(request.retry_trigger).toBe('user');
            expect(request.user_prompt).toEqual({ content: '', deferred_results: { 'tc-q': ANSWER }, resumes_run_id: 'parked' });
        });

        it('asks first when the failed answer created the table its approval was for', async () => {
            // The answer approved a create_table call parked with the question; it
            // may have run before the answer failed.
            const answer = makeAnswerRun('answer', { 'tc-q': ANSWER, 'tc-approved': { type: 'table_card_response', card_id: 'card-1', approved: true } });
            const parked = makeParkedRun('parked');
            (parked.model_messages[2] as any).parts.push({ part_kind: 'tool-call', tool_name: 'create_table', tool_call_id: 'tc-approved', args: {} });
            chatStore().set(threadRunsAtom, [makeRun('a'), parked, answer]);
            promptConfirmMock.mockReturnValue(1); // cancel

            await store.set(resumeFromRunAtom, { runId: 'answer' });

            expect(promptConfirmMock).toHaveBeenCalledOnce();
            expect(promptConfirmMock.mock.calls[0][0].text).toContain('created or filled tables');
            expect(truncateMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'parked', 'answer']);
        });

        it('resumes from the answer when the continuation of it failed too', async () => {
            const continuation = makeRun('continued', {
                status: 'error',
                user_prompt: { content: '', is_resume: true, resumes_run_id: 'answer' },
            });
            chatStore().set(threadRunsAtom, [
                makeRun('a'), makeParkedRun('parked'), makeAnswerRun('answer', { 'tc-q': ANSWER }), continuation,
            ]);

            await store.set(resumeFromRunAtom, { runId: 'continued' });

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['answer', 'continued']);
            expect(sentRequest().user_prompt.deferred_results).toEqual({ 'tc-q': ANSWER });
            expect(sentRequest().user_prompt.resumes_run_id).toBe('parked');
        });

        it('sends a fill result again as it may leave the device now', async () => {
            const resendAnswer = vi.fn((answer: any) => ({ ...answer, result: { kind: 'table_fill', refiltered: true } }));
            (Zotero as any).Beaver.tableFills = { sendable: () => true, agent: { resendAnswer } };
            chatStore().set(threadRunsAtom, [makeRun('a'), makeParkedRun('parked'), makeAnswerRun('answer', { 'tc-job': JOB_ANSWER })]);

            await store.set(resumeFromRunAtom, { runId: 'answer' });

            expect(resendAnswer).toHaveBeenCalledWith(JOB_ANSWER);
            expect(sentRequest().user_prompt.deferred_results['tc-job'].result).toEqual({ kind: 'table_fill', refiltered: true });
        });

        it('leaves out an answer that names an item of a library excluded since, keeping its card open', async () => {
            const EXCLUDED = { type: 'table_card_response', card_id: 'card-1', approved: true, sources: [{ type: 'items', ids: ['g7-EXCLUDED'] }] };
            (Zotero as any).Beaver.tableFills.sendable = (value: unknown) => !JSON.stringify(value).includes('g7-');
            chatStore().set(threadRunsAtom, [makeRun('a'), makeParkedRun('parked'), makeAnswerRun('answer', { 'tc-q': ANSWER, 'tc-job': EXCLUDED })]);

            await store.set(resumeFromRunAtom, { runId: 'answer' });

            expect(sentRequest().user_prompt.deferred_results).toEqual({ 'tc-q': ANSWER });
            expect(JSON.stringify(sentRequest())).not.toContain('g7-EXCLUDED');
        });

        it('leaves a later response alone when asked to resume an earlier failed answer', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeParkedRun('parked'), makeAnswerRun('answer', { 'tc-q': ANSWER }), makeRun('later')]);

            await store.set(resumeFromRunAtom, { runId: 'answer' });

            expect(truncateMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'parked', 'answer', 'later']);
        });

        it('does nothing when the parked run is no longer open', async () => {
            const closed = { ...makeParkedRun('parked'), status: 'completed', parked: undefined } as AgentRun;
            chatStore().set(threadRunsAtom, [makeRun('a'), closed, makeAnswerRun('answer', { 'tc-q': ANSWER })]);

            await store.set(resumeFromRunAtom, { runId: 'answer' });

            expect(truncateMock).not.toHaveBeenCalled();
            expect(connectMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'parked', 'answer']);
        });

        it('refuses, removing nothing, when no answer may be sent again', async () => {
            (Zotero as any).Beaver.tableFills.sendable = () => false;
            chatStore().set(threadRunsAtom, [makeRun('a'), makeParkedRun('parked'), makeAnswerRun('answer', { 'tc-q': ANSWER })]);

            await store.set(resumeFromRunAtom, { runId: 'answer' });

            expect(truncateMock).not.toHaveBeenCalled();
            expect(connectMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'parked', 'answer']);
            expect(popupTitles()).toContain('Cannot try again');
            expect(store.get(isWSChatPendingAtom)).toBe(false);
            expect(store.get(retryPendingRunIdAtom)).toBeNull();
        });
    });

    it('undoes a merge in reverse order with the other applied actions', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
        const edit = { ...makeAppliedMetadataEdit('edit-1', 'b'), created_at: '2026-10-02T10:00:01Z' };
        store.set(threadAgentActionsAtom, [makeAppliedMerge('merge-1', 'b', '2026-10-02T10:00:00Z'), edit]);
        promptConfirmMock.mockReturnValue(0); // Undo && Retry
        truncateMock.mockImplementation(async (_thread, ids) => okReport(ids));
        const order: string[] = [];
        undoEditMetadataMock.mockImplementation(async () => { order.push('edit'); });
        undoMergeItemsMock.mockImplementation(async () => { order.push('merge'); });

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        expect(order).toEqual(['edit', 'merge']);
    });

    it('on success the order is POST, undo, local removal, then send', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b'), makeRun('c')]);
        store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('act-1', 'b')]);
        promptConfirmMock.mockReturnValue(0); // Undo && Retry

        const order: string[] = [];
        truncateMock.mockImplementation(async () => {
            order.push('truncate');
            // The confirm dialog precedes the POST (consent before commit).
            expect(promptConfirmMock).toHaveBeenCalled();
            return okReport(['b', 'c']);
        });
        undoEditMetadataMock.mockImplementation(async () => {
            order.push('undo');
            // The undo executes after the POST but before the local removal.
            expect(threadRunIds()).toEqual(['a', 'b', 'c']);
        });
        connectMock.mockImplementation(async () => {
            order.push('send');
        });

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        expect(order).toEqual(['truncate', 'undo', 'send']);
        expect(threadRunIds()).toEqual(['a']);
        expect(store.get(threadAgentActionsAtom)).toHaveLength(0);

        // The replacement is an ordinary run request: no retry anchors, no
        // thread-state assertion.
        const request = sentRequest();
        expect(request.user_prompt.content).toBe('prompt for b');
        expect(request.retry_run_id).toBeUndefined();
        expect(request.retry_keep_run_ids).toBeUndefined();
        expect(request.thread_run_ids).toBeUndefined();
    });

    it('edit-and-retry shares the flow and sends the edited prompt', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b'), makeRun('c')]);
        truncateMock.mockResolvedValue(okReport(['b', 'c']));

        await store.set(regenerateWithEditedPromptAtom, {
            runId: 'b',
            editedPrompt: { content: 'rewritten' },
        });

        expect(truncateMock).toHaveBeenCalledWith('thread-1', ['b', 'c']);
        expect(threadRunIds()).toEqual(['a']);
        const request = sentRequest();
        expect(request.user_prompt.content).toBe('rewritten');
        expect(request.retry_run_id).toBeUndefined();
        expect(request.thread_run_ids).toBeUndefined();
    });

    it('abandons a user retry when the user opens another chat mid-POST', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b'), makeRun('c')]);
        chatStore().set(citationsAtom, [{ run_id: 'c' } as any]);
        truncateMock.mockImplementation(async () => {
            beginNavigation();
            return okReport(['b', 'c']);
        });

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        expect(truncateMock).toHaveBeenCalledWith('thread-1', ['b', 'c']);
        expect(connectMock).not.toHaveBeenCalled();
        // The other chat's state is left exactly as the switch left it.
        expect(threadRunIds()).toEqual(['a', 'b', 'c']);
        expect(store.get(citationsAtom)).toHaveLength(1);
        expect(store.get(isWSChatPendingAtom)).toBe(false);
        expect(store.get(retryPendingRunIdAtom)).toBeNull();
        expect(popupTitles()).toContain('Retry not sent');
    });

    it('abandons a retry of a live run when the chat changes during the cancel', async () => {
        // Retrying a still-streaming run cancels it first, and that cancel is
        // the earliest await in the flow. A navigation captured after it would
        // already carry the switch, leaving every later check blind.
        chatStore().set(threadRunsAtom, [makeRun('a')]);
        chatStore().set(activeRunAtom, makeRun('live', { status: 'in_progress' }));
        chatStore().set(citationsAtom, [{ run_id: 'a' } as any]);
        truncateMock.mockResolvedValue(okReport(['live']));
        cancelMock.mockImplementation(async () => {
            beginNavigation();
        });

        await store.set(regenerateFromRunAtom, { runId: 'live' });

        expect(cancelMock).toHaveBeenCalled();
        // Abandoned at the cancel, before anything reads live state: no
        // removal aimed at whichever chat is now open, and no undo dialog
        // built from its actions.
        expect(truncateMock).not.toHaveBeenCalled();
        expect(promptConfirmMock).not.toHaveBeenCalled();
        expect(connectMock).not.toHaveBeenCalled();
        // The other chat's state is left exactly as the switch left it.
        expect(threadRunIds()).toEqual(['a', "live"]);
        expect(store.get(citationsAtom)).toHaveLength(1);
        expect(store.get(activeRunAtom)).toBeNull();
        expect(store.get(isWSChatPendingAtom)).toBe(false);
        expect(store.get(retryPendingRunIdAtom)).toBeNull();
        expect(popupTitles()).toContain('Retry not sent');
    });

    it('leaves a run started in the destination chat holding the composer', async () => {
        // Abandoning at the cancel happens before the retry lock is taken, so
        // the pending flag there is not the retry's to release. Clearing it
        // would re-enable the composer over the new chat's run and let a second
        // send land on top of it.
        chatStore().set(threadRunsAtom, [makeRun('a')]);
        chatStore().set(activeRunAtom, makeRun('live', { status: 'in_progress' }));
        cancelMock.mockImplementation(async () => {
            beginNavigation();
            // The user starts a run in the chat they moved to.
            chatStore().set(isWSChatPendingAtom, true);
        });

        await store.set(regenerateFromRunAtom, { runId: 'live' });

        expect(connectMock).not.toHaveBeenCalled();
        expect(store.get(isWSChatPendingAtom)).toBe(true);
        expect(store.get(retryPendingRunIdAtom)).toBeNull();
    });

    it('abandons a user retry when the chat changes during the undo, not just the POST', async () => {
        // The undo awaits one Zotero operation per applied action, so it is the
        // longest window in the flow — a guard that only covers the POST leaves
        // it open.
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b'), makeRun('c')]);
        chatStore().set(citationsAtom, [{ run_id: 'c' } as any]);
        store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('act-1', 'b')]);
        promptConfirmMock.mockReturnValue(0); // Undo && Retry
        truncateMock.mockResolvedValue(okReport(['b', 'c']));
        undoEditMetadataMock.mockImplementation(async () => {
            beginNavigation();
        });

        await store.set(regenerateFromRunAtom, { runId: 'b' });

        expect(truncateMock).toHaveBeenCalledWith('thread-1', ['b', 'c']);
        expect(undoEditMetadataMock).toHaveBeenCalled();
        expect(connectMock).not.toHaveBeenCalled();
        expect(threadRunIds()).toEqual(['a', 'b', 'c']);
        expect(store.get(citationsAtom)).toHaveLength(1);
        expect(store.get(threadAgentActionsAtom)).toHaveLength(1);
        expect(store.get(isWSChatPendingAtom)).toBe(false);
        expect(store.get(retryPendingRunIdAtom)).toBeNull();
        expect(popupTitles()).toContain('Retry not sent');
    });

    it('marks a user retry as user-initiated, and an edited prompt as neither', async () => {
        // The trigger says a person asked for this retry. An edited prompt is
        // a new question, not a retry, so it carries no trigger at all.
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
        truncateMock.mockResolvedValue(okReport(['b']));

        await store.set(regenerateFromRunAtom, { runId: 'b' });
        expect(sentRequest().retry_trigger).toBe('user');

        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
        chatStore().set(isWSChatPendingAtom, false);
        await store.set(regenerateWithEditedPromptAtom, {
            runId: 'b',
            editedPrompt: { content: 'rewritten' },
        });
        expect(sentRequest().retry_trigger).toBeUndefined();
    });

    it('folds a terminal active run into the dialog and the local removal', async () => {
        // A run that errored without an ending event sits in the active
        // slot; its applied actions must reach the confirm dialog and its ID
        // the truncated run set.
        chatStore().set(threadRunsAtom, [makeRun('a')]);
        chatStore().set(activeRunAtom, makeRun('failed', { status: 'error' }));
        store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('act-1', 'failed')]);
        promptConfirmMock.mockReturnValue(2); // Retry without undoing
        truncateMock.mockResolvedValue(okReport(['failed']));

        await store.set(regenerateFromRunAtom, { runId: 'failed' });

        // The dialog listed the failed run's applied action.
        expect(promptConfirmMock).toHaveBeenCalled();
        expect(promptConfirmMock.mock.calls[0][0].text).toContain('1 metadata edit');
        // Truncation named the failed run.
        expect(truncateMock).toHaveBeenCalledWith('thread-1', ['failed']);
        expect(undoEditMetadataMock).not.toHaveBeenCalled();
        expect(threadRunIds()).toEqual(['a']);
        expect(sentRequest().user_prompt.content).toBe('prompt for failed');
    });

    it('retrying the first run names the whole thread', async () => {
        chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);
        truncateMock.mockResolvedValue(okReport(['a', 'b']));

        await store.set(regenerateFromRunAtom, { runId: 'a' });

        expect(truncateMock).toHaveBeenCalledWith('thread-1', ['a', 'b']);
        expect(threadRunIds()).toEqual([]);
        expect(sentRequest().user_prompt.content).toBe('prompt for a');
    });

    describe('auto-retry', () => {
        it('truncates the failed run without a dialog and restarts from the root prompt', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error' }));
            // Applied actions stay in place on auto-retry: no dialog, no undo.
            store.set(threadAgentActionsAtom, [makeAppliedMetadataEdit('act-1', 'failed')]);
            truncateMock.mockResolvedValue(okReport(['failed']));

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(promptConfirmMock).not.toHaveBeenCalled();
            expect(undoEditMetadataMock).not.toHaveBeenCalled();
            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['failed']);
            expect(threadRunIds()).toEqual(['a']);
            expect(sentRequest().user_prompt.content).toBe('prompt for failed');
        });

        it('removes the whole resume chain, not just the failed resume run', async () => {
            chatStore().set(threadRunsAtom, [
                makeRun('a'),
                makeRun('root', { status: 'error' }),
            ]);
            chatStore().set(activeRunAtom, makeRun('failed', {
                status: 'error',
                user_prompt: { content: '', is_resume: true, resumes_run_id: 'root' },
            }));
            truncateMock.mockResolvedValue(okReport(['root', 'failed']));

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['root', 'failed']);
            expect(threadRunIds()).toEqual(['a']);
            // The restart preserves the original question from the chain root.
            expect(sentRequest().user_prompt.content).toBe('prompt for root');
        });

        it('a failed truncation takes the auto-retry error path with nothing to unwind', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error' }));
            truncateMock.mockRejectedValue(new Error('network down'));

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(connectMock).not.toHaveBeenCalled();
            expect(store.get(wsErrorAtom)?.type).toBe('auto_retry_error');
            expect(store.get(isWSChatPendingAtom)).toBe(false);
            expect(store.get(retryPendingRunIdAtom)).toBeNull();
            // Nothing was removed — the failed run is archived into thread
            // history (view coherence), not deleted.
            expect(threadRunIds()).toEqual(['a', 'failed']);
        });

        it('marks itself automatic so the chain metadata preserves retry_trigger', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error' }));
            truncateMock.mockResolvedValue(okReport(['failed']));

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(sentRequest().retry_trigger).toBe('auto');
        });

        it('restarts a first run that died before the thread was named', async () => {
            // The run died before naming a thread, so nothing is persisted
            // to truncate — but the question still deserves its restart.
            chatStore().set(currentThreadIdAtom, null);
            chatStore().set(threadRunsAtom, []);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error', thread_id: null as any }));

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(truncateMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual([]);
            const request = sentRequest();
            expect(request.thread_id).toBeNull();
            expect(request.user_prompt.content).toBe('prompt for failed');
            expect(request.retry_trigger).toBe('auto');
        });

        it('abandons the restart when the user opens another chat mid-truncate', async () => {
            // The replacement would land in whatever chat is open now, which
            // is not the one it belongs to.
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error' }));
            truncateMock.mockImplementation(async () => {
                beginNavigation();
                return okReport(['failed']);
            });

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['failed']);
            expect(connectMock).not.toHaveBeenCalled();
            expect(store.get(activeRunAtom)).toBeNull();
            expect(store.get(isWSChatPendingAtom)).toBe(false);
            expect(store.get(retryPendingRunIdAtom)).toBeNull();
            expect(store.get(wsErrorAtom)).toBeNull();
            expect(popupTitles()).toContain('Retry not sent');
        });

        it('abandons the restart when the chat changes during the annotation cleanup', async () => {
            // The cleanup is the last await before the writes.
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error' }));
            chatStore().set(citationsAtom, [{ run_id: 'failed' } as any]);
            truncateMock.mockResolvedValue(okReport(['failed']));
            cleanupAnnotationsMock.mockImplementation(async () => {
                beginNavigation();
            });

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(truncateMock).toHaveBeenCalledWith('thread-1', ['failed']);
            expect(cleanupAnnotationsMock).toHaveBeenCalled();
            expect(connectMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'failed']);
            expect(store.get(citationsAtom)).toHaveLength(1);
            expect(store.get(isWSChatPendingAtom)).toBe(false);
            expect(store.get(retryPendingRunIdAtom)).toBeNull();
            expect(popupTitles()).toContain('Retry not sent');
        });

        it('abandons a new-thread restart when the chat changes, its only await', async () => {
            chatStore().set(currentThreadIdAtom, null);
            chatStore().set(threadRunsAtom, []);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error', thread_id: null as any }));
            cleanupAnnotationsMock.mockImplementation(async () => {
                beginNavigation();
            });

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(truncateMock).not.toHaveBeenCalled();
            expect(connectMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['failed']);
            expect(store.get(isWSChatPendingAtom)).toBe(false);
            expect(store.get(retryPendingRunIdAtom)).toBeNull();
        });
    });

    describe('the retry lock', () => {
        it('blocks a second retry while another commit is in flight', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b'), makeRun('c')]);
            let resolveTruncate!: (report: unknown) => void;
            truncateMock.mockImplementation(
                () => new Promise((resolve) => { resolveTruncate = resolve; }),
            );

            // Not awaited: the first retry runs synchronously up to its POST.
            const first = store.set(regenerateFromRunAtom, { runId: 'c' });
            expect(store.get(retryPendingRunIdAtom)).toBe('c');

            // Retry controls of other runs are still clickable — the lock is
            // what keeps this from issuing a second, racing truncation.
            await store.set(regenerateFromRunAtom, { runId: 'b' });
            expect(truncateMock).toHaveBeenCalledTimes(1);

            resolveTruncate(okReport(['c']));
            await first;

            expect(threadRunIds()).toEqual(['a', 'b']);
            expect(connectMock).toHaveBeenCalledTimes(1);
            expect(sentRequest().user_prompt.content).toBe('prompt for c');
        });

        it('blocks a send mid-commit even after a stale pending clear', async () => {
            // The failed run's dying socket clears isWSChatPendingAtom after
            // onError dispatched the auto-retry; the retry lock must still
            // block a user send until the commit finishes.
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', { status: 'error' }));
            truncateMock.mockImplementation(async () => {
                chatStore().set(isWSChatPendingAtom, false); // the stale clear
                await store.set(sendWSMessageAtom, 'sneaky follow-up');
                expect(connectMock).not.toHaveBeenCalled();
                return okReport(['failed']);
            });

            await store.set(autoRetryErroredRunAtom, 'failed');

            expect(connectMock).toHaveBeenCalledTimes(1);
            expect(sentRequest().user_prompt.content).toBe('prompt for failed');
        });

        it('blocks a resume while a retry commit is in flight', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', {
                status: 'error',
                error: { type: 'llm_error', message: 'boom', is_resumable: true },
            }));
            chatStore().set(retryPendingRunIdAtom, 'other');

            await store.set(resumeFromRunAtom, 'failed');

            expect(connectMock).not.toHaveBeenCalled();
        });
    });

    describe('paths that never truncate', () => {
        it('sends only the explicit reader-action source, without destination reader or note attachments', async () => {
            const source = {
                id: 42, libraryID: 1, key: 'SOURCE',
                isNote: () => false, isRegularItem: () => false,
                isAttachment: () => true, isAnnotation: () => false,
            } as any;
            const previousItems = Zotero.Items;
            Zotero.Items = { loadDataTypes: vi.fn().mockResolvedValue(undefined) } as any;
            const destinationReader = { ...source, id: 99, key: 'DESTINATION' };
            const destinationNote = { ...source, id: 100, key: 'OTHERNOTE', isNote: () => true, loadDataType: vi.fn() };
            (Zotero.Beaver as any).libraryScopeInitialized = true;
            (Zotero.Beaver as any).searchableLibraryIds = [1];
            store.set(accountRevisionAtom, (n) => n + 1);
            store.set(localZoteroLibrariesAtom, [{ library_id: 1 }] as any);
            store.set(currentReaderAttachmentAtom, destinationReader);
            store.set(currentNoteItemAtom, destinationNote);
            store.set(currentMessageItemsAtom, [source]);
            store.set(readerActionContextAtom, { item: source, selection: null });
            try {
                store.set(isProfileLoadedAtom, true);
                await store.set(sendWSMessageAtom, 'Explain this annotation');
                expect(store.get(wsErrorAtom)).toBeNull();
                expect(sentRequest().user_prompt.attachments).toEqual([
                    expect.objectContaining({ type: 'source', zotero_key: 'SOURCE', include: 'fulltext' }),
                ]);
                expect(destinationNote.loadDataType).not.toHaveBeenCalled();
            } finally {
                delete (Zotero.Beaver as any).libraryScopeInitialized;
                delete (Zotero.Beaver as any).searchableLibraryIds;
                store.set(accountRevisionAtom, (n) => n + 1);
                store.set(currentReaderAttachmentAtom, null);
                Zotero.Items = previousItems;
                store.set(currentNoteItemAtom, null);
                store.set(currentMessageItemsAtom, []);
                store.set(readerActionContextAtom, null);
                store.set(localZoteroLibrariesAtom, []);
            }
        });

        it('an ordinary send makes no POST and asserts nothing', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('b')]);

            await store.set(sendWSMessageAtom, 'hello');

            expect(truncateMock).not.toHaveBeenCalled();
            const request = sentRequest();
            expect(request.thread_run_ids).toBeUndefined();
            expect(request.retry_run_id).toBeUndefined();
            expect(request.retry_keep_run_ids).toBeUndefined();
        });

        it('resumes a run the backend cut off, which is not an error run', async () => {
            // How a shutdown-interrupted run comes back from the backend:
            // status `canceled`, with the cause in `error.reason_code`.
            chatStore().set(threadRunsAtom, [makeRun('a'), makeRun('interrupted', {
                status: 'canceled',
                error: {
                    type: 'canceled',
                    message: 'The client closed the connection',
                    reason_code: 'client_closed',
                },
            })]);

            await store.set(resumeFromRunAtom, 'interrupted');

            expect(truncateMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'interrupted']);
            const request = sentRequest();
            expect(request.user_prompt.is_resume).toBe(true);
            expect(request.user_prompt.resumes_run_id).toBe('interrupted');
            expect(request.user_prompt.resume_trigger).toBe('user');
        });

        it.each([
            ['the user stopped it', 'client_cancel'],
            ['nothing says why it ended', undefined],
        ])('refuses to resume a canceled run when %s', async (_label, reasonCode) => {
            chatStore().set(threadRunsAtom, [makeRun('canceled', {
                status: 'canceled',
                error: reasonCode
                    ? { type: 'canceled', message: 'Stopped', reason_code: reasonCode }
                    : undefined,
            })]);

            await store.set(resumeFromRunAtom, 'canceled');

            expect(connectMock).not.toHaveBeenCalled();
        });

        it('still refuses an error run the backend did not call resumable', async () => {
            chatStore().set(threadRunsAtom, [makeRun('failed', {
                status: 'error',
                error: { type: 'llm_error', message: 'boom' },
            })]);

            await store.set(resumeFromRunAtom, 'failed');

            expect(connectMock).not.toHaveBeenCalled();
        });

        it('a resume keeps the failed run and makes no POST', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', {
                status: 'error',
                error: { type: 'llm_error', message: 'boom', is_resumable: true },
            }));

            await store.set(resumeFromRunAtom, 'failed');

            expect(truncateMock).not.toHaveBeenCalled();
            expect(threadRunIds()).toEqual(['a', 'failed']);
            const request = sentRequest();
            expect(request.user_prompt.is_resume).toBe(true);
            expect(request.user_prompt.resumes_run_id).toBe('failed');
            expect(request.user_prompt.resume_trigger).toBe('user');
            expect(request.retry_run_id).toBeUndefined();
        });

        it('marks an automatic resume as such so the backend can reorder its chain', async () => {
            chatStore().set(threadRunsAtom, [makeRun('a')]);
            chatStore().set(activeRunAtom, makeRun('failed', {
                status: 'error',
                error: { type: 'llm_streaming_error', message: 'stream aborted' },
            }));

            await store.set(autoResumeErroredRunAtom, 'failed');

            const request = sentRequest();
            expect(request.user_prompt.is_resume).toBe(true);
            expect(request.user_prompt.resume_trigger).toBe('auto');
        });
    });
});

// Bind this suite's single-window fixture as the originating renderer.
vi.mock('../../../react/runtime/windowRuntime', async () => {
    const { singleWindowRuntimeMock } = await import('../../helpers/singleWindowRuntime');
    return {
        ...singleWindowRuntimeMock(),
        tryGetWindowRuntime: () => runtimeState.value,
        initializeWindowRuntime: (value: any) => {
            runtimeState.value = value;
        },
    };
});

it('does not let an older new-thread cleanup overwrite a later navigation', async () => {
    let finish!: () => void;
    cleanupAnnotationsMock.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    chatStore().set(activeRunAtom, null);
    chatStore().set(isWSChatPendingAtom, false);
    const pending = store.set(newThreadAtom, { skipAutoPopulate: true });
    await vi.waitFor(() => expect(finish).toBeDefined());
    store.set(threadNavigationSeqAtom, seq => seq + 1);
    chatStore().set(currentThreadIdAtom, 'later-thread');
    store.set(currentMessageContentAtom, 'later draft');
    finish();
    expect(await pending).toBeUndefined();
    expect(store.get(currentThreadIdAtom)).toBe('later-thread');
    expect(store.get(currentMessageContentAtom)).toBe('later draft');
});
