import { getPref } from '../../../src/utils/prefs';
import { directsAllText } from '../../../src/utils/textDirectionPref';
import type { ConfigHost } from '@beaver/agent-ui/host/types';

/** Zotero implementation of {@link ConfigHost} — reads Beaver prefs. */
export const zoteroConfig: ConfigHost = {
    citationFormat() {
        return getPref('citationFormat') === 'numeric' ? 'numeric' : 'author-year';
    },
    usePageLabels() {
        return getPref('usePageLabels') !== false;
    },
    isDevelopment() {
        return Zotero.Beaver?.data?.env === 'development';
    },
    docsUrl(path: string) {
        // The webapp hosts the docs when configured; in local-only builds
        // WEBAPP_BASE_URL is empty, so return "" to trigger DocsLink's prose fallback.
        const baseUrl = process.env.WEBAPP_BASE_URL;
        return baseUrl ? `${baseUrl}/docs/${path}` : '';
    },
    isImeCompositionOrderFixEnabled() {
        // Kill-switch pref: anything but an explicit `false` (including an
        // unset pref) leaves the workaround on.
        return getPref('imeCompositionOrderFix') !== false;
    },
    isImeCompositionStartCharSuppressionEnabled() {
        // Opt-in pref: only an explicit `true` enables the suppression.
        return getPref('imeSuppressCompositionStartChar') === true;
    },
    isImeTracingEnabled() {
        return getPref('debugImeTrace') === true;
    },
    directsAllText,
};
