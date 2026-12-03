import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'jotai';

const addWarningMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/utils/prefs', () => ({
    getPref: vi.fn(),
    setPref: vi.fn(),
}));
vi.mock('../../../src/utils/textDirectionPref', () => ({
    directsAllText: vi.fn(() => false),
}));
vi.mock('../../../react/atoms/warnings', async () => {
    const { atom } = await import('jotai');
    return {
        addWarningAtom: atom(null, (_get, _set, payload: unknown) => addWarningMock(payload)),
    };
});
vi.mock('../../../src/utils/libraryIdentity', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../src/utils/libraryIdentity')>();
    return {
        ...actual,
        resolveLibraryRef: vi.fn(() => 1),
    };
});
vi.mock('../../../src/utils/agentItemSupport', () => ({
    agentItemFilterAsync: vi.fn(async () => true),
}));
vi.mock('../../../src/utils/webAPI', () => ({
    isAttachmentOnServer: vi.fn(() => false),
}));
vi.mock('../../../react/utils/sourceUtils', () => ({
    wasItemAddedBeforeLastSync: vi.fn(async () => false),
}));

import { zoteroConfig } from '../../../react/host/zotero/config';
import { createWindowRunViewer } from '../../../react/runtime/windowRunHost';

describe('local docsUrl and missing-data warning links', () => {
    const previousBeaver = (Zotero as any).Beaver;
    const previousItems = (Zotero as any).Items;

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.clearAllMocks();
        (Zotero as any).Beaver = previousBeaver;
        (Zotero as any).Items = previousItems;
    });

    it('returns an empty docsUrl when WEBAPP_BASE_URL is empty, and builds one when configured', () => {
        vi.stubEnv('WEBAPP_BASE_URL', '');
        expect(zoteroConfig.docsUrl?.('mcp-server')).toBe('');

        vi.stubEnv('WEBAPP_BASE_URL', 'https://beaver.example.test');
        expect(zoteroConfig.docsUrl?.('mcp-server')).toBe('https://beaver.example.test/docs/mcp-server');
    });

    it('omits broken /docs/trouble-file-sync links in missing-data warnings when WEBAPP_BASE_URL is empty', async () => {
        vi.stubEnv('WEBAPP_BASE_URL', '');

        const store = createStore();
        (Zotero as any).Beaver = {
            ...(previousBeaver ?? {}),
            libraryScopeInitialized: true,
            searchableLibraryIds: [1],
        };
        (Zotero as any).Items = {
            ...(previousItems ?? {}),
            getByLibraryAndKeyAsync: vi.fn(async () => ({
                parentID: null,
                isAttachment: () => false,
            })),
            loadDataTypes: vi.fn(async () => {}),
        };

        const viewer = createWindowRunViewer(store);
        viewer.reportMissingZoteroData(
            (fn) => fn(),
            {
                type: 'missing_zotero_data',
                run_id: 'run-1',
                items: [{ library_id: 1, zotero_key: 'ITEM0001' }],
            } as any,
        );

        await vi.waitFor(() => expect(addWarningMock).toHaveBeenCalledOnce());
        const warning = addWarningMock.mock.calls[0][0] as { message: string };
        expect(warning.message).not.toContain('/docs/trouble-file-sync');
        expect(warning.message).not.toContain('<a ');

        addWarningMock.mockClear();
        (Zotero as any).Items.getByLibraryAndKeyAsync = vi.fn(async () => {
            throw new Error('boom');
        });
        viewer.reportMissingZoteroData(
            (fn) => fn(),
            {
                type: 'missing_zotero_data',
                run_id: 'run-2',
                items: [{ library_id: 1, zotero_key: 'ITEM0002' }],
            } as any,
        );

        await vi.waitFor(() => expect(addWarningMock).toHaveBeenCalledOnce());
        const unknownWarning = addWarningMock.mock.calls[0][0] as { message: string };
        expect(unknownWarning.message).not.toContain('/docs/trouble-file-sync');
        expect(unknownWarning.message).not.toContain('<a ');
    });
});
