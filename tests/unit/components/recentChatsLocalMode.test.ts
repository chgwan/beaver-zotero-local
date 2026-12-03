// @vitest-environment jsdom
vi.mock('../../../react/runtime/SurfaceWindowContext', () => ({ useSurfaceWindow: () => window }));

import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { Provider } from 'jotai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { loadPageSpy, loadByItemSpy, loadThreadSpy } = vi.hoisted(() => ({
    loadPageSpy: vi.fn(),
    loadByItemSpy: vi.fn(),
    loadThreadSpy: vi.fn(),
}));

vi.mock('../../../react/hooks/useChatReconnect', () => ({ useChatReconnect: vi.fn() }));
vi.mock('../../../react/components/ChatLoadFailure', () => ({ default: () => null }));
vi.mock('../../../react/components/AwaitingInputDot', () => ({ default: () => null }));
vi.mock('../../../react/utils/dateUtils', () => ({ convertUTCToLocal: (d: string) => new Date(d) }));
vi.mock('../../../src/utils/zoteroUtils', () => ({ currentZoteroInstanceRef: () => null }));
vi.mock('../../../src/utils/libraryIdentity', () => ({ libraryRefForLibraryID: () => null }));
vi.mock('../../../react/utils/zoteroTabContext', () => ({ getReaderOrNoteContextItem: () => null }));
vi.mock('../../../react/utils/threadItemFilter', () => ({ buildThreadItemFilter: vi.fn() }));
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

vi.mock('../../../react/atoms/threads', async () => {
    const { atom } = await import('jotai');
    return {
        loadThreadAtom: atom(null, (_get, _set, payload: unknown) => {
            loadThreadSpy(payload);
        }),
    };
});

vi.mock('../../../react/atoms/threadList', async () => {
    const { atom } = await import('jotai');
    const EMPTY_THREAD_VIEW = {
        ids: [],
        nextCursor: null,
        hasMore: false,
        otherCount: 0,
        status: 'idle' as const,
        error: null,
        loadedAt: 0,
    };
    return {
        EMPTY_THREAD_VIEW,
        threadEntitiesAtom: atom(new Map()),
        threadViewsAtom: atom(new Map()),
        threadViewKey: ({ userId, showAll }: { userId: string; showAll: boolean }) => `${userId}:${showAll}`,
        resolveThreadView: (view: { ids: string[] }, entities: Map<string, any>) =>
            view.ids.map((id) => entities.get(id)).filter(Boolean),
        loadThreadPageAtom: atom(null, (_get, _set, payload: unknown) => {
            loadPageSpy(payload);
        }),
        loadThreadsByItemAtom: atom(null, (_get, _set, payload: unknown) => {
            loadByItemSpy(payload);
        }),
    };
});

import { store } from '../../../react/store';
import { userAtom } from '../../../react/atoms/auth';
import { LOCAL_USER_ID } from '../../../react/atoms/localMode';
import { threadEntitiesAtom, threadViewsAtom } from '../../../react/atoms/threadList';
import { isThreadListViewAtom, selectedZoteroTabIdAtom } from '../../../react/atoms/ui';
import { currentThreadIdAtom } from '@beaver/agent-core/run-state/atoms';
import RecentChats from '../../../react/components/RecentChats';

const roots: { root: Root; container: HTMLDivElement }[] = [];

function mount() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ root, container });
    act(() => {
        root.render(React.createElement(Provider, { store }, React.createElement(RecentChats)));
    });
    return container;
}

describe('RecentChats (local-only mode)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        store.set(selectedZoteroTabIdAtom, '');
        store.set(isThreadListViewAtom, false);
        store.set(currentThreadIdAtom, null);
        store.set(threadEntitiesAtom, new Map());
        store.set(threadViewsAtom, new Map());
    });

    afterEach(() => {
        act(() => { roots.forEach(({ root }) => root.unmount()); });
        roots.forEach(({ container }) => container.remove());
        roots.length = 0;
    });

    it('loads and opens recent threads using LOCAL_USER_ID when userAtom is null', () => {
        expect(store.get(userAtom)).toBeNull();
        const thread = {
            id: 'thread-1',
            name: 'Local history test',
            createdAt: '2026-12-02T00:00:00.000Z',
            updatedAt: '2026-12-02T00:00:00.000Z',
            pinnedAt: null,
        };
        store.set(threadEntitiesAtom, new Map([['thread-1', thread]]));
        store.set(threadViewsAtom, new Map([
            [`${LOCAL_USER_ID}:false`, {
                ids: ['thread-1'],
                nextCursor: null,
                hasMore: false,
                otherCount: 0,
                status: 'ready',
                error: null,
                loadedAt: 1,
            }],
        ]));

        const container = mount();

        expect(loadPageSpy).toHaveBeenCalledWith(expect.objectContaining({
            key: `${LOCAL_USER_ID}:false`,
        }));
        const item = container.querySelector('.recent-chats-item') as HTMLElement | null;
        expect(item).not.toBeNull();

        act(() => {
            item!.click();
        });

        expect(loadThreadSpy).toHaveBeenCalledWith(expect.objectContaining({
            user_id: LOCAL_USER_ID,
            threadId: 'thread-1',
            threadName: 'Local history test',
        }));
    });
});
