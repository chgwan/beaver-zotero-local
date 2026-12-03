import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loggerMock = vi.hoisted(() => vi.fn());
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: loggerMock }));

import {
    exportErrorCode,
    exportWarningCodes,
    noteOriginFromHtml,
    reportExport,
} from '../../../src/services/export/exportTelemetry';
import { buildEditFooterHtml } from '../../../src/utils/noteEditFooter';
import { getBeaverNoteFooterHTML } from '../../../src/utils/noteProvenance';

const wrap = (body: string) => `<div data-schema-version="9"><h1>Review</h1><p>Text.</p>${body}</div>`;

describe('exportTelemetry (local mode)', () => {
    let fetchSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.clearAllMocks();
        fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('does not import ApiService or transport modules', () => {
        const filePath = fileURLToPath(new URL('../../../src/services/export/exportTelemetry.ts', import.meta.url));
        const source = readFileSync(filePath, 'utf8');
        expect(source).not.toMatch(/apiService|ApiService/);
    });

    it('treats reportExport as a silent local no-op with zero network requests', async () => {
        expect(() =>
            reportExport({
                kind: 'thread',
                format: 'markdown',
                outcome: 'saved',
                surface: 'thread_menu',
                citation_count: 2,
                bibliography_entries: 1,
                warning_codes: ['unresolved_citations'],
                duration_ms: 42,
            }),
        ).not.toThrow();

        await Promise.resolve();
        await Promise.resolve();

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(loggerMock).not.toHaveBeenCalled();
    });

    it('retains noteOriginFromHtml, exportWarningCodes, and exportErrorCode', () => {
        expect(noteOriginFromHtml(wrap(getBeaverNoteFooterHTML('thread-1', 'run-1')))).toBe('created');
        expect(noteOriginFromHtml(wrap(buildEditFooterHtml(['thread-1'])))).toBe('edited');
        expect(noteOriginFromHtml(wrap(''))).toBe('user');

        expect(
            exportWarningCodes([
                { code: 'unresolved_citations', message: 'a' },
                { code: 'unresolved_citations', message: 'b' },
                { code: 'Not A Code' as any, message: 'c' },
                { code: 'images_missing', message: 'd' },
            ]),
        ).toEqual(['unresolved_citations', 'images_missing']);

        expect(exportErrorCode(Object.assign(new Error('x'), { code: 'note_not_found' }))).toBe('note_not_found');
        expect(exportErrorCode(new Error('disk full'))).toBeUndefined();
    });
});
