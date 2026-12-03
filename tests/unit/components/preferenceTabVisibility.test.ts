/**
 * Pure helpers behind the preferences sidebar's tab list. Local mode has no
 * account or backend, so the billing tab must not appear there, and a stale
 * "billing" request (a persisted tab, or `openPreferencesWindow('billing')`)
 * must resolve to a tab that actually renders.
 */
import { describe, expect, it } from 'vitest';
import {
    isPreferenceTabVisible,
    resolvePreferenceTab,
    type VisiblePreferencePageTab,
} from '../../../react/components/preferences/preferenceTabs';

describe('isPreferenceTabVisible', () => {
    it('hides billing and account tabs in always-local builds', () => {
        expect(isPreferenceTabVisible('billing')).toBe(false);
        expect(isPreferenceTabVisible('account')).toBe(false);
    });

    it('shows every visible tab', () => {
        const visibleTabs: readonly VisiblePreferencePageTab[] = [
            'general',
            'sync',
            'permissions',
            'models',
            'actions',
            'advanced',
        ];
        for (const tab of visibleTabs) {
            expect(isPreferenceTabVisible(tab)).toBe(true);
        }
        // @ts-expect-error billing must be excluded from VisiblePreferencePageTab
        const disallowedTab: VisiblePreferencePageTab = 'billing';
        expect(disallowedTab).toBe('billing');
    });
});

describe('resolvePreferenceTab', () => {
    it('falls back billing and legacy account requests to General', () => {
        expect(resolvePreferenceTab('billing')).toBe('general');
        expect(resolvePreferenceTab('account')).toBe('general');
    });

    it('passes through every visible tab unchanged', () => {
        expect(resolvePreferenceTab('general')).toBe('general');
        expect(resolvePreferenceTab('sync')).toBe('sync');
        expect(resolvePreferenceTab('permissions')).toBe('permissions');
        expect(resolvePreferenceTab('models')).toBe('models');
        expect(resolvePreferenceTab('actions')).toBe('actions');
        expect(resolvePreferenceTab('advanced')).toBe('advanced');
    });
});
