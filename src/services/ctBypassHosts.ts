/**
 * Certificate Transparency exemptions for custom endpoints addressed by IP.
 *
 * Let's Encrypt issues IP-address certificates whose SCTs come from logs that
 * older Gecko releases (Zotero 10 ships Firefox 140) do not recognize, so a
 * request to such an endpoint fails CT enforcement and `fetch` reports only a
 * generic "NetworkError". Firefox reads exemptions from
 * `security.pki.certificate_transparency.disable_for_hosts`, a comma-separated
 * list matched against the connection's host (an IP entry matches exactly).
 *
 * Only HTTPS endpoints whose host is an IP literal are exempted; endpoints
 * named by a domain keep full CT checking. The pref covers all of Zotero's
 * traffic to those hosts, which is acceptable for an address the user typed
 * in as their own provider.
 *
 * Beaver records the hosts it added in its own pref, so it only ever removes
 * its own entries and leaves hosts the user listed by hand alone.
 */
import { getPref, setPref } from '../utils/prefs';
import type { InstancePreferences } from './instancePreferences';

export const CT_DISABLE_FOR_HOSTS_PREF = 'security.pki.certificate_transparency.disable_for_hosts';

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** The IP host of an HTTPS endpoint, as Gecko matches it, or null. */
export function ipHostOfEndpoint(apiBase: unknown): string | null {
    if (typeof apiBase !== 'string' || !apiBase.trim()) return null;
    let url: URL;
    try {
        url = new URL(apiBase.trim());
    } catch {
        return null;
    }
    if (url.protocol !== 'https:') return null;
    const host = url.hostname;
    if (IPV4.test(host)) return host;
    // URL keeps IPv6 literals bracketed; Gecko matches the bare address.
    if (host.startsWith('[') && host.endsWith(']')) return host.slice(1, -1).toLowerCase();
    return null;
}

/** The IP hosts of every custom endpoint in a raw `customChatModels` value. */
export function ipHostsFromCustomModels(raw: unknown): string[] {
    if (typeof raw !== 'string' || !raw.trim()) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) return [];
    const hosts: string[] = [];
    for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const host = ipHostOfEndpoint((entry as { api_base?: unknown }).api_base);
        if (host && !hosts.includes(host)) hosts.push(host);
    }
    return hosts;
}

const splitList = (value: string): string[] =>
    value.split(',').map((entry) => entry.trim()).filter(Boolean);

/**
 * The next CT exemption list and the subset Beaver owns.
 *
 * Entries Beaver did not add are kept as they are. A wanted host the user
 * already listed is not claimed, so removing the endpoint later leaves it.
 */
export function planCtBypassHosts(input: {
    current: string;
    owned: string;
    wanted: string[];
}): { next: string; owned: string } {
    const owned = new Set(splitList(input.owned));
    const userEntries = splitList(input.current).filter((entry) => !owned.has(entry));
    const nextOwned = input.wanted.filter((host) => !userEntries.includes(host));
    const next = [...userEntries];
    for (const host of nextOwned) if (!next.includes(host)) next.push(host);
    // Gecko splits on ',' without trimming, so entries are joined with no spaces.
    return { next: next.join(','), owned: nextOwned.join(',') };
}

/** Bring the CT exemption pref in line with `wanted`. */
export function applyCtBypassHosts(wanted: string[]): void {
    const current = Services.prefs.getStringPref(CT_DISABLE_FOR_HOSTS_PREF, '');
    const owned = String(getPref('ctBypassHosts') ?? '');
    const plan = planCtBypassHosts({ current, owned, wanted });
    if (plan.next !== splitList(current).join(',')) {
        if (plan.next) {
            Services.prefs.setStringPref(CT_DISABLE_FOR_HOSTS_PREF, plan.next);
        } else {
            Services.prefs.clearUserPref(CT_DISABLE_FOR_HOSTS_PREF);
        }
    }
    if (plan.owned !== owned) setPref('ctBypassHosts', plan.owned);
}

/** Exempt the current custom IP endpoints; only local mode talks to them directly. */
export function syncCtBypassHosts(localMode: boolean): void {
    applyCtBypassHosts(localMode ? ipHostsFromCustomModels(getPref('customChatModels')) : []);
}

/**
 * Keep the exemptions in sync for this plugin load. Returns a stop function
 * that also withdraws Beaver's entries, so a disabled or removed plugin does
 * not leave them behind; the next startup adds them back.
 */
export function startCtBypassSync(preferences: InstancePreferences, localMode: boolean): () => void {
    const sync = () => {
        try {
            syncCtBypassHosts(localMode);
        } catch (error) {
            Zotero.logError(error as Error);
        }
    };
    sync();
    const unsubscribe = preferences.subscribe((change) => {
        if (change.key === 'customChatModels') sync();
    });
    return () => {
        unsubscribe();
        try {
            applyCtBypassHosts([]);
        } catch (error) {
            Zotero.logError(error as Error);
        }
    };
}
