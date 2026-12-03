/**
 * Which run-blocking request, if any, owns the composer.
 *
 * Several states can block a run at once, and only one of them can occupy the
 * footer. The order below is the whole rule; it lives here rather than inline
 * in a client's sidebar so it stays a single, testable decision that every
 * client answers the same way.
 */

import type { PendingBatchApproval } from '@beaver/agent-core/run-state/pendingBatchApprovals';
import type { PendingQuestion } from '@beaver/agent-core/run-state/pendingQuestions';
import type { PendingTableCard } from '@beaver/agent-core/run-state/pendingTableCards';

export type ComposerTakeover =
    | { kind: 'input' }
    | { kind: 'batch-approval'; approval: PendingBatchApproval }
    | { kind: 'table-card'; card: PendingTableCard }
    | { kind: 'question'; question: PendingQuestion };

/**
 * The blocking state a client actually has.
 *
 * Every member is optional because clients render different subsets of these
 * surfaces: one without an agent-action approval flow, or without an
 * ask_user_question panel, has no value to report rather than a zero or an
 * empty map it invented. Omitting a member means "this client has no such
 * state" and behaves exactly like the empty value, so the precedence between
 * whatever remains is unchanged.
 */
export interface ComposerTakeoverInput {
    pendingApprovalCount?: number;
    batchApprovals?: ReadonlyMap<string, PendingBatchApproval>;
    tableCards?: ReadonlyMap<string, PendingTableCard>;
    questions?: ReadonlyMap<string, PendingQuestion>;
}

const INPUT: ComposerTakeover = { kind: 'input' };

/**
 * Pick the composer's occupant.
 *
 * Precedence, highest first:
 *
 * 1. Pending agent-action approvals keep the input area in place. Those
 *    approvals are answered on the action cards in the stream and the input
 *    area owns that flow, so a takeover would hide the controls the run is
 *    waiting on.
 * 2. A pending batch approval.
 * 3. A pending table card.
 * 4. A pending ask_user_question.
 *
 * Only one entry of each map is ever live per run; the first is taken when
 * several exist so the choice does not depend on iteration luck.
 */
export function selectComposerTakeover(input: ComposerTakeoverInput): ComposerTakeover {
    if ((input.pendingApprovalCount ?? 0) > 0) return INPUT;

    const approval = input.batchApprovals?.values().next().value;
    if (approval) return { kind: 'batch-approval', approval };

    const card = input.tableCards?.values().next().value;
    if (card) return { kind: 'table-card', card };

    const question = input.questions?.values().next().value;
    if (question) return { kind: 'question', question };

    return INPUT;
}
