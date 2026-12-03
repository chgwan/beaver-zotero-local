/**
 * `enableWebSearchForLaunch` backs the "Where should we start?" launcher's
 * external-search options. Cloud mode switches to an included Beaver model
 * when the current selection cannot search. Local mode has no Beaver-hosted
 * fallback — `beaverDefaultModelAtom` there is just the first custom model in
 * the selector — so it must never switch models; it only enables search when
 * the provider actually supports it, and otherwise launches without it.
 */
import { createStore } from 'jotai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { prefs } = vi.hoisted(() => ({ prefs: new Map<string, unknown>() }));

vi.mock('../../../src/utils/prefs', () => ({
    getPref: (key: string) => (prefs.has(key) ? prefs.get(key) : true),
    setPref: () => {},
}));
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

import { enableWebSearchForLaunch } from '../../../react/atoms/whereToStart';
import { isWebSearchEnabledAtom } from '../../../react/atoms/ui';
import { selectedModelAtom } from '../../../react/atoms/models';

const customModel = (custom_model: Record<string, unknown>) =>
    ({ id: 'c', name: 'c', is_custom: true, access_mode: 'byok', allow_app_key: false, custom_model } as any);
const anthropic = customModel({ name: 'Claude', snapshot: 'claude', api_key: 'k', api_base: 'https://api.anthropic.com', format: 'anthropic' });
const unsupported = customModel({ name: 'L', snapshot: 'l', api_key: 'k', api_base: 'https://api.example.com/v1', format: 'openai' });

beforeEach(() => prefs.clear());
afterEach(() => {
    (globalThis as any).Zotero.Beaver = undefined;
});

describe('enableWebSearchForLaunch', () => {
    describe('local mode', () => {
        beforeEach(() => {
            (globalThis as any).Zotero.Beaver = { localMode: true };
        });

        it('enables web search without switching the selected model when the provider supports it', () => {
            prefs.set('localWebSearch', true);
            const store = createStore();
            store.set(selectedModelAtom, anthropic);

            enableWebSearchForLaunch(store.get, store.set);

            expect(store.get(isWebSearchEnabledAtom)).toBe(true);
            expect(store.get(selectedModelAtom)).toBe(anthropic);
        });

        it('launches without web search and never switches the model when the provider has no hosted search', () => {
            prefs.set('localWebSearch', true);
            const store = createStore();
            store.set(selectedModelAtom, unsupported);

            enableWebSearchForLaunch(store.get, store.set);

            expect(store.get(isWebSearchEnabledAtom)).toBe(false);
            expect(store.get(selectedModelAtom)).toBe(unsupported);
            expect(store.get(selectedModelAtom)?.access_mode).toBe('byok');
        });

        it('launches without web search and never switches the model when the local web search pref is off', () => {
            prefs.set('localWebSearch', false);
            const store = createStore();
            store.set(selectedModelAtom, anthropic);

            enableWebSearchForLaunch(store.get, store.set);

            expect(store.get(isWebSearchEnabledAtom)).toBe(false);
            expect(store.get(selectedModelAtom)).toBe(anthropic);
        });
    });
});
