import { describe, it, expect, beforeEach, vi } from 'vitest';
import { atom } from 'jotai';

const mocks = vi.hoisted(() => ({
    sendComposedMessage: vi.fn(async () => true),
    newThread: vi.fn(async () => {}),
    loadThread: vi.fn(async () => true),
    undoAgentAction: vi.fn(),
    sendApprovalResponse: vi.fn(),
}));

vi.mock('../../../react/atoms/actions', () => ({
    sendComposedMessageAtom: atom(null, mocks.sendComposedMessage),
}));
vi.mock('../../../react/atoms/threads', () => ({
    newThreadAtom: atom(null, mocks.newThread),
    loadThreadAtom: atom(null, mocks.loadThread),
    currentThreadIdAtom: atom<string | null>(null),
    currentThreadNameAtom: atom<string | null>(null),
}));
vi.mock('@beaver/agent-core/run-state/atoms', async (importOriginal) => ({
    ...(await importOriginal<object>()),
}));
vi.mock('../../../react/utils/streamingPartQueue', () => ({
    flushPendingPartEvents: vi.fn(),
}));
vi.mock('../../../react/atoms/agentRunAtoms', () => ({
    isWSChatPendingAtom: atom(false),
    stoppingPreviousRunAtom: atom(false),
    closeWSConnectionAtom: atom(null, vi.fn()),
    resumeFromRunAtom: atom(null, vi.fn()),
    sendApprovalResponseAtom: atom(null, mocks.sendApprovalResponse),
}));
vi.mock('../../../react/agents/agentActions', () => ({
    pendingApprovalsAtom: atom(new Map()),
    threadAgentActionsAtom: atom<any[]>([]),
    undoAgentActionAtom: atom(null, mocks.undoAgentAction),
}));
vi.mock('@beaver/agent-core/run-state/pendingQuestions', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    pendingQuestionsAtom: atom(new Map()),
}));
vi.mock('../../../react/atoms/messageComposition', () => ({
    currentMessageItemsAtom: atom<any[]>([]),
    currentMessageCollectionsAtom: atom<any[]>([]),
}));
vi.mock('../../../react/utils/zoteroReferences', () => ({
    collectionToReference: vi.fn(),
}));
vi.mock('../../../react/utils/editMetadataActions', () => ({ undoEditMetadataAction: vi.fn() }));
vi.mock('../../../react/utils/createCollectionActions', () => ({ undoCreateCollectionAction: vi.fn() }));
vi.mock('../../../react/utils/organizeItemsActions', () => ({ undoOrganizeItemsAction: vi.fn() }));
vi.mock('../../../react/utils/manageTagsActions', () => ({ undoManageTagsAction: vi.fn() }));
vi.mock('../../../react/utils/manageCollectionsActions', () => ({ undoManageCollectionsAction: vi.fn() }));
vi.mock('../../../react/utils/createNoteActions', () => ({ undoCreateNoteAction: vi.fn() }));
vi.mock('../../../react/utils/editNoteActions', () => ({
    undoEditNoteAction: vi.fn(),
    undoEditNoteBatchAction: vi.fn(),
}));
vi.mock('../../../react/utils/createAnnotationsActions', () => ({ undoCreateAnnotationsAction: vi.fn() }));
vi.mock('../../../react/utils/createItemActions', () => ({ undoCreateItemActions: vi.fn() }));
vi.mock('../../../react/utils/editAnnotationsActions', () => ({ undoEditAnnotationsAction: vi.fn() }));

async function freshHandlers() {
    vi.resetModules();
    (Zotero as any).Beaver = { ...(Zotero as any).Beaver, localMode: true };
    const { store } = await import('../../../react/store');
    const handlers = await import('../../../react/hooks/httpHandlers/testChatHandlers');
    return { store, ...handlers };
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('handleTestChatSendHttpRequest — local-only mode', { timeout: 30_000 }, () => {
    it('proceeds past auth gating in local-only mode and validates text', async () => {
        const h = await freshHandlers();
        const res = await h.handleTestChatSendHttpRequest({});
        expect(res).toEqual({ ok: false, error: 'text (non-empty string) is required' });
    });

    it('loads a requested existing thread using the local user id', async () => {
        const h = await freshHandlers();
        await h.handleTestChatSendHttpRequest({ text: 'hello', threadId: 'thread-1' });
        expect(mocks.loadThread).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({ user_id: 'local', threadId: 'thread-1' }),
        );
    });
});

describe('handleTestLoadThreadHttpRequest — run user id', { timeout: 30_000 }, () => {
    it('uses the local user id without a signed-in session', async () => {
        const h = await freshHandlers();
        await h.handleTestLoadThreadHttpRequest({ threadId: 't1' });
        expect(mocks.loadThread).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({ user_id: 'local', threadId: 't1' }),
        );
    });
});

describe('hosted-only handlers stay gated in local mode', { timeout: 30_000 }, () => {
    it('handleTestApproveActionHttpRequest: not available in local mode', async () => {
        const h = await freshHandlers();
        const res: any = await h.handleTestApproveActionHttpRequest({});
        expect(res.ok).toBe(false);
        expect(res.error).toMatch(/not available in local mode/i);
        expect(mocks.sendApprovalResponse).not.toHaveBeenCalled();
    });

    it('handleTestUndoActionHttpRequest: not available in local mode', async () => {
        const h = await freshHandlers();
        const res: any = await h.handleTestUndoActionHttpRequest({ actionId: 'a1' });
        expect(res.ok).toBe(false);
        expect(res.error).toMatch(/not available in local mode/i);
        expect(mocks.undoAgentAction).not.toHaveBeenCalled();
    });
});
