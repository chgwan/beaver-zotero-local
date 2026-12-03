import { store } from '../store';
import { currentReaderAttachmentKeyAtom } from '../atoms/messageComposition';
import { logger } from '@beaver/agent-core/platform/logger';
import { AnnotationResultData } from '@beaver/agent-core/types/agentActions/base';
import { updateAgentActionsAtom, AgentAction, isAnnotationAgentAction } from '../agents/agentActions';
import { applyAnnotation } from './annotationActions';

const DEFAULT_FLUSH_TIMEOUT_MS = 250;
const MAX_QUEUE_SIZE = 50;

/**
 * Typed agent action for annotations (mirrors AnnotationProposedAction structure)
 */
type AnnotationAgentAction = AgentAction & {
    action_type: 'highlight_annotation' | 'note_annotation';
    proposed_data: {
        library_id: number;
        attachment_key: string;
        [key: string]: any;
    };
    result_data?: AnnotationResultData;
};

type AnnotationBatchItem = {
    runId: string;
    toolcallId: string;
    actions: AnnotationAgentAction[];
};

export class ToolAnnotationApplyBatcher {
    private queue: AnnotationBatchItem[] = [];
    private timer: NodeJS.Timeout | null = null;
    private isFlushing = false;
    private flushRequestedWhileRunning = false;
    private readonly flushTimeoutMs: number;

    public constructor(flushTimeoutMs: number = DEFAULT_FLUSH_TIMEOUT_MS) {
        this.flushTimeoutMs = flushTimeoutMs;
    }

    public enqueue(item: AnnotationBatchItem): void {
        if (item.actions.length === 0) {
            return;
        }

        this.queue.push(item);
        
        // Proactively flush if queue size exceeds threshold
        if (this.queue.length >= MAX_QUEUE_SIZE) {
            logger(`AnnotationBatcher: proactive flush queue size ${this.queue.length} exceeds threshold ${MAX_QUEUE_SIZE}`, 1);
            // Cancel scheduled flush and flush immediately
            if (this.timer) {
                clearTimeout(this.timer);
                this.timer = null;
            }
            this.flush().catch((error) => {
                logger(`AnnotationBatcher: proactive flush error: ${error?.message || error}`, 1);
            });
        } else {
            this.scheduleFlush();
        }
    }

    private scheduleFlush(): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }

        this.timer = setTimeout(() => {
            this.flush().catch((error) => {
                logger(`AnnotationBatcher: flush error: ${error?.message || error}`, 1);
            });
        }, this.flushTimeoutMs);
    }

    private async flush(): Promise<void> {
        if (this.isFlushing) {
            this.flushRequestedWhileRunning = true;
            return;
        }

        this.isFlushing = true;
        try {
            await this.flushInternal();
        } finally {
            this.isFlushing = false;
            if (this.flushRequestedWhileRunning) {
                this.flushRequestedWhileRunning = false;
                if (this.queue.length > 0) {
                    await this.flush();
                }
            }
        }
    }

    private async flushInternal(): Promise<void> {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }

        if (this.queue.length === 0) {
            return;
        }

        const batch = this.queue;
        this.queue = [];

        const currentReaderKey = store.get(currentReaderAttachmentKeyAtom);
        if (!currentReaderKey) {
            logger('AnnotationBatcher: no current reader, skipping annotation application', 2);
        }

        for (const item of batch) {
            const appliedActions = await Promise.all(
                item.actions.map((action) => this.applySingleAction(action, currentReaderKey))
            );

            // Update state for all actions in this batch item
            store.set(updateAgentActionsAtom,
                appliedActions.map((action) => ({
                    id: action.id,
                    status: action.status,
                    result_data: action.result_data,
                    error_message: action.error_message,
                }))
            );
        }
    }

    private async applySingleAction(
        action: AnnotationAgentAction,
        currentReaderKey: string | null
    ): Promise<AnnotationAgentAction> {
        if (!currentReaderKey || !action.proposed_data?.attachment_key) {
            return action;
        }

        if (action.proposed_data.attachment_key !== currentReaderKey) {
            return action;
        }

        try {
            // Cast to AnnotationProposedAction for applyAnnotation compatibility
            // Both AgentAction and ProposedAction share the same proposed_data structure
            const result = await applyAnnotation(action as any);
            logger(`AnnotationBatcher: applied action ${action.id}`, 1);

            return {
                ...action,
                status: 'applied',
                result_data: result,
            };
        } catch (error: any) {
            const errorMessage = error?.message || 'Failed to apply action';
            logger(`AnnotationBatcher: failed to apply action ${action.id}: ${errorMessage}`, 1);
            return {
                ...action,
                status: 'error',
                error_message: errorMessage
            };
        }
    }

    public dispose(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.queue = [];
    }
}

export const toolAnnotationApplyBatcher = new ToolAnnotationApplyBatcher();

/**
 * Helper to filter annotation agent actions from a list
 */
export function filterAnnotationAgentActions(actions: AgentAction[]): AnnotationAgentAction[] {
    return actions.filter(isAnnotationAgentAction) as AnnotationAgentAction[];
}
