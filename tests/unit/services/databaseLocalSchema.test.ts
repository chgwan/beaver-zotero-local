import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPdfCachedMetadata } from '@beaver/agent-core/extract/document/shared/contentKinds';
import { MockDBConnection } from '../../mocks/mockDBConnection';
import {
    BeaverDB,
    DOCUMENT_CACHE_SCHEMA_VERSION,
    LOCAL_THREADS_SCHEMA_VERSION,
} from '../../../src/services/database';

const EXPECTED_LOCAL_TABLES = [
    'document_cache_metadata',
    'document_cache_payloads',
    'external_files',
    'local_runs',
    'local_thread_items',
    'local_threads',
    'schema_versions',
    'table_recovery_shadow',
];

const REMOVED_CLOUD_TABLES = [
    'threads',
    'messages',
    'embeddings',
    'embedding_index_state',
    'failed_embeddings',
    'sync_logs',
    'background_jobs',
    'background_jobs_dead',
    'index_cleanup_outbox',
    'document_processing_failures',
    'attachment_processing_state',
    'attachment_reading_state',
    'processing_index_state',
];

const REMOVED_METHODS = [
    'createThread',
    'getThread',
    'getThreadsPaginated',
    'deleteThread',
    'renameThread',
    'updateThread',
    'getSyncLogWithHighestVersion',
    'getSyncLogWithMostRecentDate',
    'upsertEmbedding',
    'upsertEmbeddingsBatch',
    'getEmbedding',
    'getEmbeddingsBatch',
    'getEmbeddingsByLibrary',
    'getAllEmbeddings',
    'getEmbeddingsByLibraries',
    'getEmbeddingsByItemIds',
    'getContentHashes',
    'deleteEmbedding',
    'deleteEmbeddingsBatch',
    'deleteEmbeddingsByLibrary',
    'getEmbeddingCount',
    'getEmbeddedItemIds',
    'getEmbeddedLibraryIds',
    'getEmbeddingContentHashMap',
    'getEmbeddingIndexState',
    'upsertEmbeddingIndexState',
    'deleteEmbeddingIndexState',
    'getEmbeddingsMaxClientDateModified',
    'recordFailedEmbedding',
    'recordFailedEmbeddingsBatch',
    'getFailedEmbedding',
    'getFailedEmbeddingsBatch',
    'getItemsReadyForRetry',
    'getPermanentlyFailedItems',
    'removeFailedEmbedding',
    'removeFailedEmbeddingsBatch',
    'deleteFailedEmbeddingsByLibrary',
    'cleanupDeletedFailedEmbeddings',
    'getFailedEmbeddingCount',
    'recordDocumentProcessingFailure',
    'getDocumentProcessingFailure',
    'isDocumentProcessingPermanentlyFailed',
    'isDocumentProcessingReadyForRetry',
    'clearDocumentProcessingFailure',
    'ensureAttachmentProcessingState',
    'getAttachmentProcessingState',
    'getAttachmentProcessingStatesByLibrary',
    'deleteAttachmentProcessingState',
    'retireAttachmentProcessingStates',
    'deleteAttachmentProcessingStatesByLibrary',
    'resetLocalProcessingState',
    'deleteBackgroundJobsByLibrary',
    'adoptAttachmentExtractionSource',
    'replaceAttachmentExtractionSource',
    'relocateAttachmentExtractionSource',
    'resetAttachmentExtraction',
    'resetAttachmentOcr',
    'requeueAttachmentOcr',
    'resetAttachmentUpsert',
    'markAttachmentExtracted',
    'markAttachmentExtractedForOcrRestore',
    'markAttachmentExtractFailure',
    'ensureAttachmentFileHash',
    'markAttachmentOcrDone',
    'markAttachmentOcrFailed',
    'markAttachmentOcrUnavailable',
    'clearAttachmentOcrUnavailable',
    'touchAttachmentOcrUnavailable',
    'getOcrUnavailableAttachments',
    'recordAttachmentIndexIdentity',
    'markAttachmentUpsertDone',
    'markAttachmentUpsertFailed',
    'getAttachmentProcessingAggregates',
    'deleteBackgroundDeadLetters',
    'getBackgroundProcessingFailures',
    'getProcessingIndexState',
    'upsertProcessingIndexState',
    'deleteProcessingIndexState',
    'recordAttachmentReadingOutcome',
    'getAttachmentReadingError',
    'getAttachmentReadingKeysByLibrary',
    'deleteAttachmentReadingState',
    'getUncachedProcessingCandidates',
    'enqueueBackgroundJob',
    'enqueueBackgroundJobs',
    'restoreIndexCleanup',
    'markIndexCleanupReacquireAttempted',
    'acknowledgeIndexCleanup',
    'promotePendingBackgroundJob',
    'beginFulltextCacheRecovery',
    'deferFulltextCacheRecovery',
    'finishFulltextCacheRecovery',
    'cancelFulltextCacheRecovery',
    'claimNextBackgroundJob',
    'peekBackgroundJobs',
    'completeBackgroundJob',
    'completeBackgroundPreparationJob',
    'failBackgroundJob',
    'rescheduleBackgroundJob',
    'releaseBackgroundJob',
    'hasPendingFulltextUpsert',
    'getPendingFulltextUpsertKeys',
    'getBackgroundQueueStats',
];

describe('BeaverDB local-only schema', () => {
    let conn: MockDBConnection;
    let db: BeaverDB;

    beforeEach(async () => {
        conn = new MockDBConnection();
        db = new BeaverDB(conn);
        await db.initDatabase('0.28.0');
    });

    afterEach(async () => {
        if (conn.getRawDB().isOpen) {
            await conn.closeDatabase();
        }
    });

    it('creates only the exact 8 local tables and no legacy or cloud tables', async () => {
        const raw = conn.getRawDB();
        const tables = raw
            .prepare(
                `SELECT name FROM sqlite_master
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
                 ORDER BY name`,
            )
            .all() as Array<{ name: string }>;

        expect(tables.map((t) => t.name)).toEqual(EXPECTED_LOCAL_TABLES);

        const internalTables = raw
            .prepare(
                `SELECT name FROM sqlite_master
                 WHERE type = 'table' AND name LIKE 'sqlite_%'
                 ORDER BY name`,
            )
            .all() as Array<{ name: string }>;
        expect(internalTables.every((t) => t.name === 'sqlite_sequence')).toBe(true);

        const tableSet = new Set(tables.map((t) => t.name));
        for (const removed of REMOVED_CLOUD_TABLES) {
            expect(tableSet.has(removed)).toBe(false);
        }

        const versions = raw
            .prepare(`SELECT component, version FROM schema_versions ORDER BY component`)
            .all() as Array<{ component: string; version: number }>;
        expect(versions).toEqual([
            { component: 'document_cache', version: DOCUMENT_CACHE_SCHEMA_VERSION },
            { component: 'local_threads', version: LOCAL_THREADS_SCHEMA_VERSION },
        ]);
    });

    it('removes cloud and legacy methods from BeaverDB.prototype while keeping local methods functional', async () => {
        const proto = BeaverDB.prototype as unknown as Record<string, unknown>;
        for (const method of REMOVED_METHODS) {
            expect(proto[method]).toBeUndefined();
        }

        // Core queryAsync with NULL-splicing + executeTransaction
        const txResult = await db.executeTransaction(async () => {
            const rows = await db.queryAsync(
                `SELECT 1 AS ok WHERE ? IS NULL AND ? = 'ok'`,
                [null, 'ok'],
            );
            return rows[0]?.ok;
        });
        expect(txResult).toBe(1);

        // Local thread tables init is idempotent
        await db.initLocalThreadTables();

        // DocumentCache CRUD & stats
        const { metadata } = await db.upsertDocumentCacheMetadata({
            itemId: 10,
            libraryId: 1,
            zoteroKey: 'DOC00001',
            contentKind: 'pdf',
            filePath: '/tmp/doc.pdf',
            fileSignature: { mtime_ms: 100, size_bytes: 512 },
            sourceSizeBytes: 512,
            contentType: 'application/pdf',
            documentMetadata: buildPdfCachedMetadata(2, { '0': '1', '1': '2' }, null),
            errorCode: null,
            extractionSchemaVersion: '5',
            metadataFormatVersion: 1,
        });
        expect((await db.getDocumentCacheMetadataByKey(1, 'DOC00001'))?.id).toBe(metadata.id);
        await db.upsertDocumentCachePayload({
            metadataId: metadata.id,
            itemId: 10,
            libraryId: 1,
            zoteroKey: 'DOC00001',
            payloadKind: 'structured',
            contentKind: 'pdf',
            sourceFilePath: '/tmp/doc.pdf',
            sourceFileSignature: { mtime_ms: 100, size_bytes: 512 },
            sourceSizeBytes: 512,
            payloadPath: '/cache/doc.json.gz',
            payloadSizeBytes: 128,
            payloadSha256: 'abc',
            extractionSource: 'ocr',
            sourceMd5: 'md5-1',
            extractionSchemaVersion: '5',
            cacheFormatVersion: 1,
        });
        expect((await db.getDocumentCachePayload(1, 'DOC00001', 'structured'))?.extractionSource).toBe('ocr');
        expect(await db.getProtectedDocumentCacheStats({ metadata: 1, payload: 1, pdf: '5' })).toEqual({
            bytes: 128,
            incompatible: 0,
        });
        expect(
            await db.getCachedDocumentCount({
                metadata: 1,
                payload: 1,
                pdf: '5',
                epub: '1',
                snapshot: '1',
            }),
        ).toBe(1);

        // External files CRUD
        await db.upsertExternalFile({
            extKey: 'EXT00001',
            filename: 'notes.pdf',
            originalPath: '/tmp/notes.pdf',
            storedPath: '/profile/external-files/EXT00001.pdf',
            contentKind: 'pdf',
            mimeType: 'application/pdf',
            fileSize: 256,
            mtimeMs: 200,
            pageCount: 3,
            sha256: 'sha-ext',
        });
        expect((await db.getExternalFileByKey('EXT00001'))?.filename).toBe('notes.pdf');
        expect(await db.getExternalFileStats()).toEqual({ count: 1, totalBytes: 256 });
        await db.deleteExternalFile('EXT00001');
        expect(await db.getExternalFileByKey('EXT00001')).toBeNull();

        // Table recovery shadow CRUD
        await db.upsertTableShadow({
            libraryId: 1,
            zoteroKey: 'TBL00001',
            version: 1,
            sha256: 'sha-tbl',
            writtenAt: '2026-12-01T00:00:00.000Z',
            payloadPath: '/shadow/1.json.gz',
            payloadSizeBytes: 64,
        });
        expect(await db.getTableShadows(1, 'TBL00001')).toHaveLength(1);
        expect(await db.deleteTableShadows(1, 'TBL00001')).toHaveLength(1);

        // closeDatabase permanently closes the underlying connection
        const closeSpy = vi.spyOn(conn, 'closeDatabase');
        await db.closeDatabase();
        expect(closeSpy).toHaveBeenCalledWith(true);
    });
});
