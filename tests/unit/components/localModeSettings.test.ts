/**
 * Pure helpers behind the "Local Mode" and "Search" settings groups in ApiKeysSection.
 *
 * Always-local builds cannot toggle local mode off: `isLocalMode()`,
 * `isLocalModeForced()`, `localModeEnabledAtom`, and `localModeForcedAtom`
 * always resolve to `true`, and `localModeSettings` no longer exposes toggle
 * or restart-needed helpers.
 */
import { createStore } from 'jotai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as localModeSettings from '../../../react/components/preferences/localModeSettings';
import {
    DEFAULT_LOCAL_WEB_SEARCH_MAX_USES,
    LOCAL_ROUND_CAP_DESCRIPTION,
    LOCAL_WEB_SEARCH_MAX_USES_DESCRIPTION,
    localWebSearchCapabilityLabel,
    localWebSearchDescription,
    parseLocalMaxRoundsInput,
    parseLocalWebSearchMaxUsesInput,
} from '../../../react/components/preferences/localModeSettings';
import {
    isLocalMode,
    isLocalModeForced,
    localModeEnabledAtom,
    localModeForcedAtom,
} from '../../../react/atoms/localMode';
import { DEFAULT_MAX_ROUNDS } from '@beaver/agent-local/config/localAgentConfig';

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('always-local lock', () => {
    it('does not expose local-mode toggle or restart helpers', () => {
        expect('localModeToggleState' in localModeSettings).toBe(false);
        expect('needsLocalModeRestart' in localModeSettings).toBe(false);
        expect('showLocalRoundCap' in localModeSettings).toBe(false);
    });

    it('cannot be toggled off even if Zotero.Beaver flags are false', () => {
        vi.stubGlobal('Zotero', { Beaver: { localMode: false, localModeForced: false } });
        const store = createStore();
        expect(isLocalMode()).toBe(true);
        expect(isLocalModeForced()).toBe(true);
        expect(store.get(localModeEnabledAtom)).toBe(true);
        expect(store.get(localModeForcedAtom)).toBe(true);
    });
});

describe('parseLocalMaxRoundsInput', () => {
    it('stores blank input as 0, which runs use as the default cap', () => {
        expect(parseLocalMaxRoundsInput('')).toBe(0);
        expect(parseLocalMaxRoundsInput('   ')).toBe(0);
    });

    it('parses a positive integer', () => {
        expect(parseLocalMaxRoundsInput('25')).toBe(25);
    });

    it('rejects non-numeric text without a fallback value', () => {
        expect(parseLocalMaxRoundsInput('abc')).toBeNull();
        expect(parseLocalMaxRoundsInput('-5')).toBeNull();
        expect(parseLocalMaxRoundsInput('1.5')).toBeNull();
    });
});

describe('LOCAL_ROUND_CAP_DESCRIPTION', () => {
    it('names the default a blank field falls back to', () => {
        expect(LOCAL_ROUND_CAP_DESCRIPTION).toContain(`default (${DEFAULT_MAX_ROUNDS})`);
    });
});

describe('parseLocalWebSearchMaxUsesInput', () => {
    it('stores blank input as 0, which the search config reads as the default', () => {
        expect(parseLocalWebSearchMaxUsesInput('')).toBe(0);
        expect(parseLocalWebSearchMaxUsesInput('   ')).toBe(0);
    });

    it('parses a positive integer', () => {
        expect(parseLocalWebSearchMaxUsesInput('5')).toBe(5);
        expect(parseLocalWebSearchMaxUsesInput('1')).toBe(1);
    });

    it('rejects zero, negative and non-numeric text without a fallback value', () => {
        expect(parseLocalWebSearchMaxUsesInput('0')).toBeNull();
        expect(parseLocalWebSearchMaxUsesInput('-3')).toBeNull();
        expect(parseLocalWebSearchMaxUsesInput('abc')).toBeNull();
        expect(parseLocalWebSearchMaxUsesInput('2.5')).toBeNull();
    });
});

describe('LOCAL_WEB_SEARCH_MAX_USES_DESCRIPTION', () => {
    it('names the default a blank field falls back to, and that it is per request', () => {
        expect(LOCAL_WEB_SEARCH_MAX_USES_DESCRIPTION).toContain(`default (${DEFAULT_LOCAL_WEB_SEARCH_MAX_USES})`);
        expect(LOCAL_WEB_SEARCH_MAX_USES_DESCRIPTION.toLowerCase()).toContain('request');
    });
});

describe('localWebSearchCapabilityLabel', () => {
    it('names each hosted-search capability', () => {
        expect(localWebSearchCapabilityLabel('anthropic')).toBe('Anthropic hosted search');
        expect(localWebSearchCapabilityLabel('openai-responses')).toBe('OpenAI hosted search');
        expect(localWebSearchCapabilityLabel('openrouter')).toBe('OpenRouter web search');
    });

    it('says web search is not available when the model has no hosted-search capability', () => {
        expect(localWebSearchCapabilityLabel(null)).toBe('Not available for this provider');
    });

    it('warns that support is unconfirmed for an Anthropic-format model off the official host', () => {
        expect(localWebSearchCapabilityLabel('anthropic', true)).toBe(
            'Anthropic hosted search (may not be supported by this endpoint)'
        );
    });

    it('omits the endpoint warning when the host is confirmed', () => {
        expect(localWebSearchCapabilityLabel('anthropic', false)).toBe('Anthropic hosted search');
        expect(localWebSearchCapabilityLabel('anthropic')).toBe('Anthropic hosted search');
    });
});

describe('localWebSearchDescription', () => {
    it('names the capability and warns that the provider may bill per search', () => {
        const description = localWebSearchDescription('anthropic');
        expect(description).toContain('Anthropic hosted search');
        expect(description.toLowerCase()).toContain('bill');
    });

    it('states this preference is the master switch behind the composer toggle', () => {
        expect(localWebSearchDescription('openrouter').toLowerCase()).toContain('master switch');
    });

    it('falls back to the unavailable label when the model has no capability', () => {
        expect(localWebSearchDescription(null)).toContain('Not available for this provider');
    });

    it('includes the endpoint warning when the host is unconfirmed', () => {
        expect(localWebSearchDescription('anthropic', true)).toContain('may not be supported by this endpoint');
    });
});
