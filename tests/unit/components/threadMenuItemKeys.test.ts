import { describe, expect, it } from 'vitest';
import { threadMenuItemKeys } from '../../../react/components/ui/buttons/ThreadMenuButton';

describe('threadMenuItemKeys', () => {
    it('includes every backend-backed entry in cloud mode', () => {
        const keys = threadMenuItemKeys({ localMode: false, inWindow: false, hasFileExport: true, isDevelopment: true });
        expect(keys).toEqual([
            'rename', 'pin', 'thread-actions-divider',
            'find', 'open-in-window', 'clipboard-divider',
            'copy', 'copy-link', 'output-divider',
            'save-note', 'file-export',
            'developer-divider', 'copy-id',
            'delete-divider', 'delete',
        ]);
    });

    it('hides rename, pin, delete, open-in-window and copy-link in local mode', () => {
        const keys = threadMenuItemKeys({ localMode: true, inWindow: false });
        expect(keys).toEqual(['find', 'clipboard-divider', 'copy', 'output-divider', 'save-note']);
    });

    it('includes optional file export and dev copy-id when available', () => {
        const keys = threadMenuItemKeys({ localMode: true, inWindow: false, hasFileExport: true, isDevelopment: true });
        expect(keys).toEqual([
            'find', 'clipboard-divider', 'copy', 'output-divider',
            'save-note', 'file-export', 'developer-divider', 'copy-id',
        ]);
    });

    it('never shows open-in-window from inside the separate Beaver window, cloud or local', () => {
        expect(threadMenuItemKeys({ localMode: false, inWindow: true })).not.toContain('open-in-window');
        expect(threadMenuItemKeys({ localMode: true, inWindow: true })).not.toContain('open-in-window');
    });

    it('never leaves a leading, trailing, or consecutive divider in local mode', () => {
        for (const opts of [
            { localMode: true, inWindow: false },
            { localMode: true, inWindow: true, hasFileExport: true, isDevelopment: true },
        ]) {
            const keys = threadMenuItemKeys(opts);
            expect(keys[0]).not.toMatch(/-divider$/);
            expect(keys[keys.length - 1]).not.toMatch(/-divider$/);
            for (let i = 1; i < keys.length; i++) {
                expect(keys[i].endsWith('-divider') && keys[i - 1].endsWith('-divider')).toBe(false);
            }
        }
    });
});
