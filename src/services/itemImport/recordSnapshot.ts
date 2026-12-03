/**
 * A registry record saved as an HTML snapshot.
 *
 * Most trial registrations have no protocol or analysis-plan PDF, so every
 * imported trial also gets its registry record: the backend renders it as a
 * self-contained HTML page (`GET /api/v1/external-references/{id}/record`),
 * which is stored as a `text/html` child attachment the same way generated
 * reports are (`Zotero.Attachments.importFromSnapshotContent`). Zotero treats
 * it as a snapshot: it opens in the reader and is full-text indexed.
 *
 * Esbuild-safe: no `react/*` imports, no bare `addon`.
 */

import { coordinateLibraryMutation } from '../libraryMutations';

/** The rendered HTML shape of a registry record. */
export interface RecordSnapshotResponse {
    external_id: string;
    title?: string | null;
    /** The record's canonical URL. */
    url?: string | null;
    html: string;
    data_as_of?: string | null;
}

/**
 * Remote registry record rendering is unavailable in local-only mode.
 */
export async function fetchRecordSnapshot(externalId: string): Promise<RecordSnapshotResponse> {
    throw new Error(`Registry record snapshots are unavailable in local-only mode (${externalId})`);
}

export interface SaveRecordSnapshotOptions {
    /** Attachment title. */
    title: string;
    /** The snapshot's URL (the record's canonical URL). */
    url: string;
    signal: AbortSignal;
    /** Throws when the save must not happen (cancelled, library excluded or read-only). */
    assertCurrent: () => void;
}

/** Save `html` as a stored `text/html` snapshot child of `parent`. */
export function saveRecordSnapshot(
    parent: Zotero.Item,
    html: string,
    options: SaveRecordSnapshotOptions,
): Promise<Zotero.Item> {
    return coordinateLibraryMutation(async () => {
        options.assertCurrent();
        const current = await Zotero.Items.getByLibraryAndKeyAsync(parent.libraryID, parent.key);
        if (!current || current.deleted) throw new Error('Attachment parent item is unavailable');
        return Zotero.Attachments.importFromSnapshotContent({
            url: options.url,
            title: options.title,
            snapshotContent: html,
            parentItemID: current.id,
        });
    }, { signal: options.signal, assertCurrent: options.assertCurrent });
}
