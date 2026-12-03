import { threadReadOnlyAtom } from '../../runtime/threadProjection';
import { useSurfaceWindow } from '../../runtime/SurfaceWindowContext';
import React, { useRef, useState } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { Icon, AlertIcon, RepeatIcon, ArrowDownIcon, ArrowRightIcon } from '../icons/icons';
import Button from '@beaver/agent-ui/primitives/Button';
import ContextMenu from '@beaver/agent-ui/primitives/ContextMenu';
import useSelectionContextMenu from '../../hooks/useSelectionContextMenu';
import { parseTextWithLinksAndNewlines } from '../../utils/parseTextWithLinksAndNewlines';
import { regenerateFromRunAtom, retryPendingRunIdAtom } from '../../atoms/agentRunAtoms';
import { runErrorVisibilityAtom, setRunErrorVisibilityAtom } from '../../atoms/messageUIState';
import { getRunErrorTitle, stripRunErrorTypePrefix } from '@beaver/agent-core/run-state/runErrorCopy';

interface RunError {
    type: string;
    message: string;
    user_facing_details?: string;
    details?: string;
    is_retryable?: boolean;
    has_beaver_fallback?: boolean;
    retry_after?: number;
    is_resumable?: boolean;
}

interface RunErrorDisplayProps {
    runId: string;
    error: RunError;
    isLastRun: boolean;
}

/**
 * Displays an error message for a failed agent run.
 * Shows a collapsible error message with retry and resume buttons.
 */
export const RunErrorDisplay: React.FC<RunErrorDisplayProps> = ({ runId, error, isLastRun }) => {
    const surfaceWindow = useSurfaceWindow();
    const threadReadOnly = useAtomValue(threadReadOnlyAtom);
    const regenerateFromRun = useSetAtom(regenerateFromRunAtom);

    // Visibility state
    const runErrorVisibility = useAtomValue(runErrorVisibilityAtom);
    const setVisibility = useSetAtom(setRunErrorVisibilityAtom);
    const isExpanded = runErrorVisibility[runId] ?? isLastRun;

    const contentRef = useRef<HTMLDivElement | null>(null);

    const { 
        isMenuOpen: isSelectionMenuOpen, 
        menuPosition: selectionMenuPosition,
        closeMenu: closeSelectionMenu,
        handleContextMenu,
        menuItems: selectionMenuItems
    } = useSelectionContextMenu(contentRef);

    const [isHovered, setIsHovered] = useState(false);

    const isRetryPending = useAtomValue(retryPendingRunIdAtom) === runId;
    const [clickedAction, setClickedAction] = useState<'retry' | null>(null);

    const handleRetry = async () => {
        setClickedAction('retry');
        await regenerateFromRun({ runId, window: surfaceWindow });
    };

    const handleToggle = () => {
        setVisibility({ runId, visible: !isExpanded });
    };

    const displayMessage = stripRunErrorTypePrefix(error.message, error.type);
    const headerTitle = getRunErrorTitle(error.type);
    const canRetry = isLastRun;
    const primaryErrorAction = canRetry ? 'retry' : null;
    const primaryActionAttr = (action: string) => primaryErrorAction === action ? 'true' : undefined;

    return (
        <div className="px-4 user-select-text" ref={contentRef} onContextMenu={handleContextMenu}>
             <div
                id={`run-error-${runId}`}
                role="alert"
                className={`
                    rounded-md flex flex-col min-w-0 border-error
                    ${isExpanded ? 'mb-2' : ''}
                `}
                style={{ background: 'var(--tag-red-quinary)' }}
            >
                <div
                    className="display-flex flex-row py-15"
                    style={{ 
                        borderBottom: isExpanded ? '1px solid var(--tag-red-quarternary)' : 'none'
                    }}
                    onMouseEnter={() => setIsHovered(true)}
                    onMouseLeave={() => setIsHovered(false)}
                >
                    <button
                        type="button"
                        className="variant-ghost-secondary display-flex flex-row py-15 cursor-pointer gap-2 w-full text-left"
                        style={{ fontSize: '0.95rem', background: 'transparent', border: 0, padding: 0 }}
                        aria-expanded={isExpanded}
                        aria-controls={`run-error-content-${runId}`}
                        onClick={handleToggle}
                    >
                        <div className="display-flex flex-row px-3 gap-2">
                            <div className="display-flex mt-010 font-color-red">
                                <Icon icon={isHovered ? (isExpanded ? ArrowDownIcon : ArrowRightIcon) : AlertIcon} />
                            </div>
                            
                            <div className="display-flex font-color-red font-medium">
                                {headerTitle}
                            </div>
                        </div>
                    </button>
                </div>

                {/* Expanded Content */}
                {isExpanded && (
                    <div className="p-3" id={`run-error-content-${runId}`}>
                        <div className="display-flex flex-col gap-4">
                            <div className="display-flex flex-col gap-1">
                                <div className="text-base font-color-red">
                                    {parseTextWithLinksAndNewlines(displayMessage, "text-link-red")}
                                </div>
                                {error.user_facing_details && (
                                    <div
                                        className="text-base font-color-red user-select-text"
                                        style={{ opacity: 0.75 }}
                                    >
                                        {parseTextWithLinksAndNewlines(
                                            `${error.type === 'connection_error' ? 'Connection details' : 'Reason'}: ${error.user_facing_details}`,
                                            "text-link-red",
                                        )}
                                    </div>
                                )}
                            </div>

                            <div className="display-flex flex-row gap-3 items-center">
                                <div className="flex-1" />
                                {canRetry && (
                                    <Button
                                        variant="error"
                                        iconClassName="font-color-red"
                                        rightIcon={RepeatIcon}
                                        onClick={handleRetry}
                                        disabled={threadReadOnly || isRetryPending}
                                        loading={isRetryPending && clickedAction === 'retry'}
                                        data-run-error-action="retry"
                                        data-run-error-primary-action={primaryActionAttr('retry')}
                                    >
                                        <span className="font-color-red">Start over</span>
                                    </Button>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* Text selection context menu */}
                <ContextMenu
                    menuItems={selectionMenuItems}
                    isOpen={isSelectionMenuOpen}
                    onClose={closeSelectionMenu}
                    position={selectionMenuPosition}
                    useFixedPosition={true}
                />
            </div>
        </div>
    );
};

export default RunErrorDisplay;
