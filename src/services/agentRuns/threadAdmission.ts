/**
 * What the run engine knows of the server's admission for the open chat: its
 * saved tail, whether a response is still running there, and why the chat
 * waits. A send asserts the tail; settlement reconciles saved history.
 *
 * The window polls a blocked chat's activity and words the wait
 * (`react/runtime/threadAdmission.ts`); both read and write this state in the
 * run session's store.
 */

import { atom } from "jotai/vanilla";
import type { Getter, Setter } from "jotai/vanilla";
import type {
    ThreadActivity,
    ThreadRunsResponse,
} from "@beaver/agent-core/types/threads";
import type { RunSession } from "./runSession";

/**
 * Why this window is waiting for the server to settle a chat, when it knows:
 *
 * - `reattach_failed`: a run lost its connection and could not be picked up
 *   again, so its outcome is the server's to report.
 * - `stop_unconfirmed`: the user stopped a run while it was reconnecting, and
 *   the server has not confirmed the stop.
 * - `stopping_previous`: a retry stopped the running response and waits for
 *   the server to end it.
 */
export type AdmissionWaitReason =
    | "reattach_failed"
    | "stop_unconfirmed"
    | "stopping_previous";

export interface AdmissionSnapshot {
    threadId: string;
    tailRunId: string | null;
    /** A claimed run whose persistence has not been confirmed. */
    unconfirmedRunId?: string;
    activity: ThreadActivity | { state: "unknown"; run_id: null };
    /** Kept while the chat stays blocked; dropped once it is idle. */
    reason?: AdmissionWaitReason;
}
export const threadAdmissionAtom = atom<AdmissionSnapshot | null>(null);
export const threadConflictAtom = atom<string | null>(null);
export const serverThreadBlockedAtom = atom(false);

/**
 * The chat whose activity reads have failed `UNREACHABLE_AFTER_FAILURES`
 * times in a row. The first successful read clears it.
 */
export const admissionUnreachableThreadAtom = atom<string | null>(null);

/** The revision of the chat's saved history that the session's runs reflect. */
export const viewedHistoryRevisionAtom = atom(0);

/** The reason recorded for `threadId`, so a fresh server read does not drop it. */
export function currentReason(
    get: Getter,
    threadId: string,
): AdmissionWaitReason | undefined {
    const snapshot = get(threadAdmissionAtom);
    return snapshot?.threadId === threadId ? snapshot.reason : undefined;
}

/**
 * Keep this window's unsaved failed and stopped runs in a chat through its
 * next reconcile, e.g. one stopped while it was reconnecting.
 */
export function keepLocalFailuresOnSettle(session: RunSession, threadId: string): void {
    session.settlingThreads.add(threadId);
}

/**
 * Local-only chats never reconcile against a remote server history, so this is
 * a no-op retained for the session port interface.
 */
export async function reconcileThread(
    _session: RunSession,
    _get: Getter,
    _set: Setter,
    _isCurrent: () => boolean,
    _history?: ThreadRunsResponse,
): Promise<boolean> {
    return false;
}

/** Small admission updates share one shape; server activity retains its run id. */
export function setAdmission(
    set: Setter,
    threadId: string,
    tailRunId: string | null,
    activity: AdmissionSnapshot["activity"] | "idle" | "unknown",
    unconfirmedRunId?: string,
    reason?: AdmissionWaitReason,
): void {
    const state = typeof activity === "string" ? activity : activity.state;
    set(threadAdmissionAtom, {
        threadId,
        tailRunId,
        ...(unconfirmedRunId ? { unconfirmedRunId } : {}),
        activity:
            typeof activity === "string"
                ? { state: activity, run_id: null }
                : activity,
        ...(reason && (state === "active" || state === "unknown")
            ? { reason }
            : {}),
    });
}

type AdmissionHistory = ThreadRunsResponse & {
    tail_run_id: string | null;
    activity: ThreadActivity;
};

const EMPTY_LOCAL_HISTORY: AdmissionHistory = {
    runs: [],
    agent_actions: null,
    tail_run_id: null,
    activity: { state: "idle", run_id: null },
};

/** Validate raw capability metadata before normalizing history for presentation. */
export async function readAdmissionHistory(
    threadId: string,
    _includeActions = false,
): Promise<AdmissionHistory> {
    const history =
        (await Zotero.Beaver?.threads?.getLocalThreadRuns?.(threadId)) ??
        EMPTY_LOCAL_HISTORY;
    return {
        ...history,
        tail_run_id: history.tail_run_id ?? history.runs.at(-1)?.id ?? null,
        activity: history.activity ?? { state: "idle", run_id: null },
    };
}

/** Read a thread's tail and activity without loading its history. */
export async function readAdmission(
    threadId: string,
    _timeoutMs?: number,
): Promise<AdmissionSnapshot> {
    const history = await readAdmissionHistory(threadId, false);
    return {
        threadId,
        tailRunId: history.tail_run_id,
        activity: history.activity,
    };
}
