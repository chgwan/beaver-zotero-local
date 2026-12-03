/**
 * Hook that listens for "loadThread" events dispatched by the zotero://beaver
 * protocol handler and loads the requested thread in the sidebar.
 */

import { useAtomValue, useSetAtom } from 'jotai';
import { userAtom } from '../atoms/auth';
import { LOCAL_USER_ID } from '../atoms/localMode';
import { currentThreadIdAtom, loadThreadAtom, pendingScrollToRunAtom } from '../atoms/threads';
import { eventManager } from '../events/eventManager';
import { useEventSubscription } from './useEventSubscription';
import { logger } from '@beaver/agent-core/platform/logger';

export function useThreadProtocolHandler() {
    const user = useAtomValue(userAtom);
    const userId = user?.id ?? LOCAL_USER_ID;
    const currentThreadId = useAtomValue(currentThreadIdAtom);
    const loadThread = useSetAtom(loadThreadAtom);
    const setPendingScrollToRun = useSetAtom(pendingScrollToRunAtom);

    const loadTargetThread = (threadId: string, targetUserId: string, runId?: string) => {
        // If the thread is already open, skip reloading — just scroll to the run if requested.
        if (threadId === currentThreadId) {
            logger(`useThreadProtocolHandler: Thread ${threadId} already open, skipping reload${runId ? ` — scrolling to run ${runId}` : ''}`);
            setPendingScrollToRun(runId ?? null);
            return;
        }

        logger(`useThreadProtocolHandler: Loading thread ${threadId}${runId ? ` / run ${runId}` : ''}`);

        // Set/clear scroll target before loading so ThreadView picks up only the current protocol target.
        setPendingScrollToRun(runId ?? null);

        // Load the thread
        loadThread({ user_id: targetUserId, threadId });
    };

    useEventSubscription('loadThread', (detail) => {
        const { threadId, runId } = detail;

        eventManager.dispatch('toggleChat', { forceOpen: true });
        loadTargetThread(threadId, userId, runId);
    }, [userId, currentThreadId, loadThread, setPendingScrollToRun]);
}
