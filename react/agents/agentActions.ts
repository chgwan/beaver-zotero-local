import { atom, type Atom, type Getter, type Setter } from 'jotai';
import { selectAtom } from 'jotai/utils';
import { logger } from '@beaver/agent-core/platform/logger';
import { isLibraryReferencePortable, resolveItemReference, resolveLibraryRef } from '../../src/utils/libraryIdentity';
import { checkLibraryExcluded } from '../../src/services/agentDataProvider/utils';
import { getCredentialGeneration } from '../utils/credentialGeneration';
import type { ZoteroItemReference } from '@beaver/agent-core/types/zotero';
import type { AckActionLink, AckActionsResponse, ActionStatus } from '@beaver/agent-core/types/agentActions/base';
import type { ExecutedAction, WSUndeliveredActionsInfo } from '@beaver/agent-core/protocol/agentProtocol';
import type { PendingApproval } from '@beaver/agent-core/run-state/pendingApprovals';
import {
    AgentAction,
    CreateItemAgentAction,
    isCreateItemAgentAction,
    isItemCreatingAgentAction,
    itemActionExternalId,
    type ItemCreatingAgentAction,
    isCreateAnnotationsAgentAction,
    isEditAnnotationsAgentAction,
    isAnnotationAgentAction,
    hasAppliedZoteroItem,
    hasAppliedBulkAnnotations,
    getZoteroItemReferenceFromAgentAction,
    toAgentAction,
    isUnconfirmedAction,
} from '@beaver/agent-core/agents/agentActionTypes';
import { activeRunAtom, threadRunsAtom } from '@beaver/agent-core/run-state/atoms';
import { getPendingApprovalIdsCoveredByFullAccess } from '../../src/services/agentRuns/runApprovalPolicy';
import { pendingApprovalsAtom } from '../../src/services/agentRuns/pendingApprovals';
import { findPendingApprovalForToolcall } from '../components/agentRuns/editNoteShared';

export * from '@beaver/agent-core/agents/agentActionTypes';
// The approvals are run session state; window code reaches them here.
export {
    pendingApprovalsAtom,
    addPendingApprovalAtom,
    removePendingApprovalsAtom,
    removePendingApprovalAtom,
    clearAllPendingApprovalsAtom,
} from '../../src/services/agentRuns/pendingApprovals';

// =============================================================================
// Applied Action Validation
// =============================================================================

/**
 * Get Zotero item from an applied agent action
 */
export const getZoteroItemFromAgentAction = async (action: AgentAction): Promise<Zotero.Item | null> => {
    const ref = getZoteroItemReferenceFromAgentAction(action);
    if (!ref) return null;
    const resolved = await resolveItemReference(ref);
    return resolved.status === 'found' ? resolved.item : null;
};

/**
 * Validation result for an applied agent action.
 *
 * - 'valid': the applied item was found and matches expectations.
 * - 'invalid': the item is verifiably gone (or has the wrong type). The user
 *   reverted the action in Zotero.
 * - 'unverifiable': the reference cannot be checked on this device.
 */
export type AppliedActionValidity = 'valid' | 'invalid' | 'unverifiable';

const checkAppliedReference = async (
    ref: ZoteroItemReference,
    mustBeAnnotation: boolean,
    // Actions that only move an item to the trash leave it resolvable, so its
    // existence proves nothing: being trashed *is* the applied state. Restoring
    // it from the trash is the user reverting the action.
    mustBeTrashed: boolean = false
): Promise<AppliedActionValidity> => {
    // Validation reads live Zotero state and can flip the action to "undone"
    // both locally and on the backend, so it stays behind the exclusion
    // boundary — unlike rendering persisted history, which is allowed. An
    // excluded library is simply not checkable; the status is left alone.
    const libraryId = resolveLibraryRef(ref);
    if (libraryId !== null && checkLibraryExcluded(libraryId)) return 'unverifiable';
    const resolved = await resolveItemReference(ref);
    if (resolved.status === 'library_unavailable') return 'unverifiable';
    if (resolved.status === 'not_found') {
        // "Not found" is only decisive when the reference identifies its
        // library portably. A legacy reference (no library_ref) into a group
        // library resolves through a device-local library_id, so a miss may
        // just mean that id maps to a different group on this device — not
        // that the item is gone. Never conclude anything from that.
        if (!isLibraryReferencePortable(ref)) return 'unverifiable';
        // Portable and missing: for an action whose applied state IS deletion,
        // the user emptied the trash and the deletion became permanent, so the
        // action still holds. For anything else, the item being gone is the
        // revert.
        return mustBeTrashed ? 'valid' : 'invalid';
    }
    if (mustBeAnnotation && !resolved.item.isAnnotation()) return 'invalid';
    if (mustBeTrashed && !resolved.item.deleted) return 'invalid';
    return 'valid';
};

/**
 * Validates that an applied agent action is still valid on this device.
 * @param action - The agent action to validate
 * @returns 'valid', 'invalid' (verifiably reverted), or 'unverifiable'
 */
export const validateAppliedAgentAction = async (action: AgentAction): Promise<AppliedActionValidity> => {
    if (isCreateAnnotationsAgentAction(action)) {
        if (!hasAppliedBulkAnnotations(action)) return 'valid';
        const created = action.result_data?.created ?? [];
        let unverifiable = false;
        for (const ref of created) {
            const validity = await checkAppliedReference(ref, true);
            if (validity === 'invalid') return 'invalid';
            if (validity === 'unverifiable') unverifiable = true;
        }
        return unverifiable ? 'unverifiable' : 'valid';
    }

    if (isEditAnnotationsAgentAction(action)) {
        const updated = action.result_data?.applied_refs ?? [];
        // A delete keeps its applied_refs pointing at the (soft-deleted)
        // originals, so the applied state is "still in the trash". An edit's
        // applied_refs are live annotations — a move rewrites them in place,
        // so identity is stable there too.
        const mustBeTrashed = action.result_data?.operation === 'delete';
        let unverifiable = false;
        for (const ref of updated) {
            const validity = await checkAppliedReference(ref, true, mustBeTrashed);
            if (validity === 'invalid') return 'invalid';
            if (validity === 'unverifiable') unverifiable = true;
        }
        return unverifiable ? 'unverifiable' : 'valid';
    }

    // If action doesn't have an applied Zotero item, it's valid (nothing to check)
    if (!hasAppliedZoteroItem(action)) return 'valid';

    const ref = getZoteroItemReferenceFromAgentAction(action);
    if (!ref) return 'valid';

    // For annotation actions, the resolved item must still be an annotation
    return checkAppliedReference(ref, isAnnotationAgentAction(action));
};

// =============================================================================
// State Atoms
// =============================================================================

/**
 * All agent actions for the current thread/session.
 */
export const threadAgentActionsAtom = atom<AgentAction[]>([]);

// =============================================================================
// Derived Atoms - Group by toolcall_id
// =============================================================================

function groupActionsByToolcall(actions: AgentAction[]): Map<string, AgentAction[]> {
    const grouped = new Map<string, AgentAction[]>();
    actions.forEach((action) => {
        const targetId = action.toolcall_id;
        if (!targetId) return;
        if (!grouped.has(targetId)) {
            grouped.set(targetId, []);
        }
        grouped.get(targetId)!.push(action);
    });
    return grouped;
}

export const agentActionsByToolcallAtom = atom<Map<string, AgentAction[]>>((get) => {
    const actions = get(threadAgentActionsAtom);
    return groupActionsByToolcall(actions);
});

// =============================================================================
// Derived Atoms - Group by run_id
// =============================================================================

function groupActionsByRun(actions: AgentAction[]): Map<string, AgentAction[]> {
    const grouped = new Map<string, AgentAction[]>();
    actions.forEach((action) => {
        const targetId = action.run_id;
        if (!targetId) return;
        if (!grouped.has(targetId)) {
            grouped.set(targetId, []);
        }
        grouped.get(targetId)!.push(action);
    });
    return grouped;
}

export const agentActionsByRunAtom = atom<Map<string, AgentAction[]>>((get) => {
    const actions = get(threadAgentActionsAtom);
    return groupActionsByRun(actions);
});

// =============================================================================
// Scoped selectors
// =============================================================================
//
// A long thread mounts hundreds of cards, and every agent action written —
// streamed, applied, undone — replaces the thread's action list, as every
// pending approval added or answered replaces the approval map. A card that
// subscribes to the whole list or map re-renders on each of those writes. The
// selectors below narrow a subscription to what one card or one run renders and
// hold their previous value while it is unchanged, so jotai skips the update.
//
// The comparisons rely on unchanged entries keeping their object identity: every
// action and approval write replaces only the entries it changes. Selectors are
// cached per key; the caches are dropped with the run selectors when the open
// thread changes (`resetAgentActionSelectorCaches`).

const EMPTY_ACTIONS: AgentAction[] = [];

function sameItems<T>(left: readonly T[], right: readonly T[]): boolean {
    return left === right
        || (left.length === right.length && left.every((item, index) => item === right[index]));
}

function sameMembers<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
    if (left === right) return true;
    if (left.size !== right.size) return false;
    for (const item of left) if (!right.has(item)) return false;
    return true;
}

function sameNestedItems<T>(left: readonly (readonly T[])[], right: readonly (readonly T[])[]): boolean {
    return left === right
        || (left.length === right.length && left.every((items, index) => sameItems(items, right[index])));
}

const toolcallActionsAtoms = new Map<string, Atom<AgentAction[]>>();
const toolcallsActionsAtoms = new Map<string, Atom<AgentAction[][]>>();
const runsActionsAtoms = new Map<string, Atom<AgentAction[][]>>();
const toolcallApprovalAtoms = new Map<string, Atom<PendingApproval | null>>();
const toolcallsApprovalAtoms = new Map<string, Atom<(PendingApproval | null)[]>>();
const runsLiveApprovalAtoms = new Map<string, Atom<ReadonlySet<string>>>();

function cached<T>(cache: Map<string, Atom<T>>, key: string, create: () => Atom<T>): Atom<T> {
    let value = cache.get(key);
    if (!value) {
        value = create();
        cache.set(key, value);
    }
    return value;
}

/** The agent actions of one tool call, in thread order. */
export function agentActionsForToolcallAtom(toolcallId: string): Atom<AgentAction[]> {
    return cached(toolcallActionsAtoms, toolcallId, () => selectAtom(
        agentActionsByToolcallAtom,
        (byToolcall) => byToolcall.get(toolcallId) ?? EMPTY_ACTIONS,
        sameItems,
    ));
}

/** The agent actions of several tool calls, one array per id, in the order given. */
export function agentActionsForToolcallsAtom(toolcallIds: readonly string[]): Atom<AgentAction[][]> {
    const ids = [...toolcallIds];
    return cached(toolcallsActionsAtoms, ids.join('\n'), () => selectAtom(
        agentActionsByToolcallAtom,
        (byToolcall) => ids.map((id) => byToolcall.get(id) ?? EMPTY_ACTIONS),
        sameNestedItems,
    ));
}

/** The agent actions of several runs, one array per id, in the order given. */
export function agentActionsForRunsAtom(runIds: readonly string[]): Atom<AgentAction[][]> {
    const ids = [...runIds];
    return cached(runsActionsAtoms, ids.join('\n'), () => selectAtom(
        agentActionsByRunAtom,
        (byRun) => ids.map((id) => byRun.get(id) ?? EMPTY_ACTIONS),
        sameNestedItems,
    ));
}

/** The live approval awaiting a decision on one tool call, or null. */
export function pendingApprovalForToolcallAtom(toolcallId: string): Atom<PendingApproval | null> {
    return cached(toolcallApprovalAtoms, toolcallId, () => atom(
        (get) => findPendingApprovalForToolcall(toolcallId, get(pendingApprovalsAtom).values()),
    ));
}

/** The live approvals of several tool calls, one entry per id, in the order given. */
export function pendingApprovalsForToolcallsAtom(toolcallIds: readonly string[]): Atom<(PendingApproval | null)[]> {
    const ids = [...toolcallIds];
    return cached(toolcallsApprovalAtoms, ids.join('\n'), () => selectAtom(
        pendingApprovalsAtom,
        (pending) => ids.map((id) => findPendingApprovalForToolcall(id, pending.values())),
        sameItems,
    ));
}

/** The ids of these runs' actions that a live approval is waiting on. */
export function liveApprovalActionIdsForRunsAtom(runIds: readonly string[]): Atom<ReadonlySet<string>> {
    const ids = [...runIds];
    return cached(runsLiveApprovalAtoms, ids.join('\n'), () => selectAtom(
        atom((get) => {
            const pending = get(pendingApprovalsAtom);
            const live = new Set<string>();
            for (const actions of get(agentActionsForRunsAtom(ids))) {
                for (const action of actions) {
                    if (pending.has(action.id)) live.add(action.id);
                }
            }
            return live as ReadonlySet<string>;
        }),
        (live) => live,
        sameMembers,
    ));
}

/**
 * Drop the scoped selector caches. Call when the open thread changes, with
 * `resetRunSelectorCaches`: the cached atoms are keyed by that thread's ids and
 * hold their last value. Readers still holding a dropped atom keep working.
 */
export function resetAgentActionSelectorCaches(): void {
    toolcallActionsAtoms.clear();
    toolcallsActionsAtoms.clear();
    runsActionsAtoms.clear();
    toolcallApprovalAtoms.clear();
    toolcallsApprovalAtoms.clear();
    runsLiveApprovalAtoms.clear();
}

export const getAgentActionByIdAtom = atom(
    (get) => (actionId: string): AgentAction | null => {
        return get(threadAgentActionsAtom).find((action) => action.id === actionId) ?? null;
    }
);

// =============================================================================
// Mutation Atoms
// =============================================================================

/**
 * Add agent actions to the thread state
 */
export const addAgentActionsAtom = atom(
    null,
    (_, set, actions: AgentAction[]) => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => [...prev, ...actions]);
    }
);

/**
 * Upsert agent actions - updates existing actions (by id) or adds new ones.
 * Used when receiving agent_actions events which may contain updates to existing actions.
 */
export const upsertAgentActionsAtom = atom(
    null,
    (_, set, newActions: AgentAction[]) => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => {
            const newActionsById = new Map(newActions.map(a => [a.id, a]));
            
            // Update existing actions if they match
            const updated = prev.map(existing => {
                const update = newActionsById.get(existing.id);
                if (update) {
                    newActionsById.delete(existing.id); // Mark as processed
                    const merged = { ...existing, ...update };
                    // Preserve existing proposed_data when update has empty proposed_data
                    // (backend may send status updates without full proposed_data)
                    if (existing.proposed_data && Object.keys(existing.proposed_data).length > 0 &&
                        (!update.proposed_data || Object.keys(update.proposed_data).length === 0)) {
                        merged.proposed_data = existing.proposed_data;
                    }
                    // Same for result_data
                    if (existing.result_data && Object.keys(existing.result_data).length > 0 &&
                        (!update.result_data || Object.keys(update.result_data).length === 0)) {
                        merged.result_data = existing.result_data;
                    }
                    return merged;
                }
                return existing;
            });
            
            // Add remaining new actions (those not already in the list)
            const additions = Array.from(newActionsById.values());
            return [...updated, ...additions];
        });
    }
);

/**
 * Delete agent actions by IDs
 */
export const deleteAgentActionsAtom = atom(
    null,
    (_, set, actionIds: string[]) => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => 
            prev.filter((action) => !actionIds.includes(action.id))
        );
    }
);

export type AgentActionUpdate = Partial<AgentAction> & { id: string };

/**
 * Update multiple agent actions
 */
export const updateAgentActionsAtom = atom(
    null,
    (_, set, updates: AgentActionUpdate[]) => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => {
            const updateMap = new Map(updates.map((update) => [update.id, update]));
            return prev.map((action) => 
                updateMap.has(action.id) 
                    ? { ...action, ...updateMap.get(action.id)! } 
                    : action
            );
        });
    }
);

/**
 * Whether the server's record of an action holds a change of its own in the
 * library, which a new apply must not replace: an applied action, or a failed
 * undo (an error that kept its result). Mirrors the server's `only_unapplied`
 * guard, which also lets an unconfirmed action through.
 */
export function hasLiveResult(action: Pick<AgentAction, 'status' | 'result_data' | 'error_details'>): boolean {
    if (action.status === 'applied') return true;
    return action.status === 'error'
        && action.result_data != null
        && !isUnconfirmedAction(action as AgentAction);
}

/**
 * Acknowledge a user's apply with its result data in local UI state.
 */
export const ackAgentActionsAtom = atom(
    null,
    async (_, set, runId: string, actionResultData: AckActionLink[]): Promise<AckActionsResponse> => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => {
            const actionIds = actionResultData.map((result) => result.action_id);
            return prev.map((action) =>
                actionIds.includes(action.id)
                    ? {
                        ...action,
                        status: 'applied' as ActionStatus,
                        result_data: actionResultData.find((result) => result.action_id === action.id)?.result_data,
                        // A retried apply leaves the failure behind.
                        error_message: undefined,
                        error_details: undefined,
                    }
                    : action
            );
        });

        return {
            success: true,
            run_id: runId,
            updated: actionResultData.length,
            errors: [],
        };
    }
);

/**
 * In local-only mode, all actions are applied in this client's local state,
 * so there is no remote state to exclude.
 */
export const withoutActionsAppliedElsewhereAtom = atom(
    null,
    async (_, _set, _runId: string, actions: AgentAction[]): Promise<AgentAction[]> => actions
);

/**
 * An action this window applied whose result was delivered out-of-band.
 */
interface UnrecordedResult {
    runId: string;
    resultData: Record<string, any>;
    /** The request that applied it, to show an action the thread never received. */
    executed?: ExecutedAction;
    /** Credential generation of the account that ran it. */
    generation: number;
}

/**
 * Results shown in local state until settled by apply/undo, by action id.
 */
const unrecordedResultsAtom = atom<ReadonlyMap<string, UnrecordedResult>>(new Map());

/** No-op in local-only mode where action results are kept locally. */
export function retryUnrecordedActionsNow(): void {}

/** Whether nothing has settled `action` since it was sent to Zotero. */
function isAwaitingRecord(action: AgentAction): boolean {
    return action.status === 'pending' || isUnconfirmedAction(action);
}

function withUnrecordedResult(action: AgentAction, entry: UnrecordedResult): AgentAction {
    return {
        ...action,
        status: 'applied',
        result_data: entry.resultData,
        error_message: undefined,
        error_details: undefined,
    };
}

/** The applied action an execute request describes, for a thread that never received it. */
function actionFromExecute(actionId: string, entry: UnrecordedResult): AgentAction | null {
    const executed = entry.executed;
    if (!executed?.toolcallId) return null;
    return toAgentAction({
        id: actionId,
        run_id: entry.runId,
        toolcall_id: executed.toolcallId,
        action_type: executed.actionType,
        status: 'applied',
        proposed_data: executed.actionData,
        result_data: entry.resultData,
    });
}

/**
 * `actions`, with each action this window applied and the server has yet to
 * record shown as applied, so its card offers Undo instead of nothing; and,
 * for the runs in `runIds`, with one the thread does not have added. An
 * action applied without asking reaches the client only with its result, so
 * one whose result was lost is in the thread only as the server stored it
 * before the execute, or not at all.
 */
function overlayUnrecordedResults(
    actions: AgentAction[],
    entries: ReadonlyMap<string, UnrecordedResult>,
    runIds: ReadonlySet<string>,
): AgentAction[] {
    const generation = getCredentialGeneration();
    const current = (id: string) => {
        const entry = entries.get(id);
        return entry && entry.generation === generation ? entry : null;
    };
    const overlaid = actions.map((action) => {
        const entry = current(action.id);
        return entry && isAwaitingRecord(action) ? withUnrecordedResult(action, entry) : action;
    });
    const known = new Set(actions.map((action) => action.id));
    const added: AgentAction[] = [];
    for (const id of entries.keys()) {
        const entry = current(id);
        if (known.has(id) || !entry || !runIds.has(entry.runId)) continue;
        const action = actionFromExecute(id, entry);
        if (action) added.push(action);
    }
    return [...overlaid, ...added];
}

/**
 * The thread's actions as loaded from the server, with this window's
 * unrecorded results in place (see `overlayUnrecordedResults`). An entry the
 * server has settled since, or one from another account, is dropped.
 * `runIds` are the loaded thread's runs. Follow with
 * `resumeUnrecordedResultsAtom`.
 */
export function withUnrecordedResults(
    get: Getter,
    set: Setter,
    actions: AgentAction[],
    runIds: ReadonlySet<string>,
): AgentAction[] {
    const entries = get(unrecordedResultsAtom);
    if (entries.size === 0) return actions;
    const generation = getCredentialGeneration();
    const settled = actions.filter((action) => entries.has(action.id) && !isAwaitingRecord(action));
    const stale = [...entries].filter(([, entry]) => entry.generation !== generation);
    if (settled.length > 0 || stale.length > 0) {
        set(unrecordedResultsAtom, (prev) => {
            const next = new Map(prev);
            for (const action of settled) next.delete(action.id);
            for (const [id] of stale) next.delete(id);
            return next;
        });
    }
    return overlayUnrecordedResults(actions, get(unrecordedResultsAtom), runIds);
}

/**
 * Re-send unrecorded results now, including ones whose acknowledgement gave
 * up. For after a successful load of the thread, which says the backend can
 * be reached; a load that stages its writes sets this with the rest at commit.
 */
export const resumeUnrecordedResultsAtom = atom(null, (get, set) => {
    for (const runId of new Set([...get(unrecordedResultsAtom).values()].map((entry) => entry.runId))) {
        settleLocalRunResults(get, set, runId);
    }
});

/** Stop tracking local unrecorded placeholders, e.g. once undone or applied. */
function forgetUnrecordedResults(set: Setter, actionIds: string[]): void {
    set(unrecordedResultsAtom, (prev) => {
        if (!actionIds.some((id) => prev.has(id))) return prev;
        const next = new Map(prev);
        for (const id of actionIds) next.delete(id);
        return next;
    });
}

function settleLocalRunResults(get: Getter, set: Setter, runId: string): void {
    const entries = [...get(unrecordedResultsAtom)].filter(([, entry]) => entry.runId === runId);
    if (entries.length === 0) return;
    const generation = getCredentialGeneration();
    const settledIds = entries.filter(([, entry]) => entry.generation === generation).map(([id]) => id);
    const foreignIds = entries.filter(([, entry]) => entry.generation !== generation).map(([id]) => id);
    if (settledIds.length > 0) {
        const entryMap = new Map(entries);
        set(threadAgentActionsAtom, (prev: AgentAction[]) =>
            prev.map((action) => {
                const entry = entryMap.get(action.id);
                if (!entry || entry.generation !== generation || !isAwaitingRecord(action)) return action;
                return withUnrecordedResult(action, entry);
            }),
        );
    }
    forgetUnrecordedResults(set, [...settledIds, ...foreignIds]);
}

/**
 * Record actions a run applied in local thread action state.
 */
export const recordUndeliveredActionsAtom = atom(
    null,
    async (get, set, info: WSUndeliveredActionsInfo, _revocationsAtRunStart: number | null) => {
        const generation = getCredentialGeneration();
        set(unrecordedResultsAtom, (prev) => {
            const next = new Map(prev);
            for (const action of info.actions) {
                next.set(action.actionId, {
                    runId: info.runId,
                    resultData: action.resultData,
                    executed: action.executed,
                    generation,
                });
            }
            return next;
        });
        const reported = new Set(info.actions.map((action) => action.actionId));
        set(threadAgentActionsAtom, (prev: AgentAction[]) => overlayUnrecordedResults(
            prev,
            new Map([...get(unrecordedResultsAtom)].filter(([id]) => reported.has(id))),
            isRunInThread(get, info.runId) ? new Set([info.runId]) : new Set(),
        ));
        settleLocalRunResults(get, set, info.runId);
    }
);

/** Whether `runId` belongs to the thread this window shows. */
function isRunInThread(get: Getter, runId: string): boolean {
    return get(activeRunAtom)?.id === runId || get(threadRunsAtom).some((run) => run.id === runId);
}

/**
 * Set agent actions to error status in local UI state.
 */
export const setAgentActionsToErrorAtom = atom(
    null,
    (_get, set, actionIds: string[], errorMessage: string, errorDetails?: Record<string, any>) => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => {
            return prev.map((action) =>
                actionIds.includes(action.id)
                    ? {
                        ...action,
                        status: 'error' as ActionStatus,
                        error_message: errorMessage,
                        ...(errorDetails ? { error_details: errorDetails } : {}),
                    }
                    : action
            );
        });
        forgetUnrecordedResults(set, actionIds);
    }
);

/**
 * Reject an agent action in local UI state.
 */
export const rejectAgentActionAtom = atom(
    null,
    (_, set, actionId: string) => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => {
            return prev.map((action) => action.id === actionId
                ? { ...action, status: 'rejected' as ActionStatus, result_data: undefined, error_message: undefined }
                : action
            );
        });
    }
);

/**
 * Undo an applied agent action in local UI state.
 */
export const undoAgentActionAtom = atom(
    null,
    (_, set, actionId: string) => {
        set(threadAgentActionsAtom, (prev: AgentAction[]) => {
            return prev.map((action) => {
                if (action.id !== actionId) return action;
                let proposed_data = action.proposed_data;
                if (action.result_data?.old_creators && !proposed_data?.old_creators) {
                    proposed_data = { ...proposed_data, old_creators: action.result_data.old_creators };
                }
                if (typeof action.result_data?.undo_full_html === 'string' && proposed_data?.undo_full_html == null) {
                    proposed_data = { ...proposed_data, undo_full_html: action.result_data.undo_full_html };
                }
                return { ...action, proposed_data, status: 'undone' as ActionStatus, result_data: undefined, error_message: undefined };
            });
        });
        forgetUnrecordedResults(set, [actionId]);
    }
);

/**
 * Find an unapplied item-creating action (create_item or import_item) for an external reference.
 * Used to sync external-reference action buttons with pending item proposals.
 */
export const getPendingCreateItemActionBySourceIdAtom = atom(
    (get) => (sourceId: string): ItemCreatingAgentAction | null => {
        const actions = get(threadAgentActionsAtom);
        return actions.find(
            (action): action is ItemCreatingAgentAction =>
                isItemCreatingAgentAction(action) &&
                (action.status === 'pending' || action.status === 'undone' || action.status === 'error' || action.status === 'rejected') &&
                itemActionExternalId(action) === sourceId
        ) ?? null;
    }
);

/**
 * Clear all agent actions (e.g., when switching threads)
 */
export const clearAgentActionsAtom = atom(
    null,
    (_, set) => {
        set(threadAgentActionsAtom, []);
    }
);


// =============================================================================
// Deferred Tool Approval State
// =============================================================================

// Note: the run-blocking ask_user_question state (PendingQuestion,
// pendingQuestionsAtom, ...) lives in `./pendingQuestions.ts` — questions are
// deliberately NOT agent actions (no apply/undo/validate lifecycle).

/**
 * How many pending approvals a switch to full access would answer at once. A
 * number, so its readers re-render only when the count changes.
 */
export const pendingApprovalsCoveredByFullAccessCountAtom = atom(
    (get) => getPendingApprovalIdsCoveredByFullAccess(get(pendingApprovalsAtom).values()).length
);

/** Stands in for the count above on surfaces that show it only while awaiting. */
export const noPendingApprovalsCoveredCountAtom: Atom<number> = atom(() => 0);

/**
 * Check if there are any pending approvals.
 */
export const hasPendingApprovalsAtom = atom(
    (get) => get(pendingApprovalsAtom).size > 0
);

// Note: `pendingApprovalsAtom` means "a run is waiting on this decision".
// Do not rebuild entries from stored pending actions — an action left pending
// by a timeout has no waiter, so a re-added entry would show an "awaiting
// approval" card whose Approve button sends into the void. Such actions are
// applied locally through the `status === 'pending'` controls instead, and
// `staleApprovalActionIdsAtom` marks approvals whose channel has closed. The
// one exception is the open parked run: its stored cards are restored by
// `syncParkedCardsAtom`, and an answer to one resumes that run.
