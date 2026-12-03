import { createStore } from 'jotai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZoteroLibrary } from '@beaver/agent-core/types/zotero';

const { popupMessages } = vi.hoisted(() => ({
    popupMessages: [] as any[],
}));
const localPrefs = vi.hoisted(() => ({
    value: undefined as string | undefined,
    throwOnWrite: false,
}));

vi.mock('../../../src/utils/prefs', () => ({
    getPref: () => localPrefs.value,
    setPref: (_key: string, value: string) => {
        if (localPrefs.throwOnWrite) throw new Error('pref write failed');
        localPrefs.value = value;
    },
}));

vi.mock('../../../src/utils/zoteroUtils', () => ({
    getZoteroUserIdentifier: vi.fn(() => ({ userID: undefined, localUserKey: 'test-local' })),
}));

vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

vi.mock('../../../react/utils/popupMessageUtils', async () => {
    const { atom } = await import('jotai');
    return {
        addPopupMessageAtom: atom(null, (_get, _set, message: any) => {
            popupMessages.push(message);
        }),
    };
});

import {
    accountRevisionAtom,
    allLibrariesExcludedAtom,
    isLibraryAccessReadyAtom,
    libraryScopeInitializedAtom,
    localZoteroLibrariesAtom,
    localZoteroLibrariesInitializedAtom,
    searchableLibraryIdsAtom,
} from '../../../react/atoms/profile';
import { toggleExcludedLibraryAtom, nextExcludedLibraries } from '../../../react/atoms/excludedLibraries';

function library(overrides: Partial<ZoteroLibrary>): ZoteroLibrary {
    return {
        library_id: 1,
        group_id: null,
        name: 'My Library',
        is_group: false,
        type: 'user',
        type_id: 1,
        read_only: false,
        ...overrides,
    };
}

function publishScope(store: ReturnType<typeof createStore>, initialized: boolean, ids: number[] = []) {
    (Zotero as any).Beaver = {
        localMode: true,
        libraryScopeInitialized: initialized,
        searchableLibraryIds: ids,
    };
    store.set(accountRevisionAtom, (v) => v + 1);
}

beforeEach(() => {
    localPrefs.value = undefined;
    localPrefs.throwOnWrite = false;
    popupMessages.length = 0;
    (Zotero as any).Beaver = undefined;
});

afterEach(() => {
    (Zotero as any).Beaver = undefined;
});

describe('searchableLibraryIdsAtom', () => {
    it('initializes library scope only after both plugin realm scope and local libraries load', () => {
        const store = createStore();
        expect(store.get(libraryScopeInitializedAtom)).toBe(false);

        store.set(localZoteroLibrariesInitializedAtom, true);
        expect(store.get(libraryScopeInitializedAtom)).toBe(false);

        publishScope(store, true, [1]);
        expect(store.get(libraryScopeInitializedAtom)).toBe(true);

        publishScope(store, false, [1]);
        expect(store.get(libraryScopeInitializedAtom)).toBe(false);
    });

    it('keeps access decisions pending until plugin scope and local libraries are loaded', () => {
        const store = createStore();
        expect(store.get(searchableLibraryIdsAtom)).toEqual([]);
        expect(store.get(isLibraryAccessReadyAtom)).toBe(false);

        store.set(localZoteroLibrariesAtom, [library({ library_id: 1 })]);
        expect(store.get(searchableLibraryIdsAtom)).toEqual([]);
        expect(store.get(isLibraryAccessReadyAtom)).toBe(false);

        publishScope(store, true, [1]);
        expect(store.get(isLibraryAccessReadyAtom)).toBe(true);
        expect(store.get(searchableLibraryIdsAtom)).toEqual([1]);
    });

    it('reports all libraries excluded only after local libraries and empty scope are loaded', () => {
        const store = createStore();
        publishScope(store, true, []);
        expect(store.get(allLibrariesExcludedAtom)).toBe(false);

        store.set(localZoteroLibrariesAtom, [library({ library_id: 1 })]);
        expect(store.get(allLibrariesExcludedAtom)).toBe(true);
    });

    it('keeps array identity stable when repeated account publishes carry the same scope', () => {
        const store = createStore();
        store.set(localZoteroLibrariesAtom, [
            library({ library_id: 1 }),
            library({ library_id: 2, is_group: true, group_id: 77, type: 'group' }),
        ]);
        publishScope(store, true, [1]);
        const first = store.get(searchableLibraryIdsAtom);
        expect(first).toEqual([1]);

        let notifications = 0;
        const unsubscribe = store.sub(searchableLibraryIdsAtom, () => { notifications++; });
        for (let i = 0; i < 5; i++) publishScope(store, true, [1]);

        expect(store.get(searchableLibraryIdsAtom)).toBe(first);
        expect(notifications).toBe(0);
        unsubscribe();
    });

    it('still reports a scope change when the published searchable IDs change', () => {
        const store = createStore();
        store.set(localZoteroLibrariesAtom, [
            library({ library_id: 1 }),
            library({ library_id: 2, is_group: true, group_id: 77, type: 'group' }),
        ]);
        publishScope(store, true, [1, 2]);
        expect(store.get(searchableLibraryIdsAtom)).toEqual([1, 2]);

        publishScope(store, true, [1]);
        expect(store.get(searchableLibraryIdsAtom)).toEqual([1]);
    });
});

describe('nextExcludedLibraries', () => {
    it('adds a library not already excluded', () => {
        expect(nextExcludedLibraries([], library({ library_id: 1 }))).toEqual([{ type: 'user' }]);
    });

    it('removes a library already excluded, preserving entries absent from this device', () => {
        const absent = { type: 'group' as const, group_id: 999 };
        expect(nextExcludedLibraries([{ type: 'user' }, absent], library({ library_id: 1 }))).toEqual([absent]);
    });
});

describe('toggleExcludedLibraryAtom in local mode', () => {
    beforeEach(() => {
        Zotero.Beaver = { ...(Zotero.Beaver as any), localMode: true } as any;
    });

    it('writes the toggled library to the local exclusion preference', async () => {
        const store = createStore();
        await store.set(toggleExcludedLibraryAtom, library({ library_id: 42, group_id: 123, is_group: true, type: 'group' }));

        expect(localPrefs.value).toBe(JSON.stringify([{ type: 'group', group_id: 123 }]));
    });

    it('toggles a library back off, preserving other entries', async () => {
        localPrefs.value = JSON.stringify([{ type: 'user' }, { type: 'group', group_id: 999 }]);
        const store = createStore();
        await store.set(toggleExcludedLibraryAtom, library({ library_id: 1 }));

        expect(localPrefs.value).toBe(JSON.stringify([{ type: 'group', group_id: 999 }]));
    });

    it('surfaces an error popup when saving the local preference fails', async () => {
        localPrefs.throwOnWrite = true;
        const store = createStore();
        await store.set(toggleExcludedLibraryAtom, library({ library_id: 1 }));

        expect(popupMessages).toEqual([expect.objectContaining({ type: 'error' })]);
    });
});
