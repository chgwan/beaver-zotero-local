import React from 'react';
import MenuButton from '@beaver/agent-ui/primitives/MenuButton';
import { MenuItem } from '@beaver/agent-ui/primitives/ContextMenu';
import { SettingsIcon, UserIcon, InformationCircleIcon } from '../../icons/icons';
import { openPreferencesWindow } from '../../../ui/openPreferencesWindow';

interface UserAccountMenuButtonProps {
    className?: string;
    ariaLabel?: string;
}

/**
 * The settings menu's entries. Always local: offers Settings and Get Help.
 */
export function useAccountMenuItems(): MenuItem[] {
    return [
        {
            label: "Settings",
            onClick: () => openPreferencesWindow(),
            icon: SettingsIcon,
            disabled: false,
        },
        {
            label: "Get Help",
            onClick: () =>
                Zotero.launchURL(
                    process.env.WEBAPP_BASE_URL
                        ? `${process.env.WEBAPP_BASE_URL}/docs/getting-started`
                        : 'https://github.com/chgwan/beaver-zotero-local#readme',
                ),
            icon: InformationCircleIcon,
            disabled: false,
        },
    ];
}

/**
 * Button component that shows settings menu in a dropdown menu
 */
const UserAccountMenuButton: React.FC<UserAccountMenuButtonProps> = ({
    className = '',
    ariaLabel = 'Beaver settings',
}) => {
    const menuItems = useAccountMenuItems();

    return (
        <MenuButton
            menuItems={menuItems}
            variant="ghost"
            icon={UserIcon}
            className={className}
            ariaLabel={ariaLabel}
            tooltipContent="Settings and help"
            showArrow={true}
        />
    );
};

export default UserAccountMenuButton;
