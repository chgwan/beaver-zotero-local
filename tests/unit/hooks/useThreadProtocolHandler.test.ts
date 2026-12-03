// @vitest-environment jsdom
vi.mock('../../../react/runtime/SurfaceWindowContext', () => ({ useSurfaceWindow: () => window }));

import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { atom, Provider } from 'jotai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { loadThreadSpy, dispatchSpy } = vi.hoisted(() => ({
    loadThreadSpy: vi.fn(),
    dispatchSpy: vi.fn(),
}));

let subscriptionCallback: ((detail: { threadId: string; runId?: string }) => void) | null = null;

vi.mock('../../../react/events/eventManager', () => ({
    eventManager: { dispatch: dispatchSpy },
}));
vi.mock('../../../react/hooks/useEventSubscription', () => ({
    useEventSubscription: (_name: string, cb: (detail: { threadId: string; runId?: string }) => void) => {
        subscriptionCallback = cb;
    },
}));
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));
vi.mock('../../../react/atoms/threads', async () => {
    const { atom } = await import('jotai');
    return {
        currentThreadIdAtom: atom<string | null>(null),
        pendingScrollToRunAtom: atom<string | null>(null),
        loadThreadAtom: atom(null, (_get, _set, payload: { user_id: string; threadId: string }) => {
            loadThreadSpy(payload);
        }),
    };
});

import { store } from '../../../react/store';
import { userAtom } from '../../../react/atoms/auth';
import { LOCAL_USER_ID } from '../../../react/atoms/localMode';
import { currentThreadIdAtom, pendingScrollToRunAtom } from '../../../react/atoms/threads';
import { useThreadProtocolHandler } from '../../../react/hooks/useThreadProtocolHandler';

const roots: { root: Root; container: HTMLDivElement }[] = [];

function mount() {
    const Harness: React.FC = () => {
        useThreadProtocolHandler();
        return null;
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ root, container });
    act(() => {
        root.render(React.createElement(Provider, { store }, React.createElement(Harness)));
    });
}

describe('useThreadProtocolHandler (local-only mode)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        subscriptionCallback = null;
        store.set(currentThreadIdAtom, null);
        store.set(pendingScrollToRunAtom, null);
    });

    afterEach(() => {
        act(() => { roots.forEach(({ root }) => root.unmount()); });
        roots.forEach(({ container }) => container.remove());
        roots.length = 0;
    });

    it('loads the deep-linked thread immediately with LOCAL_USER_ID when userAtom is null', () => {
        expect(store.get(userAtom)).toBeNull();
        mount();

        act(() => {
            subscriptionCallback?.({ threadId: 'thread-abc', runId: 'run-42' });
        });

        expect(dispatchSpy).toHaveBeenCalledWith('toggleChat', { forceOpen: true });
        expect(store.get(pendingScrollToRunAtom)).toBe('run-42');
        expect(loadThreadSpy).toHaveBeenCalledWith({
            user_id: LOCAL_USER_ID,
            threadId: 'thread-abc',
        });
    });

    it('skips reload when the target thread is already open and updates pending scroll run', () => {
        store.set(currentThreadIdAtom, 'thread-abc');
        mount();

        act(() => {
            subscriptionCallback?.({ threadId: 'thread-abc', runId: 'run-99' });
        });

        expect(loadThreadSpy).not.toHaveBeenCalled();
        expect(store.get(pendingScrollToRunAtom)).toBe('run-99');
    });
});
