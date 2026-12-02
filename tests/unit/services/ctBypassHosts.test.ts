import { beforeEach, describe, expect, it, vi } from 'vitest';

const prefs = vi.hoisted(() => ({ beaver: new Map<string, unknown>() }));
vi.mock('../../../src/utils/prefs', () => ({
    getPref: (key: string) => prefs.beaver.get(key),
    setPref: (key: string, value: unknown) => { prefs.beaver.set(key, value); },
}));

import {
    CT_DISABLE_FOR_HOSTS_PREF,
    applyCtBypassHosts,
    ipHostOfEndpoint,
    ipHostsFromCustomModels,
    planCtBypassHosts,
    startCtBypassSync,
    syncCtBypassHosts,
} from '../../../src/services/ctBypassHosts';

const gecko = new Map<string, string>();
const fakeServices = {
    prefs: {
        getStringPref: (name: string, fallback: string) => gecko.get(name) ?? fallback,
        setStringPref: vi.fn((name: string, value: string) => { gecko.set(name, value); }),
        clearUserPref: vi.fn((name: string) => { gecko.delete(name); }),
    },
};

const models = (...bases: string[]) => JSON.stringify(bases.map((api_base) => ({ api_base, format: 'anthropic' })));

beforeEach(() => {
    vi.clearAllMocks();
    gecko.clear();
    prefs.beaver.clear();
    (globalThis as any).Services = fakeServices;
});

describe('ipHostOfEndpoint', () => {
    it('returns the address of an https IPv4 endpoint, ignoring port and path', () => {
        expect(ipHostOfEndpoint('https://43.161.196.229:58808/v1')).toBe('43.161.196.229');
    });

    it('returns a bare IPv6 address', () => {
        expect(ipHostOfEndpoint('https://[2001:DB8::1]:8443')).toBe('2001:db8::1');
    });

    it.each([
        'https://api.anthropic.com',
        'http://43.161.196.229:58808',
        'not a url',
        '',
        undefined,
    ])('ignores %s, which needs no IP exemption', (base) => {
        expect(ipHostOfEndpoint(base)).toBeNull();
    });
});

it('collects unique IP hosts from the custom models preference and skips malformed entries', () => {
    const raw = JSON.stringify([
        { api_base: 'https://43.161.196.229:58808' },
        { api_base: 'https://43.161.196.229:9000/v1' },
        { api_base: 'https://openrouter.ai/api/v1' },
        null,
        { api_base: 'https://146.56.207.178:58808' },
    ]);
    expect(ipHostsFromCustomModels(raw)).toEqual(['43.161.196.229', '146.56.207.178']);
    expect(ipHostsFromCustomModels('{broken')).toEqual([]);
});

describe('planCtBypassHosts', () => {
    it('adds wanted hosts after the user entries, joined without spaces', () => {
        expect(planCtBypassHosts({ current: 'example.org, 10.0.0.1', owned: '', wanted: ['43.161.196.229'] }))
            .toEqual({ next: 'example.org,10.0.0.1,43.161.196.229', owned: '43.161.196.229' });
    });

    it('withdraws only hosts it owns when an endpoint is removed', () => {
        expect(planCtBypassHosts({ current: 'example.org,43.161.196.229', owned: '43.161.196.229', wanted: [] }))
            .toEqual({ next: 'example.org', owned: '' });
    });

    it('does not claim a host the user already listed, so removing the endpoint keeps it', () => {
        const added = planCtBypassHosts({ current: '43.161.196.229', owned: '', wanted: ['43.161.196.229'] });
        expect(added).toEqual({ next: '43.161.196.229', owned: '' });
        expect(planCtBypassHosts({ current: added.next, owned: added.owned, wanted: [] }).next).toBe('43.161.196.229');
    });
});

describe('applying to the Gecko preference', () => {
    it('writes the exemption and records ownership', () => {
        applyCtBypassHosts(['43.161.196.229']);

        expect(gecko.get(CT_DISABLE_FOR_HOSTS_PREF)).toBe('43.161.196.229');
        expect(prefs.beaver.get('ctBypassHosts')).toBe('43.161.196.229');
    });

    it('clears the preference once nothing is left, instead of storing an empty list', () => {
        applyCtBypassHosts(['43.161.196.229']);
        applyCtBypassHosts([]);

        expect(fakeServices.prefs.clearUserPref).toHaveBeenCalledWith(CT_DISABLE_FOR_HOSTS_PREF);
        expect(gecko.has(CT_DISABLE_FOR_HOSTS_PREF)).toBe(false);
    });

    it('leaves an unchanged preference alone', () => {
        gecko.set(CT_DISABLE_FOR_HOSTS_PREF, '43.161.196.229');
        prefs.beaver.set('ctBypassHosts', '43.161.196.229');

        applyCtBypassHosts(['43.161.196.229']);

        expect(fakeServices.prefs.setStringPref).not.toHaveBeenCalled();
    });

    it('exempts custom IP endpoints only in local mode', () => {
        prefs.beaver.set('customChatModels', models('https://43.161.196.229:58808', 'https://api.anthropic.com'));

        syncCtBypassHosts(false);
        expect(gecko.has(CT_DISABLE_FOR_HOSTS_PREF)).toBe(false);

        syncCtBypassHosts(true);
        expect(gecko.get(CT_DISABLE_FOR_HOSTS_PREF)).toBe('43.161.196.229');
    });
});

it('follows custom model edits and withdraws its entries when stopped', () => {
    let listener: ((change: { revision: number; key: string }) => void) | undefined;
    const preferences = { subscribe: vi.fn((fn) => { listener = fn; return () => { listener = undefined; }; }) };
    gecko.set(CT_DISABLE_FOR_HOSTS_PREF, 'example.org');
    prefs.beaver.set('customChatModels', models('https://146.56.207.178:58808'));

    const stop = startCtBypassSync(preferences as any, true);
    expect(gecko.get(CT_DISABLE_FOR_HOSTS_PREF)).toBe('example.org,146.56.207.178');

    prefs.beaver.set('customChatModels', models('https://43.161.196.229:58808'));
    listener!({ revision: 1, key: 'customChatModels' });
    expect(gecko.get(CT_DISABLE_FOR_HOSTS_PREF)).toBe('example.org,43.161.196.229');

    stop();
    expect(listener).toBeUndefined();
    expect(gecko.get(CT_DISABLE_FOR_HOSTS_PREF)).toBe('example.org');
});
