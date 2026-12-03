import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    close: vi.fn(),
    httpRelease: vi.fn(),
    mcpRelease: vi.fn(),
    http: vi.fn(),
    mcp: vi.fn(),
}));

vi.mock('@beaver/agent-core/transport/providerConnection', () => ({
    ProviderConnection: class {
        close = mocks.close;
    },
}));
vi.mock('../../../src/services/zoteroDataProvider', () => ({
    createZoteroDataProvider: vi.fn(),
}));
vi.mock('../../../src/services/localEndpoints/operation', () => ({
    captureInstanceOperation: vi.fn(),
}));
vi.mock('../../../src/services/localEndpoints/http', () => ({
    registerEndpoints: mocks.http,
}));
vi.mock('../../../src/services/localEndpoints/mcp', () => ({
    registerMcpServer: mocks.mcp,
}));

const prefs: Record<string, boolean> = {};
vi.mock('../../../src/utils/prefs', () => ({
    getPref: (key: string) => prefs[key],
}));

import { InstanceLocalEndpoints } from '../../../src/services/instanceLocalEndpoints';

function fixture(overrides: any = {}) {
    let snapshot = {
        generation: 1,
        session: null,
        data: {},
        scopeReady: true,
        ...overrides,
    } as any;
    let accountListener!: () => void;
    let prefListener!: () => void;
    const releaseAccount = vi.fn();
    const releasePrefs = vi.fn();
    const account = {
        getSnapshot: () => snapshot,
        getGeneration: () => snapshot.generation,
        subscribe: vi.fn((fn) => {
            accountListener = fn;
            fn();
            return releaseAccount;
        }),
    };
    const preferences = {
        subscribe: vi.fn((fn) => {
            prefListener = fn;
            return releasePrefs;
        }),
    };
    const service = new InstanceLocalEndpoints();
    service.start(account as any, preferences as any);
    return {
        service,
        account,
        preferences,
        change: (next: any) => {
            snapshot = { ...snapshot, ...next };
            accountListener();
        },
        pref: () => prefListener(),
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.http.mockReturnValue(mocks.httpRelease);
    mocks.mcp.mockReturnValue(mocks.mcpRelease);
    Object.assign(prefs, {
        dataProviderEnabled: true,
        mcpServerEnabled: true,
        mcpCreateNoteToolEnabled: false,
    });
    (Zotero as any).Beaver = { localMode: true, searchableLibraryIds: [1, 2] };
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BUILD_ENV', '');
});

describe('instance local ingress', () => {
    it('subscribes once and preserves registrations on same-scope updates without any windows', () => {
        const f = fixture();
        f.service.start(f.account as any, f.preferences as any);
        f.change({});
        f.pref();
        expect(mocks.http).toHaveBeenCalledTimes(1);
        expect(mocks.mcp).toHaveBeenCalledExactlyOnceWith(false);
        expect(mocks.close).toHaveBeenCalledTimes(1); // initial generation transition -1 -> 1

        f.service.dispose();
        f.service.dispose();
        expect(mocks.httpRelease).toHaveBeenCalledTimes(1);
        expect(mocks.mcpRelease).toHaveBeenCalledTimes(1);
        expect(mocks.close).toHaveBeenCalledTimes(2);
    });

    it('closes provider on generation change or scope narrowing', () => {
        const f = fixture();
        mocks.close.mockClear();

        f.change({ generation: 2 });
        expect(mocks.close).toHaveBeenCalledTimes(1);

        mocks.close.mockClear();
        Zotero.Beaver.searchableLibraryIds = [1];
        f.change({});
        expect(mocks.close).toHaveBeenCalledTimes(1);

        f.service.dispose();
    });

    it('preserves production/dev HTTP gate and MCP preference toggles', () => {
        vi.stubEnv('NODE_ENV', 'production');
        prefs.mcpServerEnabled = false;
        const f = fixture();
        expect(mocks.http).not.toHaveBeenCalled();
        expect(mocks.mcp).not.toHaveBeenCalled();

        vi.stubEnv('NODE_ENV', 'development');
        f.pref();
        expect(mocks.http).toHaveBeenCalledTimes(1);

        prefs.mcpServerEnabled = true;
        prefs.mcpCreateNoteToolEnabled = true;
        f.pref();
        expect(mocks.mcp).toHaveBeenCalledWith(true);

        prefs.mcpCreateNoteToolEnabled = false;
        f.pref();
        expect(mocks.mcpRelease).toHaveBeenCalledTimes(1);
        expect(mocks.mcp).toHaveBeenLastCalledWith(false);
        f.service.dispose();
    });

    it('enables HTTP endpoints in local mode in development without a session, and disables when local mode turns off', () => {
        Zotero.Beaver.localMode = true;
        const f = fixture({ session: null });
        expect(mocks.http).toHaveBeenCalledTimes(1);
        expect(mocks.httpRelease).not.toHaveBeenCalled();

        Zotero.Beaver.localMode = false;
        f.change({});
        expect(mocks.httpRelease).toHaveBeenCalledTimes(1);
        f.service.dispose();
    });

    it('does not enable HTTP endpoints in production even in local mode', () => {
        vi.stubEnv('NODE_ENV', 'production');
        Zotero.Beaver.localMode = true;
        const f = fixture({ session: null });
        expect(mocks.http).not.toHaveBeenCalled();
        f.service.dispose();
    });
});
