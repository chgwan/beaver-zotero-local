import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRun } from '@beaver/agent-core/agents/types';
import { MockDBConnection } from '../../mocks/mockDBConnection';
import { BeaverDB } from '../../../src/services/database';
import { LocalThreadStore } from '../../../src/services/threads/localThreadStore';
import { ThreadPresence } from '../../../src/services/threads/threadPresence';
import { ThreadRepository } from '../../../src/services/threads/threadRepository';
import { createThreadStore } from '../../helpers/threadRepository';
import {
    threadEntitiesAtom,
    threadViewsAtom,
    threadViewKey,
    resolveThreadView,
    selectPinnedThreads,
    loadThreadPageAtom,
    loadPinnedThreadsAtom,
    setThreadPinnedAtom,
    currentThreadPinnedAtom,
    EMPTY_THREAD_VIEW,
} from '../../../react/atoms/threadList';
import { currentThreadIdAtom } from '@beaver/agent-core/run-state/atoms';
import type { ThreadData } from '../../../react/atoms/threads';

vi.mock('../../../src/utils/prefs', () => ({
    getPref: vi.fn(() => '0.28.0'),
    setPref: vi.fn(),
    clearPref: vi.fn(),
}));

const entity = (id: string, overrides: Partial<ThreadData> = {}): ThreadData => ({
    id,
    name: `Chat ${id}`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    isPinned: false,
    ...overrides,
});

const makeRun = (id: string, threadId: string): AgentRun => ({
    id,
    user_id: 'local',
    thread_id: threadId,
    agent_name: 'beaver',
    user_prompt: { content: `Prompt for ${threadId}` },
    status: 'completed',
    model_messages: [],
    model_name: 'gpt-4o',
    created_at: '2026-12-01T10:00:00.000Z',
    completed_at: '2026-12-01T10:00:05.000Z',
    consent_to_share: false,
});

describe('threadViewKey', () => {
    it('separates views that ask different questions or use a different scope', () => {
        const base = { userId: 'u1', showAll: false, scope: { zoteroUserId: '1', zoteroLocalId: 'A' } };
        const plain = threadViewKey(base);

        expect(threadViewKey({ ...base, query: 'draft' })).not.toBe(plain);
        expect(threadViewKey({ ...base, showAll: true })).not.toBe(plain);
        expect(threadViewKey({ ...base, scope: { zoteroUserId: '2', zoteroLocalId: 'B' } })).not.toBe(plain);
        expect(threadViewKey(base)).toBe(plain);
    });

    it('ignores the instance scope for an item-filtered view, which is fetched unscoped', () => {
        const filter = { libraryId: 1, keys: ['K1'], label: 'x', itemType: 'book' } as never;
        const scoped = threadViewKey({ userId: 'u1', showAll: false, scope: { zoteroUserId: '1', zoteroLocalId: 'A' }, filter });
        const all = threadViewKey({ userId: 'u1', showAll: true, filter });
        expect(scoped).toBe(all);
    });
});

describe('selectPinnedThreads & resolveThreadView', () => {
    it('excludes chats from another Zotero profile when scoped, and sorts newest first', () => {
        const entities = new Map<string, ThreadData>([
            ['mine-old', entity('mine-old', { isPinned: true, zoteroLocalId: 'ME', updatedAt: '2025-01-01T00:00:00Z' })],
            ['mine-new', entity('mine-new', { isPinned: true, zoteroLocalId: 'ME', updatedAt: '2026-01-01T00:00:00Z' })],
            ['theirs', entity('theirs', { isPinned: true, zoteroLocalId: 'THEM', updatedAt: '2026-06-01T00:00:00Z' })],
        ]);

        const scope = { zoteroUserId: null, zoteroLocalId: 'ME' };
        expect(selectPinnedThreads(entities, scope).map((p) => p.id)).toEqual(['mine-new', 'mine-old']);
        expect(selectPinnedThreads(entities, undefined).map((p) => p.id)).toEqual(['theirs', 'mine-new', 'mine-old']);

        const resolved = resolveThreadView({ ...EMPTY_THREAD_VIEW, ids: ['mine-old', 'missing', 'theirs'] }, entities);
        expect(resolved.map((r) => r.id)).toEqual(['theirs', 'mine-old']);
    });
});

describe('threadList atoms backed by LocalThreadStore', () => {
    let conn: MockDBConnection;
    let db: BeaverDB;
    let localStore: LocalThreadStore;
    let presence: ThreadPresence;
    let repo: ThreadRepository;
    let store: ReturnType<typeof createThreadStore>;

    beforeEach(async () => {
        conn = new MockDBConnection();
        db = new BeaverDB(conn);
        await db.initDatabase('0.28.0');
        localStore = new LocalThreadStore(db);
        presence = new ThreadPresence();
        repo = new ThreadRepository();
        repo.start(localStore);
        store = createThreadStore(repo, presence);
    });

    afterEach(async () => {
        repo.dispose();
        presence.dispose();
        await conn.closeDatabase();
    });

    it('projects saved local threads through loadThreadPageAtom, loadPinnedThreadsAtom, and setThreadPinnedAtom', async () => {
        await repo.saveLocalRun({ threadId: 't1', initialTitle: 'First thread' }, makeRun('r1', 't1'));
        await repo.saveLocalRun({ threadId: 't2', initialTitle: 'Second thread' }, makeRun('r2', 't2'));

        const pageKey = threadViewKey({ userId: 'local', showAll: true });
        await store.set(loadThreadPageAtom, { key: pageKey, query: '', includeOtherCount: false });
        expect(store.get(threadViewsAtom).get(pageKey)?.ids).toEqual(['t2', 't1']);

        await store.set(setThreadPinnedAtom, { threadId: 't1', pinned: true });
        await store.set(loadPinnedThreadsAtom, { key: pageKey });
        expect(selectPinnedThreads(store.get(threadEntitiesAtom), undefined).map((t) => t.id)).toEqual(['t1']);

        store.set(currentThreadIdAtom, 't1');
        expect(store.get(currentThreadPinnedAtom)).toBe(true);

        repo.patchThread('t1', { isPinned: false });
        expect(store.get(currentThreadPinnedAtom)).toBe(false);
    });

    it('returns null for currentThreadPinnedAtom when no open or loaded thread matches', () => {
        expect(store.get(currentThreadPinnedAtom)).toBeNull();
        store.set(currentThreadIdAtom, 'unknown');
        expect(store.get(currentThreadPinnedAtom)).toBeNull();
    });
});
