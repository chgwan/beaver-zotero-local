/**
 * The backend's table fill endpoints: `GET /tables/pricing` and
 * `POST /tables/fill`, one row per request.
 */

import {
    ApiError,
    isApiError,
    isCredentialsBlockedError,
    isServerError,
    isSessionExpiredError,
    isSessionRefreshError,
} from '@beaver/agent-core/types/apiErrors';
import type {
    TableFillDocumentKind,
    TableFillErrorCode,
    TableFillPricing,
    TableFillRequest,
    TableFillResponse,
} from '@beaver/agent-core/protocol/tableFillProtocol';

/** A row's document as the shared helper serialized it. */
export interface SerializedFillDocument {
    id: string;
    kind: TableFillDocumentKind;
    /** The backend-bound extraction as JSON, spliced into the body unparsed. */
    json: string;
}

/**
 * The request body as JSON text: the envelope serialized once, the document's
 * extraction spliced in as it was serialized for the backend.
 */
export function fillRequestBody(
    request: Omit<TableFillRequest, 'document'>,
    document?: SerializedFillDocument,
): string {
    const envelope = JSON.stringify(request);
    if (!document) return envelope;
    const head = `{"id":${JSON.stringify(document.id)},"kind":${JSON.stringify(document.kind)},"content":`;
    const field = `"document":${head}${document.json}}`;
    return envelope === '{}' ? `{${field}}` : `${envelope.slice(0, -1)},${field}}`;
}

/** How a failed request is handled by the job. */
export type FillFailure =
    /** Try again with the same key after a backoff. */
    | { kind: 'retry'; code: 'network' | 'rate_limited' | 'unavailable'; retryAfterMs?: number }
    /** Stop starting rows; the row stays pending. */
    | { kind: 'stop'; code: 'insufficient_credits' | 'price_changed' | 'signed_out' }
    /** The row cannot be answered as sent. */
    | { kind: 'row'; code: 'too_large' | 'invalid_request'; message: string };

/** Classifies an error thrown by {@link TableFillApiClient.fill}. */
export function classifyFillError(error: unknown): FillFailure {
    if (isSessionExpiredError(error) || isCredentialsBlockedError(error)) {
        return { kind: 'stop', code: 'signed_out' };
    }
    // A network failure or a client deadline: nothing reached the server, or
    // its answer was lost. The same key is answered again without a charge.
    if (isSessionRefreshError(error)) return { kind: 'retry', code: 'network' };
    if (isApiError(error)) {
        const code = error.code as TableFillErrorCode | undefined;
        if (error.status === 402 || code === 'insufficient_credits')
            return { kind: 'stop', code: 'insufficient_credits' };
        if (code === 'price_changed') return { kind: 'stop', code: 'price_changed' };
        if (error.status === 429 || code === 'rate_limited')
            return {
                kind: 'retry',
                code: 'rate_limited',
                ...(error.retryAfterSeconds ? { retryAfterMs: error.retryAfterSeconds * 1000 } : {}),
            };
        if (error.status === 413 || code === 'too_large')
            return { kind: 'row', code: 'too_large', message: error.message };
        if (error.status >= 500 || code === 'unavailable') return { kind: 'retry', code: 'unavailable' };
        return { kind: 'row', code: 'invalid_request', message: error.message };
    }
    if (isServerError(error) || error instanceof TypeError) return { kind: 'retry', code: 'network' };
    return { kind: 'retry', code: 'network' };
}

const LOCAL_TABLE_FILL_UNAVAILABLE = 'Table fill is unavailable in local-only mode.';

export class TableFillApiClient {
    async pricing(): Promise<TableFillPricing> {
        throw new ApiError(503, 'Service Unavailable', LOCAL_TABLE_FILL_UNAVAILABLE, 'unavailable');
    }

    /** Local-only stub rejecting with a typed unavailable error; see {@link classifyFillError}. */
    async fill(_body: string, assertDispatch?: () => void): Promise<TableFillResponse> {
        assertDispatch?.();
        throw new ApiError(503, 'Service Unavailable', LOCAL_TABLE_FILL_UNAVAILABLE, 'unavailable');
    }
}

export const tableFillApiClient = new TableFillApiClient();
