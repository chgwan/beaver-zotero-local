/**
 * Whether this plugin instance runs in local mode.
 *
 * Beaver Local runs exclusively in local mode: all chat and agent execution
 * talks directly to the user's configured provider without a Beaver account or
 * backend.
 */

import { atom } from 'jotai';

/** The user id stamped on runs in local mode, where there is no account. */
export const LOCAL_USER_ID = 'local';

/** Whether this plugin instance runs in local mode. Always true. */
export function isLocalMode(): boolean {
    return true;
}

/** Whether this plugin instance runs in local mode. Always true. */
export const localModeEnabledAtom = atom<boolean>(() => true);

/**
 * Whether local mode is locked on because this build has no Beaver server settings.
 */
export function isLocalModeForced(): boolean {
    return true;
}

/** Whether local mode is locked on by the build. Always true. */
export const localModeForcedAtom = atom<boolean>(() => true);
