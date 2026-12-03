// @vitest-environment jsdom
/**
 * Always-local builds have no Beaver account, so the settings menu only offers
 * Settings and Get Help regardless of legacy `Zotero.Beaver.localMode`.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createStore, Provider } from 'jotai';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../react/ui/openPreferencesWindow', () => ({ openPreferencesWindow: vi.fn() }));
vi.mock('../../../react/components/icons/icons', () => ({
    SettingsIcon: () => null,
    UserIcon: () => null,
    InformationCircleIcon: () => null,
}));

import { useAccountMenuItems } from '../../../react/components/ui/buttons/UserAccountMenuButton';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const zotero = (globalThis as any).Zotero;
const previousBeaver = zotero.Beaver;
const previousLaunchURL = zotero.launchURL;

afterEach(() => {
    vi.unstubAllEnvs();
    zotero.Beaver = previousBeaver;
    zotero.launchURL = previousLaunchURL;
});

function renderMenuItems(localMode: boolean) {
    zotero.Beaver = { ...(previousBeaver ?? {}), localMode };
    let items: ReturnType<typeof useAccountMenuItems> = [];
    const Probe = () => {
        items = useAccountMenuItems();
        return null;
    };
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() => root.render(React.createElement(Provider, { store: createStore() }, React.createElement(Probe))));
    act(() => root.unmount());
    return items;
}

describe('useAccountMenuItems', () => {
    it('offers only Settings and Get Help even when legacy localMode flag is false', () => {
        expect(renderMenuItems(false).map((item) => item.label)).toEqual(['Settings', 'Get Help']);
    });

    it('offers Settings and Get Help when localMode is true', () => {
        expect(renderMenuItems(true).map((item) => item.label)).toEqual(['Settings', 'Get Help']);
    });

    it('opens the local README for Get Help when WEBAPP_BASE_URL is empty', () => {
        vi.stubEnv('WEBAPP_BASE_URL', '');
        const launchURL = vi.fn();
        zotero.launchURL = launchURL;
        const getHelp = renderMenuItems(true).find((item) => item.label === 'Get Help');
        expect(getHelp).toBeDefined();
        getHelp!.onClick?.({} as any);
        expect(launchURL).toHaveBeenCalledWith('https://github.com/chgwan/beaver-zotero-local#readme');
    });
});
