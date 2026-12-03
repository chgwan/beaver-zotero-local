/**
 * Dev-only HTTP handlers for the `/beaver/test/pdf-*` endpoints.
 *
 * Extracted from `useHttpEndpoints.ts` to keep that file focused on
 * registration. Handler exports are wired to paths in
 * `useHttpEndpoints.ts` → `registerEndpoints()`.
 */

import { isExtractionError } from '@beaver/agent-core/extract/types';

import { UNRESOLVED_LIBRARY_ID } from '../../../utils/libraryIdentity';


// =============================================================================
// Shared helpers
// =============================================================================

/**
 * Resolve a request body to PDF bytes — accepts either an attachment ref
 * `{ library_id, zotero_key }` or raw `{ raw_bytes_base64 }`.
 *
 * Returns a discriminated result so callers can return a structured
 * `{ ok: false, error: { name, message } }` response without throwing.
 */
async function loadPdfBytesForTestEndpoint(
    request: any,
): Promise<
    | { ok: true; pdfData: Uint8Array }
    | { ok: false; error: { name: string; message: string } }
> {
    if (typeof request?.raw_bytes_base64 === 'string') {
        try {
            const binary = atob(request.raw_bytes_base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            return { ok: true, pdfData: bytes };
        } catch (e) {
            return {
                ok: false,
                error: {
                    name: 'Error',
                    message: `Invalid raw_bytes_base64: ${e instanceof Error ? e.message : String(e)}`,
                },
            };
        }
    }
    const { library_id, zotero_key } = request || {};
    if (library_id == null || zotero_key == null || library_id === UNRESOLVED_LIBRARY_ID) {
        return {
            ok: false,
            error: {
                name: 'Error',
                message: 'Provide library_id + zotero_key, or raw_bytes_base64',
            },
        };
    }
    const item = await Zotero.Items.getByLibraryAndKeyAsync(
        library_id,
        zotero_key,
    );
    if (!item || !item.isAttachment() || !item.isPDFAttachment()) {
        return {
            ok: false,
            error: { name: 'Error', message: 'Item is not a PDF attachment' },
        };
    }
    const filePath = await item.getFilePathAsync();
    if (!filePath) {
        return {
            ok: false,
            error: { name: 'Error', message: 'PDF file not available locally' },
        };
    }
    const pdfData = await IOUtils.read(filePath);
    return { ok: true, pdfData };
}

function uint8ToBase64ForTest(bytes: Uint8Array): string {
    const CHUNK = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
        const chunk = bytes.subarray(i, i + CHUNK);
        binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
    }
    return btoa(binary);
}

/**
 * Helper that wraps a BeaverExtractor call and serializes ExtractionError
 * (including the `details` payload) into the structured wire shape used by
 * live parity tests.
 */
async function runPdfExtractorCall<T>(
    request: any,
    fn: (pdfData: Uint8Array) => Promise<T>,
    onSuccess: (result: T) => any,
): Promise<any> {

    const loaded = await loadPdfBytesForTestEndpoint(request);
    if (!loaded.ok) return loaded;
    try {
        const result = await fn(loaded.pdfData);
        return onSuccess(result);
    } catch (e: any) {
        if (isExtractionError(e)) {
            return {
                ok: false,
                error: {
                    name: 'ExtractionError',
                    code: e.code,
                    message: e.message,
                    // ExtractionError stores OCR data on `e.details`
                    // (types.ts:599); the wire field is named `ocrAnalysis`
                    // for self-documenting JSON. Live tests assert the
                    // wire shape; the rehydrated client-side instance
                    // carries the same data on `error.details`.
                    payload: {
                        ocrAnalysis: e.details,
                        pageLabels: e.pageLabels,
                        pageCount: e.pageCount,
                    },
                },
            };
        }
        throw e;
    }
}


// =============================================================================
// Handlers
// =============================================================================


/**
 * Dev-only PDF page-count endpoint.
 *
 * Bypasses `createEndpoint`'s thrown-error → HTTP 500 path so live tests can
 * see structured `{ ok: false, error: { code } }` responses for parity checks
 * (encrypted vs invalid PDFs).
 *
 * Request body:
 *   { library_id, zotero_key }     // read attachment bytes
 *   { raw_bytes_base64 }            // bypass attachment-type check
 *
 * @note Kept for live tests that exercise Zotero attachment resolution.
 */
export async function handleTestPdfPageCountHttpRequest(request: any) {
    const { BeaverExtractor } = await import(
        '../../../beaver-extract'
    );

    let pdfData: Uint8Array;
    if (typeof request?.raw_bytes_base64 === 'string') {
        try {
            const binary = atob(request.raw_bytes_base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            pdfData = bytes;
        } catch (e) {
            return {
                ok: false,
                error: {
                    name: 'Error',
                    message: `Invalid raw_bytes_base64: ${e instanceof Error ? e.message : String(e)}`,
                },
            };
        }
    } else {
        const { library_id, zotero_key } = request || {};
        if (library_id == null || zotero_key == null || library_id === UNRESOLVED_LIBRARY_ID) {
            return {
                ok: false,
                error: {
                    name: 'Error',
                    message: 'Provide library_id + zotero_key, or raw_bytes_base64',
                },
            };
        }
        const item = await Zotero.Items.getByLibraryAndKeyAsync(
            library_id,
            zotero_key,
        );
        if (!item || !item.isAttachment() || !item.isPDFAttachment()) {
            return {
                ok: false,
                error: { name: 'Error', message: 'Item is not a PDF attachment' },
            };
        }
        const filePath = await item.getFilePathAsync();
        if (!filePath) {
            return {
                ok: false,
                error: { name: 'Error', message: 'PDF file not available locally' },
            };
        }
        pdfData = await IOUtils.read(filePath);
    }

    try {
        const count = await new BeaverExtractor().getPageCount(pdfData);
        return { ok: true, count };
    } catch (e: any) {
        if (isExtractionError(e)) {
            return {
                ok: false,
                error: {
                    name: 'ExtractionError',
                    code: e.code,
                    message: e.message,
                },
            };
        }
        throw e;
    }
}

/**
 * Dev-only PDF metadata endpoint. Routes through `BeaverExtractor`, which
 * delegates to the MuPDF worker. Returns page count, page labels, and
 * cheap info-dict fields (title, author, format, etc.).
 */
export async function handleTestPdfPageLabelsHttpRequest(request: any) {
    const { BeaverExtractor } = await import(
        '../../../beaver-extract'
    );

    const loaded = await loadPdfBytesForTestEndpoint(request);
    if (!loaded.ok) return loaded;
    const { pdfData } = loaded;

    try {
        const metadata = await new BeaverExtractor().getMetadata(pdfData);
        return { ok: true, ...metadata };
    } catch (e: any) {
        if (isExtractionError(e)) {
            return {
                ok: false,
                error: {
                    name: 'ExtractionError',
                    code: e.code,
                    message: e.message,
                },
            };
        }
        throw e;
    }
}

/**
 * Dev-only PDF render endpoint. Routes through
 * `BeaverExtractor.renderPages` and discards the metadata — the legacy
 * `{ ok, pages }` response shape is preserved for live-test parity.
 * Image bytes are base64-encoded for JSON transport; live tests decode
 * for parity.
 */
export async function handleTestPdfRenderPagesHttpRequest(request: any) {
    const { BeaverExtractor } = await import(
        '../../../beaver-extract'
    );

    const loaded = await loadPdfBytesForTestEndpoint(request);
    if (!loaded.ok) return loaded;
    const { pdfData } = loaded;

    const pageIndices: number[] | undefined = Array.isArray(request?.page_indices)
        ? request.page_indices
        : undefined;
    const options = request?.options || {};

    try {
        const result = await new BeaverExtractor().renderPages(
            pdfData,
            { pageIndices, options },
        );
        const pages = result.pages.map((r) => ({
            pageIndex: r.pageIndex,
            format: r.format,
            width: r.width,
            height: r.height,
            scale: r.scale,
            dpi: r.dpi,
            data_base64: uint8ToBase64ForTest(r.data),
            data_byte_length: r.data.byteLength,
        }));
        return { ok: true, pages };
    } catch (e: any) {
        if (isExtractionError(e)) {
            return {
                ok: false,
                error: {
                    name: 'ExtractionError',
                    code: e.code,
                    message: e.message,
                },
            };
        }
        throw e;
    }
}

/**
 * Dev-only fused render-pages endpoint exercising
 * `BeaverExtractor.renderPages`. Returns metadata alongside rendered pages
 * so live tests can verify the fused-op shape end-to-end.
 */
export async function handleTestPdfRenderPagesWithMetaHttpRequest(request: any) {
    const { BeaverExtractor } = await import(
        '../../../beaver-extract'
    );

    const loaded = await loadPdfBytesForTestEndpoint(request);
    if (!loaded.ok) return loaded;
    const { pdfData } = loaded;

    const pageIndices: number[] | undefined = Array.isArray(request?.page_indices)
        ? request.page_indices
        : undefined;
    const pageRange = request?.page_range && typeof request.page_range === 'object'
        ? request.page_range
        : undefined;
    const options = request?.options || {};

    try {
        const result = await new BeaverExtractor().renderPages(pdfData, {
            pageIndices,
            pageRange,
            options,
        });
        const pages = result.pages.map((r) => ({
            pageIndex: r.pageIndex,
            format: r.format,
            width: r.width,
            height: r.height,
            scale: r.scale,
            dpi: r.dpi,
            data_base64: uint8ToBase64ForTest(r.data),
            data_byte_length: r.data.byteLength,
        }));
        return {
            ok: true,
            pageCount: result.pageCount,
            pageLabels: result.pageLabels,
            pages,
        };
    } catch (e: any) {
        if (isExtractionError(e)) {
            return {
                ok: false,
                error: {
                    name: 'ExtractionError',
                    code: e.code,
                    message: e.message,
                    pageCount: e.pageCount,
                },
            };
        }
        throw e;
    }
}

/**
 * Dev-only PDF detailed-extract endpoint — primitive level.
 *
 * Calls `getMuPDFWorkerClient().extractRawPageDetailed` directly (the worker
 * validates `pageIndex` and emits PAGE_OUT_OF_RANGE). Bypasses
 * `extract({ mode: "structured" })` so the test exercises the raw
 * detailed page, not the sentence mapper.
 */
export async function handleTestPdfExtractRawDetailedHttpRequest(request: any) {

    const { getMuPDFWorkerClient } = await import(
        '../../../beaver-extract/MuPDFWorkerClient'
    );

    const loaded = await loadPdfBytesForTestEndpoint(request);
    if (!loaded.ok) return loaded;
    const { pdfData } = loaded;

    const pageIndex: unknown = request?.page_index;
    if (typeof pageIndex !== 'number') {
        return {
            ok: false,
            error: { name: 'Error', message: 'page_index (number) is required' },
        };
    }
    const includeImages = request?.include_images === true;

    try {
        const result = await getMuPDFWorkerClient().extractRawPageDetailed(
            pdfData,
            pageIndex,
            { includeImages },
        );
        return { ok: true, result };
    } catch (e: any) {
        if (isExtractionError(e)) {
            return {
                ok: false,
                error: {
                    name: 'ExtractionError',
                    code: e.code,
                    message: e.message,
                },
            };
        }
        throw e;
    }
}

/**
 * Dev-only `extract` parity endpoint. Translates the legacy
 * `settings.pages` array into the worker-side `pageIndices` arg so existing
 * live-test bodies (which still pass `{ settings: { pages: [...] } }`) keep
 * working.
 */
export async function handleTestPdfExtractHttpRequest(request: any) {
    const { BeaverExtractor } = await import('../../../beaver-extract');
    const settings = { ...(request?.settings || {}) };
    const pageIndices: number[] | undefined = Array.isArray(settings.pages) && settings.pages.length > 0
        ? settings.pages
        : undefined;
    delete settings.pages;
    return runPdfExtractorCall(
        request,
        (pdfData) => new BeaverExtractor().extract(pdfData, { settings, pageIndices }),
        (result) => ({ ok: true, result }),
    );
}

/**
 * Dev-only paragraph-engine extract endpoint.
 *
 * Routes through `BeaverExtractor.extract` with `markdown: { engine: "paragraph" }`,
 * exercising the line + paragraph detection path. `settings.pages` is
 * translated into the worker-side `pageIndices` arg for parity with the
 * existing extract endpoints. Engine attribution is on `result.metadata.engine`
 * — no separate wrapper-level field, so consumers have one source of truth.
 */
export async function handleTestPdfExtractParagraphHttpRequest(request: any) {
    const { BeaverExtractor } = await import('../../../beaver-extract');
    const settings = { ...(request?.settings || {}) };
    const pageIndices: number[] | undefined = Array.isArray(settings.pages) && settings.pages.length > 0
        ? settings.pages
        : undefined;
    delete settings.pages;
    return runPdfExtractorCall(
        request,
        (pdfData) => new BeaverExtractor().extract(pdfData, {
            markdown: { engine: 'paragraph' },
            settings,
            pageIndices,
        }),
        (result) => ({ ok: true, result }),
    );
}

/**
 * Dev-only `hasTextLayer` parity endpoint.
 *
 * `hasTextLayer` is a boolean projection of `analyzeOCRNeeds` (identical
 * cost — same sampled-page analysis), so we run `analyzeOCRNeeds` and
 * return `!needsOCR` rather than maintaining a redundant facade method.
 */
export async function handleTestPdfHasTextLayerHttpRequest(request: any) {
    const { BeaverExtractor } = await import('../../../beaver-extract');
    return runPdfExtractorCall(
        request,
        (pdfData) => new BeaverExtractor().analyzeOCRNeeds(pdfData),
        (result) => ({ ok: true, hasTextLayer: !result.needsOCR }),
    );
}

/** Dev-only `analyzeOCRNeeds` parity endpoint. */
export async function handleTestPdfAnalyzeOcrHttpRequest(request: any) {
    const { BeaverExtractor } = await import('../../../beaver-extract');
    const options = request?.options || {};
    return runPdfExtractorCall(
        request,
        (pdfData) => new BeaverExtractor().analyzeOCRNeeds(pdfData, options),
        (result) => ({ ok: true, result }),
    );
}

/** Dev-only scored-search parity endpoint. */
export async function handleTestPdfSearchScoredHttpRequest(request: any) {
    const { BeaverExtractor } = await import('../../../beaver-extract');
    const query = String(request?.query ?? '');
    const options = request?.options || {};
    return runPdfExtractorCall(
        request,
        (pdfData) => new BeaverExtractor().search(pdfData, query, options),
        (result) => ({ ok: true, result }),
    );
}

/**
 * Dev-only sentence-bboxes parity endpoint.
 *
 * Routes through the full-document structured trace op and projects the
 * requested page from its debug payload. This keeps sentence bboxes aligned
 * with production structured extraction.
 *
 * Request body:
 *   { library_id, zotero_key | raw_bytes_base64,
 *     page_index: number,
 *     options?: {
 *       splitter?: SentenceSplitterConfig,   // serializable config:
 *                                            //   { type: "sentencex", language?: string }
 *                                            //   | { type: "simple" }
 *                                            // Default: sentencex with `options.language`.
 *       language?: string,                   // seeds sentencex when `splitter` is omitted.
 *                                            // Ignored when an explicit `splitter` is given.
 *       paragraphSettings?: ParagraphDetectionSettings,
 *       analysisWindow?: number,
 *     } }
 *
 * Response: `{ ok: true, result: { pageIndex, width, height, items, sentences } }` or the
 * structured `ExtractionError` envelope on failure.
 */
export async function handleTestPdfSentenceBBoxesHttpRequest(request: any) {
    const { getMuPDFWorkerClient } = await import('../../../beaver-extract');
    const pageIndex = Number(request?.page_index ?? request?.page);
    if (!Number.isInteger(pageIndex) || pageIndex < 0) {
        return {
            ok: false,
            error: {
                name: 'Error',
                message: 'page_index (non-negative integer) is required',
            },
        };
    }
    const options = request?.options || {};
    return runPdfExtractorCall(
        request,
        (pdfData) =>
            getMuPDFWorkerClient().structuredExtractWithDebug(pdfData, {
                capturePages: [pageIndex],
                debugMode: 'full',
                structured: {
                    splitterConfig: options.splitter ?? (
                        options.language
                            ? { type: 'sentencex', language: options.language }
                            : undefined
                    ),
                },
                paragraphSettings: options.paragraphSettings,
                analysisWindow: options.analysisWindow,
            }),
        (extraction) => {
            const page = extraction.debug.pages?.[String(pageIndex)];
            if (!page) {
                return {
                    ok: false,
                    error: {
                        name: 'ExtractionError',
                        code: 'PAGE_OUT_OF_RANGE',
                        message: `Page index ${pageIndex} is outside the document`,
                        payload: {
                            pageCount: extraction.result.document.pageCount,
                        },
                    },
                };
            }
            return {
                ok: true,
                result: {
                    pageIndex: page.pageIndex,
                    width: page.width,
                    height: page.height,
                    items: page.items ?? [],
                    sentences: page.sentences ?? [],
                    degradation: page.degradation,
                },
            };
        },
    );
}
