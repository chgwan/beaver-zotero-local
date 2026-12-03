/**
 * Server PDF fallback stub in local-only mode (no Beaver backend).
 *
 * Esbuild-safe: no `react/*` imports, no bare `addon`.
 */

import type { DownloadedFile, PdfSourceContext } from './pdfAttachmentFetch';

/** Reported as the access method of a file from this source. */
export const SERVER_PDF_ACCESS_METHOD = 'openalex_content';

/**
 * Server PDF downloads are disabled in local-only mode; returns `null` immediately.
 */
export async function downloadServerPdf(_context: PdfSourceContext): Promise<DownloadedFile | null> {
    return null;
}
