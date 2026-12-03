import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, isApiError } from '@beaver/agent-core/types/apiErrors';
import {
    TableFillApiClient,
    classifyFillError,
    fillRequestBody,
    tableFillApiClient,
} from '../../../src/services/tableFills/tableFillApi';

describe('tableFillApi (local mode)', () => {
    let fetchSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.clearAllMocks();
        fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('does not import ApiService', () => {
        const filePath = fileURLToPath(new URL('../../../src/services/tableFills/tableFillApi.ts', import.meta.url));
        const source = readFileSync(filePath, 'utf8');
        expect(source).not.toMatch(/apiService|ApiService/);
    });

    it('rejects pricing() with a typed unavailable ApiError without network calls', async () => {
        const client = new TableFillApiClient();
        let caught: unknown;
        try {
            await client.pricing();
        } catch (error) {
            caught = error;
        }
        expect(isApiError(caught)).toBe(true);
        expect(caught).toBeInstanceOf(ApiError);
        expect(caught).toMatchObject({ status: 503, code: 'unavailable' });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('rejects fill() with a typed unavailable ApiError classified for callers', async () => {
        const assertDispatch = vi.fn();
        let caught: unknown;
        try {
            await tableFillApiClient.fill('{}', assertDispatch);
        } catch (error) {
            caught = error;
        }
        expect(assertDispatch).toHaveBeenCalledTimes(1);
        expect(isApiError(caught)).toBe(true);
        expect(caught).toBeInstanceOf(ApiError);
        expect(caught).toMatchObject({ status: 503, code: 'unavailable' });
        expect(classifyFillError(caught)).toEqual({ kind: 'retry', code: 'unavailable' });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('keeps fillRequestBody functional', () => {
        const body = fillRequestBody({
            job_id: 'j1',
            row_id: 'r1',
            price: 0.05,
            table: { title: 'T' },
            columns: [],
            row: { reference: {}, abstract: 'A' },
        });
        expect(JSON.parse(body)).toMatchObject({ job_id: 'j1', row_id: 'r1' });
    });
});
