import type { AgentAction } from '../agents/agentActionTypes';
import type { AgentRun, ParkedCardAnswer } from '../agents/types';
import type {
    AgentConnectRequest,
    AskUserQuestionAnswer,
    BatchApprovalMode,
    ExtractSchemaVersionsWire,
    WSCallbacks,
    ZoteroInstanceWire,
} from '../protocol/agentProtocol';
import type { MergeItemsChoices } from '../protocol/duplicates';
import type { WSTableCardResponse } from '../protocol/tableCardProtocol';
import type { ConnectRecoveryAuthFields, ConnectionFailureEvidence } from '../transport/connectionFailure';

/**
 * Interface for the 'threads' table row
 *
 * Table stores chat threads, mirroring the backend postgres structure.
 * Corresponds to the ThreadModel and threads table in the backend.
 */
export interface ThreadModel {
    id: string;
    user_id: string;
    name?: string;
    // The pin flag. Named `starred` because that is the column and route
    // vocabulary the backend shipped with; the UI calls it "pinned".
    starred?: boolean;
    created_at: string;
    updated_at: string;
    // Zotero install identity of the device that created the thread.
    // Both null/absent for unattributed threads (visible on every instance).
    zotero_user_id?: string | null;
    zotero_local_id?: string | null;
    // Agent the thread belongs to, set server-side from the creating client.
    agent_name?: string | null;
    // Open cards of the thread's parked run by card kind (`ask_user_question`,
    // `agent_action_approval`, `batch_approval`, `table_card`), each count
    // at least 1. Null when no parked run waits on the user.
    awaiting_input?: Record<string, number> | null;
}

/**
 * Thread+run match from findThreadsByItem.
 * One per (thread, run_id, match_type); same thread may appear multiple times.
 */
export interface ThreadRunMatch extends ThreadModel {
    run_id: string;
    match_type: 'user_attachment' | 'citation';
}

export interface PaginatedThreadsResponse {
    data: ThreadModel[];
    next_cursor: string | null;
    has_more: boolean;
    total?: number;
    other_instance_count?: number | null;
}

/**
 * A Zotero instance identity used to scope thread visibility: the Zotero
 * account userID (global, only when sync is enabled) and/or the install's
 * localUserKey. Plain data — callers derive it from their client environment
 * and pass it in.
 */
export interface ZoteroInstanceRef {
    zoteroUserId?: string | null;
    zoteroLocalId?: string | null;
}

/**
 * A library to search for item references, identified both ways: the
 * device-local `libraryId` and, when the caller can compute one, the
 * device-portable `libraryRef` ("u" / "g<groupID>").
 */
export interface ThreadItemLibraryRef {
    libraryId: number;
    libraryRef?: string | null;
}

/**
 * Result of a thread truncation request.
 */
export interface ThreadTruncationReport {
    deleted_run_ids: string[];
    refused_run_ids: string[];
    reason: 'not_a_suffix' | 'tail_mismatch' | null;
}

/** Reservation activity is independent of the persisted run's display status. */
export interface ThreadActivity {
    state: 'active' | 'expired' | 'idle';
    run_id: string | null;
}

/** Response for getting thread runs with optional actions */
export interface ThreadRunsResponse {
    tail_run_id?: string | null;
    activity?: ThreadActivity;
    runs: AgentRun[];
    agent_actions: AgentAction[] | null;
}

/** A thread's last persisted run and reservation activity, without history. */
export interface ThreadActivityResponse {
    tail_run_id?: string | null;
    activity?: ThreadActivity;
}

/** Response for getting a single run with optional actions */
export interface AgentRunWithActionsResponse {
    run: AgentRun;
    agent_actions: AgentAction[] | null;
}

/** Response for paginated runs list */
export interface PaginatedRunsResponse {
    data: AgentRun[];
    next_cursor: string | null;
    has_more: boolean;
}

/** A run transport diagnostic event. */
export interface RunTransportEvent {
    at: number;
    runId: string;
    kind: 'detached' | 'reattached' | 'reattach_failed' | 'reply_from_memory' | 'undelivered_actions';
    detail?: string;
}

/**
 * How a `parkRun` ended.
 */
export type ParkOutcome = 'ended' | 'sent' | 'refused' | 'unavailable';

/** A run of this client that started waiting live for a job (`job_wait_request`). */
export interface LiveJobWait {
    runId: string;
    threadId: string | null;
    toolCallId: string;
    jobId: string;
}

export class AgentConnectionError extends Error {
    readonly evidence: ConnectionFailureEvidence;

    constructor(message: string, evidence: ConnectionFailureEvidence) {
        super(message);
        this.name = 'AgentConnectionError';
        this.evidence = evidence;
    }
}

/**
 * Transport contract implemented by `LocalAgentService` and consumed by
 * `RunSession`, `runEngine`, and `SessionPort`.
 */
export interface AgentRunTransport {
    isConnected(): boolean;
    connect(
        request: AgentConnectRequest,
        callbacks: WSCallbacks,
        frontendVersion?: string,
        clientType?: string,
        clientFeatures?: string[],
        zoteroInstance?: ZoteroInstanceWire,
        connectRecovery?: ConnectRecoveryAuthFields,
        extractSchemaVersions?: ExtractSchemaVersionsWire,
    ): Promise<void>;
    cancel(timeoutMs?: number, options?: { closeOnEnd?: boolean }): Promise<void>;
    close(
        code?: number,
        reason?: string,
        options?: { notifyClose?: boolean; onlyIfConnectionId?: number; keepDetachedRun?: boolean },
    ): void;
    send(data: unknown): boolean;
    canLeaveRun?(runId: string): boolean;
    leaveRun?(runId: string): boolean;
    isReattaching?(runId: string): boolean;
    cancelHandoff?(): Promise<void> | null;
    failReattach?(runId: string, reason: unknown): void;
    isApprovalAnswerHeld?(actionId: string): boolean;
    parkRun?(runId: string, waitMs?: number): Promise<ParkOutcome>;
    sendPark?(runId: string): boolean;
    onJobWait?(listener: (wait: LiveJobWait) => void): () => void;
    sendApprovalResponse?(
        actionId: string,
        approved: boolean,
        userInstructions?: string | null,
        actionChanges?: MergeItemsChoices,
    ): boolean;
    sendAskUserQuestionResponse?(
        questionId: string,
        answers: AskUserQuestionAnswer[],
        cancelled?: boolean,
    ): boolean;
    sendCreditConfirmationResponse?(confirmationId: string, approved: boolean): boolean;
    sendBatchApprovalResponse?(
        approvalId: string,
        approved: boolean,
        mode: BatchApprovalMode,
        userInstructions?: string | null,
    ): boolean;
    sendTableCardResponse?(response: WSTableCardResponse): boolean;
    sendCardAnswer?(answer: ParkedCardAnswer): boolean;
    recentRunEvents?(): RunTransportEvent[];
    runLinkState?(): unknown;
}
