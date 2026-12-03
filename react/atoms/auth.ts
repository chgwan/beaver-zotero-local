import { atom } from 'jotai';
import { LOCAL_USER_ID } from './localMode';

/**
 * Legacy auth user shape kept for surface/test compatibility while
 * Beaver Local runs without accounts. Always null at runtime.
 */
export type AuthUser = {
    id: string;
    email?: string;
    last_sign_in_at?: string;
};

/** Legacy session type alias kept for test compatibility. Always null at runtime. */
export type LocalSessionStub = {
    access_token?: string;
    user: { id: string; email?: string; last_sign_in_at?: string };
};

export const sessionAtom = atom<LocalSessionStub | null>(null);
export const isAuthenticatedAtom = atom<boolean>(() => true);
export const userAtom = atom<AuthUser | null>(null);
export const userIdAtom = atom<string | null>((get) => get(userAtom)?.id || null);

/** The user id stamped on runs in local mode, where there is no account. */
export const runUserIdAtom = atom<string | null>(() => LOCAL_USER_ID);

export const authLoadingAtom = atom<boolean>(false);
export const isWaitingForProfileAtom = atom<boolean>(false);
export const logoutAtom = atom(null, async () => {});
