/**
 * Composer takeover precedence.
 *
 * Several run-blocking states can be live at once and only one can occupy the
 * footer. These tests pin the order, because getting it wrong strands the user
 * on a card that cannot unblock the run.
 */
import { describe, expect, it } from 'vitest';

import type { PendingBatchApproval } from '@beaver/agent-core/run-state/pendingBatchApprovals';
import type { PendingQuestion } from '@beaver/agent-core/run-state/pendingQuestions';
import { selectComposerTakeover } from '@beaver/agent-ui/chat/composerTakeover';
import type { PendingTableCard } from '@beaver/agent-core/run-state/pendingTableCards';

function question(toolcallId = 'call-1'): PendingQuestion {
    return {
        questionId: 'q-1',
        toolcallId,
        title: 'Topic',
        questions: [],
    };
}

function batchApproval(id = 'approval-1'): PendingBatchApproval {
    return {
        approvalId: id,
        runId: 'run-1',
        threadId: 'thread-1',
        toolcallId: 'call-1',
        batchId: 'b1',
        title: 'Approve batch job',
        message: 'Tag every item.',
        destructiveWarning: '',
        creditNote: '',
        defaultMode: 'full_access',
        approveLabel: 'Approve',
        declineLabel: 'Reject',
        timeoutSeconds: 180,
    };
}

function tableCard(cardId = 'card-1'): PendingTableCard {
    return { card_id: cardId, toolcall_id: 'call-2' } as PendingTableCard;
}

const noQuestions = new Map<string, PendingQuestion>();

describe('selectComposerTakeover', () => {
    it('leaves the composer in place when nothing is pending', () => {
        expect(
            selectComposerTakeover({
                pendingApprovalCount: 0,
                questions: noQuestions,
            }),
        ).toEqual({ kind: 'input' });
    });

    it('picks the batch approval over a table card and a question', () => {
        const takeover = selectComposerTakeover({
            pendingApprovalCount: 0,
            batchApprovals: new Map([['approval-1', batchApproval()]]),
            tableCards: new Map([['card-1', tableCard()]]),
            questions: new Map([['call-1', question()]]),
        });

        expect(takeover).toEqual({ kind: 'batch-approval', approval: batchApproval() });
    });

    it('picks the table card over a pending question', () => {
        const takeover = selectComposerTakeover({
            pendingApprovalCount: 0,
            tableCards: new Map([['card-1', tableCard()]]),
            questions: new Map([['call-1', question()]]),
        });

        expect(takeover).toEqual({ kind: 'table-card', card: tableCard() });
    });

    it('picks the question when only a question is pending', () => {
        const takeover = selectComposerTakeover({
            pendingApprovalCount: 0,
            questions: new Map([['call-1', question()]]),
        });

        expect(takeover).toEqual({ kind: 'question', question: question() });
    });

    it('keeps InputArea when agent-action approvals are pending, whatever else waits', () => {
        const takeover = selectComposerTakeover({
            pendingApprovalCount: 1,
            tableCards: new Map([['card-1', tableCard()]]),
            questions: new Map([['call-1', question()]]),
        });

        expect(takeover).toEqual({ kind: 'input' });
    });

    it('reads an omitted member as no such state, not as a missing argument', () => {
        const takeover = selectComposerTakeover({
            tableCards: new Map([['card-1', tableCard()]]),
        });

        expect(takeover).toEqual({ kind: 'table-card', card: tableCard() });
        expect(selectComposerTakeover({})).toEqual({ kind: 'input' });
    });

    it('reads an omitted batch-approval map exactly like an empty one', () => {
        const empty = selectComposerTakeover({
            pendingApprovalCount: 0,
            batchApprovals: new Map<string, PendingBatchApproval>(),
            tableCards: new Map([['card-1', tableCard()]]),
            questions: noQuestions,
        });
        const omitted = selectComposerTakeover({
            pendingApprovalCount: 0,
            tableCards: new Map([['card-1', tableCard()]]),
            questions: noQuestions,
        });

        expect(empty).toEqual({ kind: 'table-card', card: tableCard() });
        expect(omitted).toEqual(empty);
    });

    it('keeps InputArea when agent-action approvals are pending, batch included', () => {
        const takeover = selectComposerTakeover({
            pendingApprovalCount: 1,
            batchApprovals: new Map([['approval-1', batchApproval()]]),
        });

        expect(takeover).toEqual({ kind: 'input' });
    });

    it('takes the first entry when several are live in a map', () => {
        const takeover = selectComposerTakeover({
            pendingApprovalCount: 0,
            tableCards: new Map([
                ['card-1', tableCard('card-1')],
                ['card-2', tableCard('card-2')],
            ]),
            questions: noQuestions,
        });

        expect(takeover).toEqual({
            kind: 'table-card',
            card: tableCard('card-1'),
        });
    });
});
