/**
 * A keyless local server (Ollama, llama.cpp) is a usable custom model in
 * Beaver Local when its endpoint is on this machine; remote endpoints still
 * require an API key.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const prefs = vi.hoisted(() => ({ value: undefined as string | undefined }));
const storeSet = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/prefs', () => ({
    getPref: () => prefs.value,
    setPref: () => {},
}));
vi.mock('../../react/store', () => ({ store: { set: storeSet } }));
vi.mock('../../react/utils/popupMessageUtils', () => ({ addPopupMessageAtom: 'addPopupMessageAtom' }));

import { getCustomChatModelsFromPreferences } from '../../react/types/settings';
import { isCustomChatModel } from '@beaver/agent-core/types/customChatModel';

const keyless = { name: 'Ollama', snapshot: 'llama3', api_key: '', api_base: 'http://localhost:11434/v1', format: 'openai' };
const keylessRemote = { ...keyless, name: 'Remote', api_base: 'http://192.168.1.5:11434/v1' };

afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    prefs.value = undefined;
});

describe('custom models without an API key', () => {
    it('keeps a keyless loopback model in local-only mode and drops non-loopback ones', () => {
        prefs.value = JSON.stringify([keyless, keylessRemote]);
        expect(getCustomChatModelsFromPreferences().map((m) => m.name)).toEqual(['Ollama']);
    });

    it('requires a key by default in the standalone validator unless loopback is allowed', () => {
        expect(isCustomChatModel(keyless)).toBe(false);
        expect(isCustomChatModel(keyless, { allowBlankApiKey: () => true })).toBe(true);
    });

    it('does not emit a broken /docs/custom-models link when WEBAPP_BASE_URL is empty', () => {
        vi.stubEnv('WEBAPP_BASE_URL', '');
        prefs.value = '{broken json';
        expect(getCustomChatModelsFromPreferences()).toEqual([]);
        expect(storeSet).toHaveBeenCalledWith(
            'addPopupMessageAtom',
            expect.objectContaining({
                type: 'warning',
                learnMoreUrl: '',
            }),
        );
    });
});
