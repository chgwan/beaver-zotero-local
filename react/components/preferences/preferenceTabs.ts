/**
 * Pure helpers behind the preferences sidebar's tab list. Kept free of React
 * and Jotai so the visibility/redirect decisions are testable without a
 * component-rendering harness.
 */

import type { PreferencePageTab } from '../../atoms/ui';

export type VisiblePreferencePageTab = Exclude<PreferencePageTab, 'account' | 'billing'>;

const HIDDEN_TABS: ReadonlySet<PreferencePageTab> = new Set(['account', 'billing']);

/** Whether a preference tab should appear in the sidebar. */
export function isPreferenceTabVisible(tabId: PreferencePageTab): boolean {
    return !HIDDEN_TABS.has(tabId);
}

/**
 * Resolves a requested tab — including legacy "account" or removed "billing"
 * aliases — to one that renders, falling back to General.
 */
export function resolvePreferenceTab(tab: PreferencePageTab): VisiblePreferencePageTab {
    if (tab === 'account' || tab === 'billing') {
        return 'general';
    }
    return tab;
}
