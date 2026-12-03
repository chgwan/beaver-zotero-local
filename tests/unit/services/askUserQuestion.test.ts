import { describe, expect, it } from 'vitest';
import { createStore } from 'jotai';
import type { WSAskUserQuestionRequest } from '@beaver/agent-core/protocol/agentProtocol';
import {
    addPendingQuestionAtom,
    clearAllPendingQuestionsAtom,
    pendingQuestionsAtom,
    removePendingQuestionAtom,
} from '@beaver/agent-core/run-state/pendingQuestions';

function questionEvent(overrides: Partial<WSAskUserQuestionRequest> = {}): WSAskUserQuestionRequest {
    return {
        type: 'ask_user_question_request',
        question_id: 'qid-1',
        run_id: 'run-1',
        thread_id: 'thread-1',
        toolcall_id: 'call-1',
        title: 'Scope',
        questions: [{
            id: 'q1',
            question: 'Which library?',
            options: [{ label: 'All' }, { label: 'Selected' }],
        }],
        ...overrides,
    };
}

describe('pendingQuestions atoms', () => {
    it('adds a pending question keyed by toolcallId', () => {
        const store = createStore();
        store.set(addPendingQuestionAtom, questionEvent());

        const map = store.get(pendingQuestionsAtom);
        expect(map.size).toBe(1);
        const pending = map.get('call-1');
        expect(pending).toMatchObject({
            questionId: 'qid-1',
            toolcallId: 'call-1',
            title: 'Scope',
        });
        expect(pending?.questions).toHaveLength(1);
        expect(map.get('other-call')).toBeUndefined();
    });

    it('removes a pending question by toolcallId (the tool-return path)', () => {
        const store = createStore();
        store.set(addPendingQuestionAtom, questionEvent());
        store.set(addPendingQuestionAtom, questionEvent({
            question_id: 'qid-2',
            toolcall_id: 'call-2',
        }));

        store.set(removePendingQuestionAtom, 'call-1');

        const map = store.get(pendingQuestionsAtom);
        expect(map.has('call-1')).toBe(false);
        expect(map.has('call-2')).toBe(true);
    });

    it('remove is a no-op for an unknown toolcallId', () => {
        const store = createStore();
        store.set(addPendingQuestionAtom, questionEvent());
        const before = store.get(pendingQuestionsAtom);

        store.set(removePendingQuestionAtom, 'unknown-call');

        expect(store.get(pendingQuestionsAtom)).toBe(before);
    });

    it('clears all pending questions (run complete / disconnect / thread switch)', () => {
        const store = createStore();
        store.set(addPendingQuestionAtom, questionEvent());
        store.set(addPendingQuestionAtom, questionEvent({
            question_id: 'qid-2',
            toolcall_id: 'call-2',
        }));

        store.set(clearAllPendingQuestionsAtom);

        expect(store.get(pendingQuestionsAtom).size).toBe(0);
    });
});
