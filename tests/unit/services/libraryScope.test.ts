import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prefs = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock('../../../src/utils/prefs', () => ({
    getPref: () => prefs.value,
    setPref: (_key: string, value: string) => {
        prefs.value = value;
    },
}));

import {
    createLocalInstanceOwner,
    isLibraryInScope,
    isLibraryScopeKnown,
    parseLocalExcludedLibraries,
    readLocalExcludedLibrariesPref,
    startLocalLibraryScope,
    writeLocalExcludedLibrariesPref,
} from '../../../src/services/libraryScope';

function setMirror(mirror: Record<string, unknown> | undefined) {
    (globalThis as any).Zotero.Beaver = mirror;
}

afterEach(() => {
    setMirror(undefined);
});

describe('libraryScope', () => {
    it('reports the scope as unknown until the mirror is published', () => {
        setMirror(undefined);
        expect(isLibraryScopeKnown()).toBe(false);
        expect(isLibraryInScope(1)).toBe(false);

        setMirror({});
        expect(isLibraryScopeKnown()).toBe(false);
        expect(isLibraryInScope(1)).toBe(false);
    });

    it('denies every library when the flag is set without ids', () => {
        setMirror({ libraryScopeInitialized: true });

        expect(isLibraryScopeKnown()).toBe(false);
        expect(isLibraryInScope(1)).toBe(false);
    });

    it('denies every library when ids are present but not yet authoritative', () => {
        setMirror({ libraryScopeInitialized: false, searchableLibraryIds: [1] });

        expect(isLibraryScopeKnown()).toBe(false);
        expect(isLibraryInScope(1)).toBe(false);
    });

    it('allows only the mirrored libraries once the scope is known', () => {
        setMirror({ libraryScopeInitialized: true, searchableLibraryIds: [1, 5] });

        expect(isLibraryScopeKnown()).toBe(true);
        expect(isLibraryInScope(1)).toBe(true);
        expect(isLibraryInScope(5)).toBe(true);
        expect(isLibraryInScope(2)).toBe(false);
    });

    it('treats an empty searchable set as a known scope that allows nothing', () => {
        setMirror({ libraryScopeInitialized: true, searchableLibraryIds: [] });

        expect(isLibraryScopeKnown()).toBe(true);
        expect(isLibraryInScope(1)).toBe(false);
    });
});

describe('local excluded libraries preference', () => {
    beforeEach(() => {
        prefs.value = undefined;
    });

    it('parses an empty string as an empty list', () => {
        expect(parseLocalExcludedLibraries('')).toEqual([]);
    });

    it('parses valid user and group entries', () => {
        expect(parseLocalExcludedLibraries('[{"type":"user"},{"type":"group","group_id":5}]')).toEqual([
            { type: 'user' },
            { type: 'group', group_id: 5 },
        ]);
    });

    it('drops extra properties from a stored entry', () => {
        expect(parseLocalExcludedLibraries('[{"type":"group","group_id":5,"name":"Lab"}]')).toEqual([
            { type: 'group', group_id: 5 },
        ]);
    });

    it.each([
        ['unparseable JSON', 'not json'],
        ['a non-array', '{"type":"user"}'],
        ['an entry missing a group id', '[{"type":"group"}]'],
        ['an entry with an unknown type', '[{"type":"library"}]'],
    ])('treats %s as invalid', (_label, raw) => {
        expect(parseLocalExcludedLibraries(raw)).toBeNull();
    });

    it('reads an empty list when the preference was never set', () => {
        expect(readLocalExcludedLibrariesPref()).toEqual([]);
    });

    it('round-trips a written list through the preference', () => {
        writeLocalExcludedLibrariesPref([{ type: 'user' }, { type: 'group', group_id: 7 }]);

        expect(prefs.value).toBe(JSON.stringify([{ type: 'user' }, { type: 'group', group_id: 7 }]));
        expect(readLocalExcludedLibrariesPref()).toEqual([{ type: 'user' }, { type: 'group', group_id: 7 }]);
    });

    it('surfaces an invalid stored preference as null rather than an empty list', () => {
        prefs.value = 'not json';
        expect(readLocalExcludedLibrariesPref()).toBeNull();
    });
});

describe('startLocalLibraryScope', () => {
    let registeredHandler: (() => void) | null = null;
    const observerSymbol = Symbol('local-exclusions-observer');
    const origGetAll = Zotero.Libraries.getAll;
    const origRegister = Zotero.Prefs.registerObserver;
    const origUnregister = Zotero.Prefs.unregisterObserver;
    const origLogError = (Zotero as any).logError;

    beforeEach(() => {
        prefs.value = undefined;
        registeredHandler = null;
        setMirror({
            searchableLibraryIds: [],
            libraryScopeInitialized: false,
            libraryRevocations: 0,
        });
        Zotero.Libraries.getAll = vi.fn(() => [
            { libraryID: 1, libraryType: 'user', isGroup: false, id: 100, libraryTypeID: 100, name: 'My Library', editable: true, filesEditable: true },
            { libraryID: 2, libraryType: 'group', isGroup: true, id: 7, libraryTypeID: 7, name: 'Lab', editable: true, filesEditable: true },
            { libraryID: 3, libraryType: 'feed', isGroup: false, id: 9, libraryTypeID: 9, name: 'Feed', editable: false, filesEditable: false },
        ]) as any;
        Zotero.Prefs.registerObserver = vi.fn((_name: string, handler: () => void) => {
            registeredHandler = handler;
            return observerSymbol;
        }) as any;
        Zotero.Prefs.unregisterObserver = vi.fn() as any;
        (Zotero as any).logError = vi.fn();
    });

    afterEach(() => {
        Zotero.Libraries.getAll = origGetAll;
        Zotero.Prefs.registerObserver = origRegister;
        Zotero.Prefs.unregisterObserver = origUnregister;
        (Zotero as any).logError = origLogError;
    });

    it('initializes searchableLibraryIds from Zotero.Libraries.getAll() minus localExcludedLibraries', () => {
        prefs.value = JSON.stringify([{ type: 'group', group_id: 7 }]);
        const stop = startLocalLibraryScope();

        expect(Zotero.Beaver.searchableLibraryIds).toEqual([1]);
        expect(Zotero.Beaver.libraryScopeInitialized).toBe(true);
        expect(Zotero.Beaver.libraryRevocations).toBe(0);
        expect(Zotero.Prefs.registerObserver).toHaveBeenCalledWith(
            'extensions.zotero.beaver.localExcludedLibraries',
            expect.any(Function),
            true,
        );

        stop();
    });

    it('supports excluding the user library while retaining group libraries', () => {
        prefs.value = JSON.stringify([{ type: 'user' }]);
        const stop = startLocalLibraryScope();

        expect(Zotero.Beaver.searchableLibraryIds).toEqual([2]);
        expect(Zotero.Beaver.libraryScopeInitialized).toBe(true);

        stop();
    });

    it('fails closed with empty searchableLibraryIds when pref is invalid JSON', () => {
        prefs.value = '{not valid json';
        const stop = startLocalLibraryScope();

        expect(Zotero.Beaver.searchableLibraryIds).toEqual([]);
        expect(Zotero.Beaver.libraryScopeInitialized).toBe(true);
        expect((Zotero as any).logError).toHaveBeenCalledTimes(1);

        stop();
    });

    it('increments libraryRevocations only when a library leaves the searchable set upon pref update', () => {
        const stop = startLocalLibraryScope();
        expect(Zotero.Beaver.searchableLibraryIds).toEqual([1, 2]);
        expect(Zotero.Beaver.libraryRevocations).toBe(0);

        // No-op update: set stays [1, 2] -> revocations stays 0
        registeredHandler!();
        expect(Zotero.Beaver.libraryRevocations).toBe(0);

        // Exclude user library: 1 leaves -> revocations becomes 1
        prefs.value = JSON.stringify([{ type: 'user' }]);
        registeredHandler!();
        expect(Zotero.Beaver.searchableLibraryIds).toEqual([2]);
        expect(Zotero.Beaver.libraryRevocations).toBe(1);

        // Re-include user library: 1 enters, nothing leaves -> revocations stays 1
        prefs.value = '[]';
        registeredHandler!();
        expect(Zotero.Beaver.searchableLibraryIds).toEqual([1, 2]);
        expect(Zotero.Beaver.libraryRevocations).toBe(1);

        // Invalid JSON pref: 1 and 2 leave -> fails closed and increments revocations to 2
        prefs.value = 'bad json';
        registeredHandler!();
        expect(Zotero.Beaver.searchableLibraryIds).toEqual([]);
        expect(Zotero.Beaver.libraryRevocations).toBe(2);

        stop();
        expect(Zotero.Prefs.unregisterObserver).toHaveBeenCalledWith(observerSymbol);
        expect(Zotero.Beaver.libraryScopeInitialized).toBe(false);
        expect(Zotero.Beaver.searchableLibraryIds).toEqual([]);
    });

    it('createLocalInstanceOwner provides fixed generation 0, initialized snapshot, and notifies on scope updates', async () => {
        const owner = createLocalInstanceOwner();
        const listener = vi.fn();
        owner.subscribe(listener);

        expect(owner.getGeneration()).toBe(0);
        expect(owner.getSnapshot()).toMatchObject({
            generation: 0,
            initialized: true,
            session: null,
            data: null,
            scopeReady: false,
            status: { kind: 'ok' },
        });

        owner.start();
        expect(owner.getSnapshot()).toMatchObject({
            generation: 0,
            initialized: true,
            scopeReady: true,
        });
        expect(Zotero.Beaver.searchableLibraryIds).toEqual([1, 2]);
        expect(listener).toHaveBeenLastCalledWith(
            expect.objectContaining({ generation: 0, initialized: true, scopeReady: true }),
        );

        const callsBeforeUpdate = listener.mock.calls.length;
        prefs.value = JSON.stringify([{ type: 'group', group_id: 7 }]);
        registeredHandler!();

        expect(listener.mock.calls.length).toBeGreaterThan(callsBeforeUpdate);
        expect(Zotero.Beaver.searchableLibraryIds).toEqual([1]);
        expect(Zotero.Beaver.libraryRevocations).toBe(1);
        expect(owner.getGeneration()).toBe(0);

        await owner.dispose();
        expect(Zotero.Prefs.unregisterObserver).toHaveBeenCalledWith(observerSymbol);
    });
});
