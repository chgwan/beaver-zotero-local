import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'jotai';
import { ApiError } from '@beaver/agent-core/types/apiErrors';
import { ThreadPresence } from '../../../src/services/threads/threadPresence';
import { installStoreRunSession } from '../../helpers/runSession';

const getLocalThreadRunsMock = vi.hoisted(() => vi.fn());
const getThreadMock = vi.hoisted(() => vi.fn());
const markThreadDeletedMock = vi.hoisted(() => vi.fn());
const dbGetThreadMock = vi.hoisted(() => vi.fn());
const getPrefMock = vi.hoisted(() => vi.fn());
const currentZoteroInstanceRefMock = vi.hoisted(() => vi.fn());
const processToolReturnResultsMock = vi.hoisted(() => vi.fn(async () => {}));
const upgradeToolReturnMock = vi.hoisted(() => vi.fn(async (part: unknown) => part));
const loadItemDataForAgentActionsMock = vi.hoisted(() => vi.fn(async () => []));
const resolveItemReferenceMock = vi.hoisted(() => vi.fn(async () => ({ status: 'not_found' as const })));
const loadFullItemDataWithAllTypesMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../../../src/utils/zoteroUtils', () => ({
    loadFullItemDataWithAllTypes: (...args: unknown[]) => loadFullItemDataWithAllTypesMock(...args),
    currentZoteroInstanceRef: (...args: unknown[]) => currentZoteroInstanceRefMock(...args),
}));

vi.mock('../../../src/utils/prefs', () => ({
    getPref: (...args: unknown[]) => getPrefMock(...args),
}));

vi.mock('@beaver/agent-ui/host', () => ({
    getHost: () => ({ dialogs: { confirm: vi.fn(() => true) } }),
}));

vi.mock('../../../react/runtime/localAgentService', () => ({
    activeAgentService: () => ({ cancel: vi.fn() }),
}));

vi.mock('../../../react/agents/toolResultProcessing', () => ({
    processToolReturnResults: (...args: unknown[]) => processToolReturnResultsMock(...args),
}));

vi.mock('../../../react/compat/legacyToolResults', () => ({
    upgradeToolReturn: (...args: unknown[]) => upgradeToolReturnMock(...args),
}));

vi.mock('../../../react/utils/agentActionUtils', () => ({
    loadItemDataForAgentActions: (...args: unknown[]) => loadItemDataForAgentActionsMock(...args),
}));

vi.mock('../../../react/utils/annotationUtils', () => ({
    BeaverTemporaryAnnotations: { cleanupAll: vi.fn(async () => {}) },
}));

vi.mock('../../../react/utils/pageLabels', () => ({
    preloadPageLabelsForCitations: vi.fn(async () => new Map()),
}));

vi.mock('../../../react/types/attachments/converters', () => ({
    enrichMessageAttachmentStub: vi.fn((att: unknown) => att),
}));

vi.mock('../../../src/utils/libraryIdentity', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../src/utils/libraryIdentity')>();
    return {
        ...actual,
        resolveItemReference: (...args: unknown[]) => resolveItemReferenceMock(...args),
    };
});

vi.mock('../../../react/atoms/messageComposition', async () => {
    const { atom } = await import('jotai');
    return {
        readerActionContextAtom: atom(null),
        currentMessageItemsAtom: atom<unknown[]>([]),
        clearComposerAtom: atom(null, () => {}),
        currentMessageCollectionsAtom: atom<unknown[]>([]),
        currentMessageViewsAtom: atom<unknown[]>([]),
        currentMessageExternalFilesAtom: atom<unknown[]>([]),
        updateMessageItemsFromZoteroSelectionAtom: atom(null, () => {}),
        updateMessageCollectionsFromZoteroSelectionAtom: atom(null, () => {}),
        updateReaderAttachmentAtom: atom(null, () => {}),
    };
});

vi.mock('../../../react/atoms/ui', async () => {
    const { atom } = await import('jotai');
    return {
        isLibraryTabAtom: atom(true),
        isWebSearchEnabledAtom: atom(false),
        removePopupMessagesByTypeAtom: atom(null, () => {}),
        userScrolledAtom: atom(false),
        windowUserScrolledAtom: atom(false),
        isAtBottomAtom: atom(true),
        windowIsAtBottomAtom: atom(true),
    };
});

vi.mock('../../../react/atoms/citationTip', async () => {
    const { atom } = await import('jotai');
    return { maybeShowCitationTipAtom: atom(null, () => {}) };
});

vi.mock('../../../react/atoms/messageUIState', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../react/atoms/messageUIState')>();
    const { atom } = await import('jotai');
    return { ...actual, resetMessageUIStateAtom: atom(null, () => {}) };
});

vi.mock('../../../react/atoms/externalReferences', async () => {
    const { atom } = await import('jotai');
    return {
        checkExternalReferencesAtom: atom(null, () => {}),
        markExternalReferenceImportedAtom: atom(null, () => {}),
    };
});

vi.mock('@beaver/agent-core/citations/externalReferences', async () => {
    const { atom } = await import('jotai');
    return {
        clearExternalReferenceCacheAtom: atom(null, () => {}),
        addExternalReferencesToMappingAtom: atom(null, () => {}),
        externalReferenceMappingAtom: atom({}),
    };
});

vi.mock('../../../react/atoms/agentRunAtoms', async (importOriginal) => {
    const { atom } = await import('jotai');
    return {
        ...(await importOriginal<object>()),
        abandonActiveRunLocallyAtom: atom(null, () => {}),
    };
});

vi.mock('../../../src/services/agentRuns/parkedRuns', async (importOriginal) => {
    const { atom } = await import('jotai');
    return {
        ...(await importOriginal<object>()),
        clearParkedAnswersAtom: atom(null, () => {}),
        syncParkedCardsAtom: atom(null, () => {}),
    };
});

vi.mock('../../../react/agents/agentActions', async () => {
    const { atom } = await import('jotai');
    return {
        threadAgentActionsAtom: atom<unknown[]>([]),
        isCreateItemAgentAction: vi.fn(() => false),
        isImportItemAgentAction: vi.fn(() => false),
        validateAppliedAgentAction: vi.fn(async () => 'valid' as const),
        undoAgentActionAtom: atom(null, () => {}),
        clearAllPendingApprovalsAtom: (await import('../../../src/services/agentRuns/pendingApprovals')).clearAllPendingApprovalsAtom,
        resetAgentActionSelectorCaches: vi.fn(),
        withUnrecordedResults: (_get: unknown, _set: unknown, actions: unknown[]) => actions,
        resumeUnrecordedResultsAtom: atom(null, () => {}),
    };
});

import {
    loadThreadAtom,
    currentThreadIdAtom,
    currentThreadNameAtom,
    isLoadingThreadAtom,
} from '../../../react/atoms/threads';
import { accountRevisionAtom } from '../../../react/atoms/profile';
import {
    threadRunsAtom,
    toolResultsMapAtom,
} from '@beaver/agent-core/run-state/atoms';
import { citationsAtom } from '@beaver/agent-core/citations/atoms';

const CURRENT = { zoteroUserId: '111', zoteroLocalId: 'CURKEY' };

describe('loadThreadAtom local SQLite history & exclusion filtering', () => {
    let store: ReturnType<typeof createStore>;
    let presence: ThreadPresence;

    beforeEach(() => {
        vi.clearAllMocks();
        store = createStore();
        installStoreRunSession(store);
        presence = new ThreadPresence();

        currentZoteroInstanceRefMock.mockReturnValue(CURRENT);
        getPrefMock.mockReturnValue(false); // Explicitly false to prove statefulChat no longer gates identity fetch or falls back to db.getThread
        getLocalThreadRunsMock.mockResolvedValue({
            runs: [],
            agent_actions: null,
            tail_run_id: null,
            activity: { state: 'idle', run_id: null },
        });
        getThreadMock.mockResolvedValue({
            id: 'thread-1',
            name: 'Saved Local Thread',
            zotero_user_id: CURRENT.zoteroUserId,
            zotero_local_id: CURRENT.zoteroLocalId,
        });

        (Zotero as any).Libraries = {
            ...(Zotero as any).Libraries,
            userLibraryID: 1,
            getAll: vi.fn(() => [
                { libraryID: 1, name: 'My Library' },
                { libraryID: 2, name: 'Private Group' },
            ]),
        };
        (Zotero as any).Groups = {
            getLibraryIDFromGroupID: vi.fn((groupId: number) => (groupId === 42 ? 2 : null)),
            getGroupIDFromLibraryID: vi.fn((libraryId: number) => (libraryId === 2 ? 42 : null)),
        };
        (Zotero as any).Beaver = {
            ...(Zotero as any).Beaver,
            localMode: true,
            libraryScopeInitialized: true,
            searchableLibraryIds: [1, 2],
            presence,
            threads: {
                getThread: getThreadMock,
                getLocalThreadRuns: getLocalThreadRunsMock,
                markThreadDeleted: markThreadDeletedMock,
                invalidateViews: vi.fn(),
            },
            db: {
                getThread: dbGetThreadMock,
            },
        };
        store.set(accountRevisionAtom, 1);
    });

    it('loads thread metadata via getThread and runs via getLocalThreadRuns without calling db.getThread', async () => {
        const validRun = {
            id: 'run-1',
            user_id: 'local',
            thread_id: 'thread-1',
            agent_name: 'beaver',
            status: 'completed',
            user_prompt: {
                content: 'Summarize paper A',
                attachments: [
                    { type: 'item', library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001' },
                ],
            },
            model_messages: [
                {
                    kind: 'response',
                    run_id: 'run-1',
                    parts: [
                        { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'call-1', args: { attachment_id: 'u-ATTA0001' } },
                        { part_kind: 'text', content: 'Summary of paper A.' },
                    ],
                },
                {
                    kind: 'request',
                    run_id: 'run-1',
                    instructions: '',
                    parts: [
                        {
                            part_kind: 'tool-return',
                            tool_name: 'read_attachment',
                            tool_call_id: 'call-1',
                            outcome: 'success',
                            content: {
                                type: 'read_attachment',
                                attachment_id: 'u-ATTA0001',
                                attachment: { library_id: 1, library_ref: 'u', zotero_key: 'ATTA0001' },
                                pages: [{ page_number: 1, text: 'Paper A text' }],
                            },
                        },
                    ],
                },
            ],
            metadata: {
                citations: [
                    {
                        citation_id: 'cit-1',
                        resolved_ref: { kind: 'zotero', library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001' },
                        display_name: 'Smith 2024',
                    },
                ],
            },
            model_name: 'gpt-4o',
            created_at: '2026-01-01T00:00:00Z',
            consent_to_share: false,
        };
        getLocalThreadRunsMock.mockResolvedValue({
            runs: [validRun],
            agent_actions: null,
            tail_run_id: 'run-1',
            activity: { state: 'idle', run_id: null },
        });

        const loaded = await store.set(loadThreadAtom, {
            user_id: 'local',
            threadId: 'thread-1',
        });

        expect(loaded).toBe(true);
        expect(getThreadMock).toHaveBeenCalledWith('thread-1');
        expect(getLocalThreadRunsMock).toHaveBeenCalledWith('thread-1');
        expect(dbGetThreadMock).not.toHaveBeenCalled();
        expect(store.get(currentThreadIdAtom)).toBe('thread-1');
        expect(store.get(currentThreadNameAtom)).toBe('Saved Local Thread');
        expect(store.get(threadRunsAtom)).toHaveLength(1);
        expect(store.get(toolResultsMapAtom).get('call-1')).toBeDefined();
        expect(store.get(citationsAtom)).toHaveLength(1);
        expect(processToolReturnResultsMock).toHaveBeenCalledTimes(1);
        expect(upgradeToolReturnMock).toHaveBeenCalledTimes(1);
    });

    it('scrubs excluded Library B attachments, citations, and tool returns before hydration and store writes', async () => {
        // Now user excluded Library B (library_id: 2 / library_ref: 'g42')
        (Zotero as any).Beaver.searchableLibraryIds = [1];
        store.set(accountRevisionAtom, 2);

        getLocalThreadRunsMock.mockResolvedValue({
            runs: [
                {
                    id: 'run-1',
                    user_id: 'local',
                    thread_id: 'thread-1',
                    agent_name: 'beaver',
                    status: 'completed',
                    user_prompt: {
                        content: 'Compare papers',
                        attachments: [
                            { type: 'item', library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001' },
                            { type: 'item', library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01' },
                            { type: 'external_file', ext_key: 'EXT00001', filename: 'local.pdf', content_kind: 'pdf', mime_type: 'application/pdf', file_size: 100 },
                        ],
                        filters: {
                            libraries: null,
                            collections: null,
                            tags: [
                                { id: 1, tag: 'allowed-tag', libraryId: 1, type: 0, color: '#00aa00' },
                                { id: 2, tag: 'secret-tag', libraryId: 2, type: 0, color: '#ff0000' },
                            ],
                        },
                    },
                    model_messages: [
                        {
                            kind: 'response',
                            run_id: 'run-1',
                            parts: [
                                { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'call-lib-a', args: { attachment_id: 'u-ATTA0001' } },
                                { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'call-lib-b', args: { attachment_id: 'g42-SECRET02' } },
                                { part_kind: 'tool-call', tool_name: 'list_items', tool_call_id: 'call-empty-lib-b', args: { library: 'g42', collection: 'Secret' } },
                                { part_kind: 'tool-call', tool_name: 'list_items', tool_call_id: 'call-by-name-lib-b', args: { library: 'Private Group', collection: 'Hidden' } },
                                { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'call-failed-lib-b', args: { attachment_id: '2-SECRET99' } },
                                { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'call-orphan-lib-b', args: { attachment_id: '2-ORPHAN99' } },
                                { part_kind: 'tool-call', tool_name: 'scholarly_search', tool_call_id: 'call-schol', args: { query: 'climate' } },
                                { part_kind: 'tool-call', tool_name: 'item_search_by_metadata', tool_call_id: 'call-mixed', args: { title_query: 'study', libraries_filter: ['u', 'g42'] } },
                            ],
                        },
                        {
                            kind: 'request',
                            run_id: 'run-1',
                            instructions: '',
                            parts: [
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'list_items',
                                    tool_call_id: 'call-by-name-lib-b',
                                    outcome: 'success',
                                    content: {
                                        type: 'list_items',
                                        items: [],
                                        total_count: 0,
                                        library_name: 'Private Group',
                                        collection_name: 'Hidden',
                                    },
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'read_attachment',
                                    tool_call_id: 'call-lib-a',
                                    outcome: 'success',
                                    content: {
                                        type: 'read_attachment',
                                        attachment_id: 'u-ATTA0001',
                                        attachment: { library_id: 1, library_ref: 'u', zotero_key: 'ATTA0001' },
                                        pages: [{ page_number: 1, text: 'Allowed text' }],
                                    },
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'list_items',
                                    tool_call_id: 'call-by-name-lib-b',
                                    outcome: 'success',
                                    content: {
                                        type: 'list_items',
                                        items: [],
                                        total_count: 0,
                                        library_name: 'Private Group',
                                        collection_name: 'Hidden',
                                    },
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'read_attachment',
                                    tool_call_id: 'call-lib-b',
                                    outcome: 'success',
                                    content: {
                                        type: 'read_attachment',
                                        attachment_id: 'g42-SECRET02',
                                        attachment: { library_id: 2, library_ref: 'g42', zotero_key: 'SECRET02' },
                                        pages: [{ page_number: 1, text: 'Excluded secret text' }],
                                    },
                                    metadata: {
                                        summary: {
                                            tool_name: 'read_attachment',
                                            result_count: 1,
                                            pages: [{ library_id: 2, library_ref: 'g42', zotero_key: 'SECRET02', page_number: 1 }],
                                        },
                                    },
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'list_items',
                                    tool_call_id: 'call-empty-lib-b',
                                    outcome: 'success',
                                    content: {
                                        type: 'list_items',
                                        items: [],
                                        total_count: 0,
                                        library_name: 'Private Group',
                                        collection_name: 'Secret',
                                    },
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'list_items',
                                    tool_call_id: 'call-by-name-lib-b',
                                    outcome: 'success',
                                    content: {
                                        type: 'list_items',
                                        items: [],
                                        total_count: 0,
                                        library_name: 'Private Group',
                                        collection_name: 'Hidden',
                                    },
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'read_attachment',
                                    tool_call_id: 'call-failed-lib-b',
                                    outcome: 'failed',
                                    content: 'Failed to read 2-SECRET99: Confidential Group Title',
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'scholarly_search',
                                    tool_call_id: 'call-schol',
                                    outcome: 'success',
                                    content: {
                                        references: [
                                            { external_id: 'oa:W1', title: 'Secret Match Paper', already_in_library: true },
                                        ],
                                    },
                                    metadata: {
                                        supplemental_data: [
                                            {
                                                external_id: 'oa:W1',
                                                source: 'openalex',
                                                library_items: [
                                                    { library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01' },
                                                ],
                                            },
                                        ],
                                    },
                                },
                                {
                                    part_kind: 'tool-return',
                                    tool_name: 'item_search_by_metadata',
                                    tool_call_id: 'call-mixed',
                                    outcome: 'success',
                                    content: {
                                        type: 'item_search_by_metadata',
                                        items: [
                                            { item: { library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001', title: 'Allowed' }, attachments: [] },
                                            { item: { library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01', title: 'Excluded' }, attachments: [] },
                                        ],
                                    },
                                    metadata: {
                                        summary: {
                                            tool_name: 'item_search_by_metadata',
                                            result_count: 2,
                                            items: [
                                                { library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001' },
                                                { library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01' },
                                            ],
                                        },
                                        view: {
                                            view_type: 'item_list',
                                            tool_name: 'item_search_by_metadata',
                                            items: [
                                                { kind: 'item', library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001', display_name: 'Allowed 2024' },
                                                { kind: 'item', library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01', display_name: 'Secret 2024' },
                                            ],
                                        },
                                    },
                                },
                            ],
                        },
                    ],
                    metadata: {
                        citations: [
                            { citation_id: 'cit-a', resolved_ref: { kind: 'zotero', library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001' } },
                            { citation_id: 'cit-b', resolved_ref: { kind: 'zotero', library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01' } },
                            { citation_id: 'cit-ext', resolved_ref: { kind: 'external', source: 'openalex', external_id: 'W12345' } },
                        ],
                    },
                    model_name: 'gpt-4o',
                    created_at: '2026-01-01T00:00:00Z',
                    consent_to_share: false,
                },
            ],
            agent_actions: null,
            tail_run_id: 'run-1',
            activity: { state: 'idle', run_id: null },
        });

        const loaded = await store.set(loadThreadAtom, {
            user_id: 'local',
            threadId: 'thread-1',
            threadIdentity: CURRENT,
            threadName: 'Saved Local Thread',
        });

        expect(loaded).toBe(true);

        // User prompt attachments: Library A and external_file preserved, Library B stripped.
        const savedRuns = store.get(threadRunsAtom);
        expect(savedRuns).toHaveLength(1);
        expect(savedRuns[0].user_prompt.attachments).toEqual([
            { type: 'item', library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001' },
            expect.objectContaining({ type: 'external_file', ext_key: 'EXT00001' }),
        ]);
        expect(savedRuns[0].user_prompt.filters?.tags).toEqual([
            { id: 1, tag: 'allowed-tag', libraryId: 1, type: 0, color: '#00aa00' },
        ]);

        // Preload item lookup never resolved Library B attachment.
        expect(resolveItemReferenceMock).not.toHaveBeenCalledWith(expect.objectContaining({ zotero_key: 'SECRET01' }));

        // Wholly-excluded tool calls and returns (including empty list_items and failed excluded targets) are dropped before rendering or hydration.
        const hydratedCallIds = processToolReturnResultsMock.mock.calls.map(([part]) => (part as any).tool_call_id);
        expect(hydratedCallIds).toEqual(['call-lib-a', 'call-schol', 'call-mixed']);
        expect(upgradeToolReturnMock.mock.calls.map(([part]) => (part as any).tool_call_id)).toEqual(['call-lib-a', 'call-schol', 'call-mixed']);

        const responseParts = savedRuns[0].model_messages
            .filter((m: any) => m.kind === 'response')
            .flatMap((m: any) => m.parts.filter((p: any) => p.part_kind === 'tool-call'));
        expect(responseParts.map((p: any) => p.tool_call_id)).toEqual(['call-lib-a', 'call-schol', 'call-mixed']);
        expect((responseParts[2] as any).args.libraries_filter).toEqual(['u']);

        const toolMap = store.get(toolResultsMapAtom);
        expect(toolMap.get('call-lib-a')).toBeDefined();
        expect(toolMap.get('call-lib-b')).toBeUndefined();
        expect(toolMap.get('call-empty-lib-b')).toBeUndefined();
        expect(toolMap.get('call-by-name-lib-b')).toBeUndefined();
        expect(toolMap.get('call-failed-lib-b')).toBeUndefined();
        expect(toolMap.get('call-orphan-lib-b')).toBeUndefined();

        const scholReturn = toolMap.get('call-schol') as any;
        expect(scholReturn.content.references[0].already_in_library).toBe(false);
        expect(scholReturn.metadata.supplemental_data[0].library_items).toEqual([]);

        // Mixed tool return has only Library A in content, summary, and view.
        const mixedReturn = toolMap.get('call-mixed') as any;
        expect(mixedReturn.content.items).toHaveLength(1);
        expect(mixedReturn.content.items[0].item.zotero_key).toBe('ITEMA001');
        expect(mixedReturn.metadata.summary.items).toEqual([{ library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001' }]);
        expect(mixedReturn.metadata.summary.result_count).toBe(1);
        expect(mixedReturn.metadata.view.items).toHaveLength(1);
        expect(mixedReturn.metadata.view.items[0].zotero_key).toBe('ITEMA001');

        // Citations: Library A + external kept, Library B dropped.
        expect(store.get(citationsAtom).map((c: any) => c.citation_id)).toEqual(['cit-a', 'cit-ext']);
        expect(savedRuns[0].metadata?.citations.map((c: any) => c.citation_id)).toEqual(['cit-a', 'cit-ext']);
    });

    it('drops agent_actions whose proposed_data or result_data references an excluded parent_item_id', async () => {
        (Zotero as any).Beaver.searchableLibraryIds = [1];
        store.set(accountRevisionAtom, 2);

        getLocalThreadRunsMock.mockResolvedValue({
            runs: [
                {
                    id: 'run-1',
                    user_id: 'local',
                    thread_id: 'thread-1',
                    agent_name: 'beaver',
                    status: 'completed',
                    user_prompt: { content: 'Create notes' },
                    model_messages: [
                        {
                            kind: 'response',
                            run_id: 'run-1',
                            parts: [{ part_kind: 'text', content: 'Done.' }],
                        },
                    ],
                    model_name: 'gpt-4o',
                    created_at: '2026-01-01T00:00:00Z',
                    consent_to_share: false,
                },
            ],
            agent_actions: [
                {
                    action_id: 'act-allowed-parent',
                    run_id: 'run-1',
                    action_type: 'create_note',
                    status: 'pending',
                    proposed_data: { parent_item_id: 'u-ITEMA001', title: 'Allowed note' },
                },
                {
                    action_id: 'act-excluded-proposed-parent',
                    run_id: 'run-1',
                    action_type: 'create_note',
                    status: 'pending',
                    proposed_data: { parent_item_id: 'g42-SECRET01', title: 'Secret note' },
                },
                {
                    action_id: 'act-excluded-result-parent',
                    run_id: 'run-1',
                    action_type: 'create_note',
                    status: 'applied',
                    proposed_data: { title: 'Note' },
                    result_data: { parent_item_id: '2-SECRET02' },
                },
            ],
            tail_run_id: 'run-1',
            activity: { state: 'idle', run_id: null },
        });

        const loaded = await store.set(loadThreadAtom, {
            user_id: 'local',
            threadId: 'thread-1',
            threadIdentity: CURRENT,
            threadName: 'Saved Local Thread',
        });

        expect(loaded).toBe(true);
        const loadedIds = loadItemDataForAgentActionsMock.mock.calls
            .flatMap(([actions]) => (actions as Array<{ action_id: string }>).map((a) => a.action_id));
        expect(loadedIds).toEqual(['act-allowed-parent']);
    });

    it('handles empty threads and missing threads cleanly without throwing', async () => {
        getLocalThreadRunsMock.mockResolvedValueOnce({
            runs: [],
            agent_actions: null,
            tail_run_id: null,
            activity: { state: 'idle', run_id: null },
        });

        const emptyLoaded = await store.set(loadThreadAtom, {
            user_id: 'local',
            threadId: 'thread-empty',
            threadIdentity: CURRENT,
            threadName: 'Empty',
        });

        expect(emptyLoaded).toBe(true);
        expect(store.get(threadRunsAtom)).toEqual([]);
        expect(store.get(citationsAtom)).toEqual([]);
        expect(store.get(isLoadingThreadAtom)).toBe(false);

        getThreadMock.mockRejectedValueOnce(new ApiError(404, 'Not Found', 'Thread not found'));
        const missingLoaded = await store.set(loadThreadAtom, {
            user_id: 'local',
            threadId: 'thread-missing',
        });

        expect(missingLoaded).toBe(false);
        expect(markThreadDeletedMock).toHaveBeenCalledWith('thread-missing');
        expect(getLocalThreadRunsMock).toHaveBeenCalledTimes(1);
        expect(store.get(isLoadingThreadAtom)).toBe(false);
    });
});
