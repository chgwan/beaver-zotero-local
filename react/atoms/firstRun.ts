import { atom } from 'jotai';

/**
 * Session-only preview of the "Where should we start?" first-run page (Dev
 * Tools). Starting or skipping clears it.
 */
export const firstRunPreviewAtom = atom(false);

/**
 * Session-only set of run ids whose NextStepsPanel the user has dismissed.
 */
export const firstRunNextStepsDismissedAtom = atom<Set<string>>(new Set<string>());

/**
 * Single source of truth for "should the first-run page be the visible page".
 */
export const isFirstRunVisibleAtom = atom((get) => get(firstRunPreviewAtom));

/** No-op in always-local mode (kept for first-run surface compatibility). */
export const markFirstRunCompleteAtom = atom(
    null,
    async (_get, _set, _completionKind?: string) => {},
);
