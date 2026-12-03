import React from 'react';
import { useAtomValue } from 'jotai';
import UserAccountMenuButton from './ui/buttons/UserAccountMenuButton';
import DevToolsMenuButton from './ui/buttons/DevToolsMenuButton';
import { isFirstRunVisibleAtom } from '../atoms/firstRun';
import { currentMessageContentAtom } from '../atoms/messageComposition';

/**
 * Whether the header shows chat controls: outside the first-run page.
 */
export function useShowHeaderStatus(): boolean {
    const isFirstRunVisible = useAtomValue(isFirstRunVisibleAtom);
    return !isFirstRunVisible;
}

interface HeaderTrailingActionsProps {
    /** Rendered between the status controls and the settings menu. */
    children?: React.ReactNode;
}

/**
 * The right-hand end of a Beaver header: the development tools and the settings
 * menu. Shared by the pane header and the separate window's header.
 */
const HeaderTrailingActions: React.FC<HeaderTrailingActionsProps> = ({ children }) => {
    const currentMessageContent = useAtomValue(currentMessageContentAtom);

    return (
        <>
            {/* Development tools */}
            {process.env.NODE_ENV === 'development' && (
                <DevToolsMenuButton
                    className="scale-14"
                    ariaLabel="Development tools"
                    currentMessageContent={currentMessageContent}
                />
            )}
            {children}
            {/* Settings menu */}
            <UserAccountMenuButton
                className="scale-14"
                ariaLabel="Beaver settings"
            />
        </>
    );
};

export default HeaderTrailingActions;
