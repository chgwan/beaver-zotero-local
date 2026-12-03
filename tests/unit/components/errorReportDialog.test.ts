// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createStore, Provider } from 'jotai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../react/utils/getJotaiState', () => ({
    getJotaiState: vi.fn(() => ({
        currentThreadId: 'thread-1',
        openAiApiKey: 'sk-secret-jotai',
    })),
}));

vi.mock('../../../src/utils/prefs', () => ({
    getPref: vi.fn((key: string) => {
        if (key === 'openAiApiKey') return 'sk-secret-pref';
        if (key === 'lastUsedModel') return JSON.stringify({ name: 'Local', api_key: 'sk-json-secret' });
        return '';
    }),
}));

vi.mock('../../../react/components/icons/icons', () => ({
    CancelIcon: () => React.createElement('span', null, 'x'),
}));

import ErrorReportDialog from '../../../react/components/dialog/ErrorReportDialog';
import {
    errorReportTextAtom,
    isErrorReportDialogVisibleAtom,
} from '../../../react/atoms/ui';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('ErrorReportDialog local diagnostics behavior', () => {
    let container: HTMLDivElement;
    let root: Root | null = null;
    let store: ReturnType<typeof createStore>;
    const previousUtilities = (globalThis as any).Zotero?.Utilities;
    const previousLaunchURL = (globalThis as any).Zotero?.launchURL;

    beforeEach(() => {
        vi.clearAllMocks();
        store = createStore();
        store.set(isErrorReportDialogVisibleAtom, true);
        store.set(errorReportTextAtom, 'Render crashed\nChat ID: thread-1');
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(() => {
        act(() => {
            root?.unmount();
        });
        root = null;
        container.remove();
        (globalThis as any).Zotero.Utilities = previousUtilities;
        (globalThis as any).Zotero.launchURL = previousLaunchURL;
    });

    function mount() {
        root = createRoot(container);
        act(() => {
            root!.render(
                React.createElement(
                    Provider,
                    { store },
                    React.createElement(ErrorReportDialog),
                ),
            );
        });
    }

    function buttonByText(label: string): HTMLButtonElement | undefined {
        return Array.from(container.querySelectorAll('button')).find(
            (btn) => btn.textContent?.trim() === label,
        );
    }

    it('shows honest local-only copy and never offers a remote Send action', () => {
        mount();
        expect(container.textContent).not.toContain('shared with the developers');
        expect(container.textContent).toContain('stay on your computer');
        expect(buttonByText('Send')).toBeUndefined();
        expect(buttonByText('Copy Diagnostics')).toBeDefined();
        expect(buttonByText('Open GitHub Issues')).toBeDefined();
        expect(buttonByText('Close')).toBeDefined();
    });

    it('copies redacted diagnostics via Zotero.Utilities and updates feedback state', async () => {
        const copyTextToClipboard = vi.fn();
        (globalThis as any).Zotero.Utilities = {
            ...previousUtilities,
            Internal: { copyTextToClipboard },
        };
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        mount();
        const copyBtn = buttonByText('Copy Diagnostics')!;
        await act(async () => {
            copyBtn.click();
        });

        expect(copyTextToClipboard).toHaveBeenCalledOnce();
        const copiedPayload = copyTextToClipboard.mock.calls[0][0] as string;
        expect(copiedPayload).toContain('Render crashed');
        expect(copiedPayload).toContain('[MASKED]');
        expect(copiedPayload).not.toContain('sk-secret-jotai');
        expect(copiedPayload).not.toContain('sk-secret-pref');
        expect(copiedPayload).not.toContain('sk-json-secret');
        expect(store.get(isErrorReportDialogVisibleAtom)).toBe(true);
        expect(buttonByText('Copied')).toBeDefined();
        logSpy.mockRestore();
    });

    it('opens the local repo GitHub issues URL and closes cleanly on Close', () => {
        const launchURL = vi.fn();
        (globalThis as any).Zotero.launchURL = launchURL;

        mount();
        act(() => {
            buttonByText('Open GitHub Issues')!.click();
        });
        expect(launchURL).toHaveBeenCalledWith('https://github.com/chgwan/beaver-zotero-local/issues');

        act(() => {
            buttonByText('Close')!.click();
        });
        expect(store.get(isErrorReportDialogVisibleAtom)).toBe(false);
        expect(store.get(errorReportTextAtom)).toBe('');
    });
});
