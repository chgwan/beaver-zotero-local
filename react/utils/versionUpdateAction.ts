/**
 * What the primary button of a floating release card does for this user.
 *
 * A release's action is written once, and adapts to whether the chat is ready.
 * The card never offers a button that would lead to a message that cannot run.
 */

import type { VersionUpdateAction } from '../constants/versionUpdateMessages';
import type { PlusToolsAccess } from './plusToolsAccess';

/** The configured action, kept as is when the chat can take it. */
export type ResolvedVersionAction =
    | Exclude<VersionUpdateAction, { type: 'stage-action' }>
    /** Open Beaver with the action's /command staged in the chat input, after
     *  turning the Plus Tools preference on when `enablePlusTools`. */
    | { type: 'stage-action'; label: string; actionId: string; enablePlusTools: boolean; note?: string };

const DEFAULT_ACTION: VersionUpdateAction = { type: 'open-beaver', label: 'Open Beaver' };

export const PLUS_TOOLS_OFF_NOTE = 'With your own API key, this needs Plus Tools, which use your Beaver credits.';

export function resolveVersionUpdateAction(
    action: VersionUpdateAction | undefined,
    access: PlusToolsAccess,
): ResolvedVersionAction {
    const configured = action ?? DEFAULT_ACTION;
    if (configured.type === 'open-url' || configured.type === 'open-beaver') return configured;

    if (access.status !== 'ready' && access.status !== 'plus-tools-off') {
        return { type: 'open-beaver', label: 'Open Beaver' };
    }

    if (configured.type === 'quick-prompt') return configured;

    const staged = { type: 'stage-action', actionId: configured.actionId } as const;
    if (!configured.requiresPlusTools || access.status === 'ready') {
        return { ...staged, label: configured.label, enablePlusTools: false };
    }
    return { ...staged, label: 'Turn on Plus Tools', enablePlusTools: true, note: PLUS_TOOLS_OFF_NOTE };
}
