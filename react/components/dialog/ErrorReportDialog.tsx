import React, { useEffect, useRef, useState } from 'react';
import { useAtom } from 'jotai';
import { 
    isErrorReportDialogVisibleAtom, 
    errorReportTextAtom, 
    isErrorReportSendingAtom
} from '../../atoms/ui';
import { CancelIcon } from '../icons/icons';
import Button from '@beaver/agent-ui/primitives/Button';
import IconButton from '@beaver/agent-ui/primitives/IconButton';
import { getJotaiState } from '../../utils/getJotaiState';
import { redactSecrets } from '../../utils/redactSecrets';
import { getPref } from '../../../src/utils/prefs';
import { getDocumentFromElement } from '@beaver/agent-ui/utils/windowContext';

const GITHUB_ISSUES_URL = 'https://github.com/chgwan/beaver-zotero-local/issues';

/**
 * Get all plugin preferences for local diagnostics.
 */
const getPluginPreferences = () => {
    const prefs: Record<string, unknown> = {};

    const prefKeys = [
        'installedVersion',
        'keyboardShortcut',
        'addSelectedItemsOnOpen',
        'addSelectedItemsOnNewThread',
        'customInstructions',
        'googleGenerativeAiApiKey',
        'openAiApiKey',
        'anthropicApiKey',
        'openAlexApiKey',
        'semanticScholarApiKey',
        'customChatModels',
        'lastUsedModel',
        'recentItems',
        'citationFormat',
        'citationStyle',
        'citationLocale',
        'customPrompts',
        'actions',
        'localMaxRounds',
        'localExcludedLibraries',
        'localScholarlySearch',
        'localWebSearch',
    ] as const;

    prefKeys.forEach((key) => {
        try {
            prefs[key] = getPref(key);
        } catch (error) {
            prefs[key] = `Error reading pref: ${error}`;
        }
    });

    return prefs;
};

async function copyDiagnosticsText(text: string, doc: Document | null): Promise<boolean> {
    try {
        const zoteroCopy = typeof Zotero !== 'undefined' ? Zotero.Utilities?.Internal?.copyTextToClipboard : undefined;
        if (typeof zoteroCopy === 'function') {
            zoteroCopy(text);
            return true;
        }
    } catch (error) {
        console.error('Zotero clipboard copy failed:', error);
    }

    try {
        const clipboard = doc?.defaultView?.navigator?.clipboard ?? globalThis.navigator?.clipboard;
        if (clipboard && typeof clipboard.writeText === 'function') {
            await clipboard.writeText(text);
            return true;
        }
    } catch (error) {
        console.error('Navigator clipboard copy failed:', error);
    }

    return false;
}

/**
 * Local diagnostics dialog for render failures and bug reports.
 */
const ErrorReportDialog: React.FC = () => {
    const [isVisible, setIsVisible] = useAtom(isErrorReportDialogVisibleAtom);
    const [errorText, setErrorText] = useAtom(errorReportTextAtom);
    const [isSending, setIsSending] = useAtom(isErrorReportSendingAtom);
    const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'logged'>('idle');
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    // Focus textarea and clear previous copy status when dialog opens
    useEffect(() => {
        if (isVisible) {
            setCopyStatus('idle');
            if (textareaRef.current) {
                textareaRef.current.focus();
            }
        }
    }, [isVisible]);

    // Handle ESC key to close dialog
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && isVisible && !isSending) {
                setIsVisible(false);
                setErrorText('');
                setCopyStatus('idle');
            }
        };

        if (isVisible) {
            const doc = getDocumentFromElement(containerRef.current);
            if (!doc) return;
            doc.addEventListener('keydown', handleKeyDown);
            return () => doc.removeEventListener('keydown', handleKeyDown);
        }
    }, [isVisible, isSending, setErrorText, setIsVisible]);

    const handleClose = () => {
        if (!isSending) {
            setIsVisible(false);
            setErrorText('');
            setCopyStatus('idle');
        }
    };

    const handleOpenGitHubIssues = () => {
        try {
            Zotero.launchURL(GITHUB_ISSUES_URL);
        } catch (error) {
            console.error('Failed to open GitHub issues URL:', error);
        }
    };

    const handleCopyDiagnostics = async () => {
        if (errorText.trim().length === 0 || isSending) return;

        setIsSending(true);
        try {
            // Collect debugging information; redactSecrets masks API keys in
            // preferences (including JSON-encoded custom models) and state.
            const report = redactSecrets(errorText.trim());
            const jotaiState = redactSecrets(getJotaiState());
            const preferences = redactSecrets(getPluginPreferences());
            const diagnosticsPayload = JSON.stringify(
                {
                    report,
                    jotaiState,
                    preferences,
                },
                null,
                2,
            );

            console.log('Beaver local diagnostics:', diagnosticsPayload);

            const doc = getDocumentFromElement(containerRef.current);
            const copied = await copyDiagnosticsText(diagnosticsPayload, doc);
            setCopyStatus(copied ? 'copied' : 'logged');
        } catch (error) {
            console.error('Failed to prepare local diagnostics:', error);
            setCopyStatus('logged');
        } finally {
            setIsSending(false);
        }
    };

    const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        setErrorText(e.target.value);
        setCopyStatus('idle');

        // Auto-resize textarea
        e.target.style.height = 'auto';
        e.target.style.height = `${e.target.scrollHeight}px`;
    };

    return (
        <div
            ref={containerRef}
            className="bg-sidepane border-popup rounded-lg shadow-lg mx-3 w-full pointer-events-auto"
            style={{
                background: 'var(--material-mix-quarternary)',
                border: '1px solid var(--fill-quinary)',
                borderRadius: '8px',
            }}
            onClick={(e) => e.stopPropagation()}
        >
            {/* Header */}
            <div className="display-flex flex-row items-center justify-between p-4 pb-3">
                <div className="text-lg font-semibold">Local Diagnostics</div>
                <IconButton
                    icon={CancelIcon}
                    onClick={handleClose}
                    disabled={isSending}
                    className="scale-12"
                    ariaLabel="Close dialog"
                />
            </div>

            {/* Content */}
            <div className="px-4 pb-4 display-flex flex-col gap-4">
                {/* Textarea - styled similar to InputArea */}
                <div className="user-message-display">
                    <textarea
                        ref={textareaRef}
                        value={errorText}
                        onChange={handleTextareaChange}
                        placeholder="Describe the issue you encountered..."
                        className="chat-input"
                        rows={4}
                        disabled={isSending}
                        style={{ minHeight: '100px' }}
                    />
                </div>

                {/* Info note */}
                <div className="text-sm opacity-60">
                    Diagnostics stay on your computer. Copy the redacted report below and attach it to a GitHub issue if needed.
                </div>

                {copyStatus !== 'idle' && (
                    <div className="text-sm font-color-secondary" role="status">
                        {copyStatus === 'copied'
                            ? 'Redacted diagnostics copied to clipboard.'
                            : 'Clipboard unavailable; redacted diagnostics written to the Error Console.'}
                    </div>
                )}

                {/* Buttons */}
                <div className="display-flex flex-row gap-3 justify-end flex-wrap">
                    <Button
                        variant="outline"
                        onClick={handleOpenGitHubIssues}
                        disabled={isSending}
                    >
                        Open GitHub Issues
                    </Button>
                    <Button
                        variant="outline"
                        onClick={handleClose}
                        disabled={isSending}
                    >
                        Close
                    </Button>
                    <Button
                        variant="solid"
                        onClick={handleCopyDiagnostics}
                        disabled={errorText.trim().length === 0 || isSending}
                        loading={isSending}
                    >
                        {isSending ? 'Copying...' : copyStatus === 'copied' ? 'Copied' : 'Copy Diagnostics'}
                    </Button>
                </div>
            </div>
        </div>
    );
};

export default ErrorReportDialog;