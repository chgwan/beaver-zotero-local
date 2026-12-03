export const RESPONSE_FINISH_MESSAGE = "Available when this response finishes.";

export function hasThreadWriter(threadId: string): boolean {
    return !!Zotero.Beaver?.presence
        ?.getSnapshot()
        .claims.some((claim) => claim.threadId === threadId);
}

/** Whether a chat is idle and safe to open in another window. */
export async function isFinishedChat(threadId: string): Promise<boolean> {
    return Boolean(threadId) && !hasThreadWriter(threadId);
}
