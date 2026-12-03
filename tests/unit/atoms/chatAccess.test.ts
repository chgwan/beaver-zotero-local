/**
 * Local-only chat access gate only blocks input while loading a thread.
 */
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'jotai';

vi.mock('../../../react/atoms/threads', async () => {
    const { atom } = await import('jotai');
    return { isLoadingThreadAtom: atom(false) };
});

import { chatAccessGateAtom } from '../../../react/atoms/chatAccess';
import { isLoadingThreadAtom } from '../../../react/atoms/threads';

describe('chat access gate in local-only mode', () => {
    it('returns null when no thread load is active', () => {
        const store = createStore();
        expect(store.get(chatAccessGateAtom)).toBeNull();
    });

    it('returns loading while a thread is loading', () => {
        const store = createStore();
        store.set(isLoadingThreadAtom, true);
        expect(store.get(chatAccessGateAtom)).toBe('loading');
    });
});
