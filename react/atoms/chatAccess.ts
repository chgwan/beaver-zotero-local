/**
 * Whether a chat is currently ready to accept input, or still loading a thread.
 */
import { atom } from 'jotai';
import { isLoadingThreadAtom } from './threads';
import { messageTableNamesAtom } from './messageComposition';
import {
    getTablePlusToolsNotice,
    type PlusToolsAccess,
    type TablePlusToolsNotice,
} from '../utils/plusToolsAccess';

/** What stands between the user and a chat. */
export type ChatAccessGate = 'loading';

export const chatAccessGateAtom = atom<ChatAccessGate | null>((get) => {
    return get(isLoadingThreadAtom) ? 'loading' : null;
});

/** Always-local builds run all tools locally against the user's own model. */
export const plusToolsAccessAtom = atom<PlusToolsAccess>((get) => {
    const gate = get(chatAccessGateAtom);
    if (gate) return { status: 'not-ready', gate };
    return { status: 'ready', model: 'own' };
});

/**
 * Dismissed for this window's session.
 */
export const tablePlusToolsNoticeDismissedAtom = atom(false);

/**
 * The chat input's table Plus Tools notice (always null in always-local builds).
 */
export const tablePlusToolsNoticeAtom = atom<TablePlusToolsNotice | null>((get) => {
    if (get(tablePlusToolsNoticeDismissedAtom)) return null;
    return getTablePlusToolsNotice(get(plusToolsAccessAtom), get(messageTableNamesAtom).length);
});
