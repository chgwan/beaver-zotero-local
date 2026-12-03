import {
    isExtractContentKind,
    parseCachedDocumentMetadata,
} from '@beaver/agent-core/extract/document/shared/contentKinds';
import type {
    CachedDocumentMetadata,
    DocumentCachePageLabels,
    ExtractContentKind,
} from '@beaver/agent-core/extract/document/shared/contentKinds';

export type { DocumentCachePageLabels } from '@beaver/agent-core/extract/document/shared/contentKinds';

type PdfCachedDocumentMetadata = Extract<CachedDocumentMetadata, { content_kind: 'pdf' }>;

/**
 * Splice NULL parameters into the SQL text so nothing null is ever bound.
 *
 * Zotero does not bind NULL parameters. `Zotero.DBConnection.parseQueryAndParams`
 * replaces them with a literal NULL in the SQL, locating the placeholder to
 * replace by scanning for `/\s*[=,(]\s*\?/g` and advancing that scan once per
 * parameter. A placeholder in any other position — `IS ?`, `IS NOT ?`,
 * `CASE WHEN ?` — is invisible to the scan, so a single NULL parameter
 * desynchronizes it: the NULL lands on an unrelated placeholder (silently
 * mangling the statement) or the scan runs out and the query throws
 * "Null parameter provided for a query without placeholders".
 *
 * Doing the substitution ourselves, positionally, is exactly equivalent to
 * binding NULL and keeps null-safe `IS ?` guards usable. `undefined` is left
 * alone so Zotero still rejects it as the programming error it is.
 */
export function inlineNullParams(sql: string, params: readonly unknown[]): [string, unknown[]] {
    if (!params.some((param) => param === null)) return [sql, [...params]];

    let out = '';
    const remaining: unknown[] = [];
    let paramIndex = 0;
    let i = 0;
    while (i < sql.length) {
        const char = sql[i];
        // Skip over anything a bare `?` could hide in.
        if (char === "'" || char === '"') {
            let end = i + 1;
            while (end < sql.length) {
                if (sql[end] === char) {
                    if (sql[end + 1] === char) end += 2; // doubled quote escape
                    else break;
                } else end += 1;
            }
            out += sql.slice(i, end + 1);
            i = end + 1;
            continue;
        }
        if (char === '-' && sql[i + 1] === '-') {
            const end = sql.indexOf('\n', i);
            const stop = end === -1 ? sql.length : end;
            out += sql.slice(i, stop);
            i = stop;
            continue;
        }
        if (char === '/' && sql[i + 1] === '*') {
            const end = sql.indexOf('*/', i + 2);
            const stop = end === -1 ? sql.length : end + 2;
            out += sql.slice(i, stop);
            i = stop;
            continue;
        }
        if (char === '?') {
            if (sql[i + 1] !== undefined && /\d/.test(sql[i + 1])) {
                throw new Error(`Numbered SQL placeholders are not supported [QUERY: ${sql}]`);
            }
            const value = params[paramIndex];
            paramIndex += 1;
            if (value === null) out += 'NULL';
            else {
                out += '?';
                remaining.push(value);
            }
            i += 1;
            continue;
        }
        out += char;
        i += 1;
    }
    if (paramIndex !== params.length) {
        throw new Error(
            `Incorrect number of parameters provided for query (${params.length}, expecting ${paramIndex}) [QUERY: ${sql}]`,
        );
    }
    return [out, remaining];
}

export type DocumentCacheExtractionMode = 'structured' | 'markdown';
export type DocumentCachePayloadKind = 'structured' | 'markdown';

/** Authoritative error reason for a cached document; `null` marks a successful extraction. */
export type DocumentCacheErrorCode = 'encrypted' | 'invalid_pdf' | 'no_text_layer';

export interface DocumentCacheFileSignature {
    mtime_ms: number;
    size_bytes: number;
}

export interface DocumentCacheMetadataRecord {
    id: number;
    itemId: number;
    libraryId: number;
    zoteroKey: string;
    contentKind: ExtractContentKind;
    filePath: string;
    fileSignature: DocumentCacheFileSignature;
    sourceSizeBytes: number;
    contentType: string;
    documentMetadata: CachedDocumentMetadata | null;
    pageCount: number | null;
    pageLabels: DocumentCachePageLabels | null;
    /** See `CachedDocumentMetadata.derivedPageLabels`; `undefined` = not known. */
    derivedPageLabels: DocumentCachePageLabels | null | undefined;
    pages: PdfCachedDocumentMetadata['pages'];
    errorCode: DocumentCacheErrorCode | null;
    extractionSchemaVersion: string;
    metadataFormatVersion: number;
    createdAt: string;
    updatedAt: string;
    lastAccessedAt: string | null;
}

export interface DocumentCachePayloadRecord {
    extractionSource?: "native" | "ocr";
    id: number;
    metadataId: number;
    itemId: number;
    libraryId: number;
    zoteroKey: string;
    payloadKind: DocumentCachePayloadKind;
    contentKind: ExtractContentKind;
    sourceFilePath: string;
    sourceFileSignature: DocumentCacheFileSignature;
    sourceSizeBytes: number;
    payloadPath: string;
    payloadSizeBytes: number;
    payloadSha256: string | null;
    /**
     * md5 of the source file bytes a protected OCR payload was prepared from.
     * Lets a renamed or touched file be verified without a processing ledger row.
     */
    sourceMd5?: string | null;
    extractionSchemaVersion: string;
    cacheFormatVersion: number;
    createdAt: string;
    updatedAt: string;
    lastAccessedAt: string | null;
}

export type DocumentCacheMetadataInput = Omit<
    DocumentCacheMetadataRecord,
    | 'id'
    | 'createdAt'
    | 'updatedAt'
    | 'lastAccessedAt'
    | 'documentMetadata'
    | 'pageCount'
    | 'pageLabels'
    | 'derivedPageLabels'
    | 'pages'
> & {
    documentMetadata: CachedDocumentMetadata;
};

export type DocumentCachePayloadInput = Omit<
    DocumentCachePayloadRecord,
    'id' | 'createdAt' | 'updatedAt' | 'lastAccessedAt'
>;

/** Content kinds supported for user-attached external files. */
export type ExternalFileContentKind = 'pdf' | 'epub' | 'text' | 'image';

/**
 * One row in `external_files`: a user-attached file from disk, copied into the
 * Beaver-managed external-files folder at attach time. `extKey` is the
 * 8-character key behind the model-facing `ext-<KEY>` id. `originalPath` is
 * informational and local-only — it is never sent off-device.
 */
export interface ExternalFileRecord {
    extKey: string;
    filename: string;
    originalPath: string | null;
    storedPath: string;
    contentKind: ExternalFileContentKind;
    mimeType: string;
    fileSize: number;
    mtimeMs: number;
    pageCount: number | null;
    /** SHA-256 of the file content (hex). Null when hashing failed at attach time. */
    sha256: string | null;
    createdAt: string;
}

export type ExternalFileInput = Omit<ExternalFileRecord, 'createdAt'>;

const EXTERNAL_FILE_CONTENT_KINDS: ReadonlySet<string> = new Set(['pdf', 'epub', 'text', 'image']);

export function isExternalFileContentKind(value: string): value is ExternalFileContentKind {
    return EXTERNAL_FILE_CONTENT_KINDS.has(value);
}

/**
 * One retained version in `table_recovery_shadow`: what *this device* last
 * wrote to a stored table, kept outside the table's own storage directory so it
 * survives that directory being replaced wholesale by a sync conflict
 * resolution. See `src/services/artifacts/recoveryShadow.ts`.
 */
export interface TableShadowRecord {
    libraryId: number;
    zoteroKey: string;
    version: number;
    /** SHA-256 of the serialised spec this device wrote for that version. */
    sha256: string;
    /** ISO timestamp of the write. */
    writtenAt: string;
    /** Gzipped spec on disk, or null when it was too large to retain. */
    payloadPath: string | null;
    payloadSizeBytes: number;
}

export const DOCUMENT_CACHE_SCHEMA_VERSION = 2;
export const LOCAL_THREADS_SCHEMA_VERSION = 1;

/**
 * Manages the beaver SQLite database using Zotero's DBConnection.
 */
export class BeaverDB {
    private conn: any; // Instance of Zotero.DBConnection

    /**
     * @param dbConnection An initialized Zotero.DBConnection instance for 'beaver'.
     */
    constructor(dbConnection: any) {
        if (!dbConnection) {
            throw new Error("BeaverDB requires a valid Zotero.DBConnection instance.");
        }
        this.conn = dbConnection;
    }

    /**
     * Run `fn` inside a SQLite transaction serialized on the connection.
     * Captures the return value via a local variable so it works uniformly with
     * both `Zotero.DBConnection` and `MockDBConnection`.
     */
    public async executeTransaction<T>(fn: () => Promise<T>): Promise<T> {
        let result!: T;
        await this.conn.executeTransaction(async () => {
            result = await fn();
        });
        return result;
    }

    /**
     * Every BeaverDB query runs through here so NULL parameters are spliced
     * into the SQL rather than bound; see `inlineNullParams` for why Zotero
     * cannot be trusted to do that itself.
     */
    public queryAsync(
        sql: string,
        params: readonly unknown[] = [],
        options?: { onRow?: (row: any) => void },
    ): Promise<any[]> {
        const [preparedSql, preparedParams] = inlineNullParams(sql, params);
        return this.conn.queryAsync(preparedSql, preparedParams, options);
    }

    /**
     * Initialize the database by creating tables if they don't exist.
     * Should be called once after constructing the class.
     */
    public async initDatabase(_pluginVersion: string): Promise<void> {
        await this.queryAsync(`PRAGMA foreign_keys = ON`);

        // Tracks component schema versions (document cache, local threads).
        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS schema_versions (
                component  TEXT PRIMARY KEY,
                version    INTEGER NOT NULL
            );
        `);

        // Compatible cache upgrades preserve prepared text and its source identity.
        if ((await this.getSchemaVersion('document_cache') ?? 0) > DOCUMENT_CACHE_SCHEMA_VERSION) {
            throw new Error('Document cache was written by a newer Beaver version; retained without modification.');
        }
        if (await this.tableExists('document_cache_payloads') || await this.tableExists('document_cache_metadata')) {
            if (!(await this.documentCacheSchemaIsCurrent())) {
                throw new Error('Document cache needs a compatible migration; prepared OCR data has been retained.');
            }
            const columns = await this.getTableColumns('document_cache_payloads');
            if (!columns.has('extraction_source')) {
                await this.conn.executeTransaction(async () => {
                    await this.queryAsync(`ALTER TABLE document_cache_payloads
                        ADD COLUMN extraction_source TEXT NOT NULL DEFAULT 'native'`);
                    if (await this.tableExists('attachment_processing_state')) {
                        await this.queryAsync(`UPDATE document_cache_payloads SET extraction_source = 'ocr'
                            WHERE EXISTS (SELECT 1 FROM attachment_processing_state s
                                WHERE s.library_id = document_cache_payloads.library_id
                                AND s.zotero_key = document_cache_payloads.zotero_key
                                AND s.ocr_status = 'done'
                                AND ((s.file_mtime_ms IS NULL AND s.file_size_bytes IS NULL)
                                    OR (s.file_mtime_ms = document_cache_payloads.source_file_mtime_ms
                                        AND s.file_size_bytes = document_cache_payloads.source_file_size_bytes)))`);
                    }
                });
            }
            // Nullable and ignored by older builds, so the schema version stays put.
            if (!columns.has('source_md5')) {
                await this.queryAsync(`ALTER TABLE document_cache_payloads ADD COLUMN source_md5 TEXT`);
            }
        }
        await this.setSchemaVersion('document_cache', DOCUMENT_CACHE_SCHEMA_VERSION);

        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS document_cache_metadata (
                id                         INTEGER PRIMARY KEY,
                item_id                    INTEGER NOT NULL,
                library_id                 INTEGER NOT NULL,
                zotero_key                 TEXT NOT NULL,
                content_kind               TEXT NOT NULL,
                file_path                  TEXT NOT NULL,
                file_mtime_ms              INTEGER NOT NULL,
                file_size_bytes            INTEGER NOT NULL,
                source_size_bytes          INTEGER NOT NULL,
                content_type               TEXT NOT NULL,
                document_metadata_json     TEXT NOT NULL,
                error_code                 TEXT,
                extraction_schema_version  TEXT NOT NULL,
                metadata_format_version    INTEGER NOT NULL,
                created_at                 TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at                 TEXT NOT NULL DEFAULT (datetime('now')),
                last_accessed_at           TEXT,
                UNIQUE(library_id, zotero_key)
            );
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_dcm_item_id
            ON document_cache_metadata(item_id);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_dcm_library
            ON document_cache_metadata(library_id);
        `);

        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS document_cache_payloads (
                id                         INTEGER PRIMARY KEY,
                metadata_id                INTEGER NOT NULL,
                item_id                    INTEGER NOT NULL,
                library_id                 INTEGER NOT NULL,
                zotero_key                 TEXT NOT NULL,
                payload_kind               TEXT NOT NULL,
                content_kind               TEXT NOT NULL,
                source_file_path           TEXT NOT NULL,
                source_file_mtime_ms       INTEGER NOT NULL,
                source_file_size_bytes     INTEGER NOT NULL,
                source_size_bytes          INTEGER NOT NULL,
                payload_path               TEXT NOT NULL,
                payload_size_bytes         INTEGER NOT NULL,
                payload_sha256             TEXT,
                extraction_source          TEXT NOT NULL DEFAULT 'native',
                source_md5                 TEXT,
                extraction_schema_version  TEXT NOT NULL,
                cache_format_version       INTEGER NOT NULL,
                created_at                 TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at                 TEXT NOT NULL DEFAULT (datetime('now')),
                last_accessed_at           TEXT,
                FOREIGN KEY (metadata_id)
                    REFERENCES document_cache_metadata(id)
                    ON DELETE CASCADE,
                UNIQUE(metadata_id, payload_kind)
            );
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_dcp_metadata_id
            ON document_cache_payloads(metadata_id);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_dcp_item_id
            ON document_cache_payloads(item_id);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_dcp_library
            ON document_cache_payloads(library_id);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_dcp_library_key_payload_kind
            ON document_cache_payloads(library_id, zotero_key, payload_kind);
        `);

        // Orders the size-budget eviction scan (least-recently-used first).
        // Must index the ORDER BY expression itself: a plain last_accessed_at
        // index cannot satisfy COALESCE(last_accessed_at, created_at) and
        // leaves every batch sorting the whole table. The `id` tie-breaker
        // needs no column — it is the rowid, which every index carries.
        await this.queryAsync(`DROP INDEX IF EXISTS idx_dcp_last_accessed`);
        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_dcp_lru
            ON document_cache_payloads(COALESCE(last_accessed_at, created_at));
        `);

        // User-attached external files (registry behind the `ext-<KEY>` ids).
        // One row per attached file; the copy lives in the Beaver-managed
        // external-files folder at stored_path.
        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS external_files (
                ext_key        TEXT PRIMARY KEY,
                filename       TEXT NOT NULL,
                original_path  TEXT,
                stored_path    TEXT NOT NULL,
                content_kind   TEXT NOT NULL CHECK (content_kind IN ('pdf','epub','text','image')),
                mime_type      TEXT NOT NULL,
                file_size      INTEGER NOT NULL,
                mtime_ms       INTEGER NOT NULL,
                page_count     INTEGER,
                sha256         TEXT,
                created_at     TEXT NOT NULL DEFAULT (datetime('now'))
            );
        `);

        // Pre-release tables were created without the sha256 column; add it
        // in place rather than dropping the registry.
        const externalFileColumns: string[] = [];
        await this.queryAsync(`PRAGMA table_info(external_files)`, [], {
            onRow: (row: any) => externalFileColumns.push(row.getResultByIndex(1)),
        });
        if (!externalFileColumns.includes('sha256')) {
            await this.queryAsync(`ALTER TABLE external_files ADD COLUMN sha256 TEXT`);
        }

        // Content-hash lookup for attach-time deduplication (non-unique:
        // dedup is best-effort and concurrent attaches may race).
        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_external_files_sha256
            ON external_files(sha256);
        `);

        // What this device last wrote to each stored table, kept here rather
        // than in the table's storage directory: that directory is what syncs,
        // and a Zotero file-conflict resolution replaces it whole. A row per
        // retained version, newest first by `written_at`; `payload_path` points
        // at the compressed spec so a version lost to a conflict can be restored
        // rather than only reported. See artifacts/recoveryShadow.ts.
        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS table_recovery_shadow (
                id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                library_id          INTEGER NOT NULL,
                zotero_key          TEXT NOT NULL,
                version             INTEGER NOT NULL,
                sha256              TEXT NOT NULL,
                written_at          TEXT NOT NULL,
                payload_path        TEXT,
                payload_size_bytes  INTEGER NOT NULL DEFAULT 0,
                UNIQUE(library_id, zotero_key, version)
            );
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_table_shadow_table
            ON table_recovery_shadow(library_id, zotero_key, written_at DESC);
        `);

        await this.initLocalThreadTables();
    }

    /**
     * Initialize durable local chat history tables (`local_threads`,
     * `local_runs`, `local_thread_items`) and track their schema version.
     */
    public async initLocalThreadTables(): Promise<void> {
        await this.queryAsync(`PRAGMA foreign_keys = ON`);
        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS schema_versions (
                component  TEXT PRIMARY KEY,
                version    INTEGER NOT NULL
            );
        `);

        const recordedVersion = await this.getSchemaVersion('local_threads');
        if (recordedVersion !== null && recordedVersion > LOCAL_THREADS_SCHEMA_VERSION) {
            throw new Error(
                'Local chat history schema was written by a newer Beaver version; retained without modification.',
            );
        }

        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS local_threads (
                id              TEXT PRIMARY KEY,
                name            TEXT NOT NULL DEFAULT '',
                starred         INTEGER NOT NULL DEFAULT 0,
                created_at      TEXT NOT NULL,
                updated_at      TEXT NOT NULL,
                zotero_user_id  TEXT,
                zotero_local_id TEXT,
                agent_name      TEXT
            );
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_local_threads_updated
            ON local_threads(updated_at DESC, id DESC);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_local_threads_starred_updated
            ON local_threads(starred, updated_at DESC);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_local_threads_instance
            ON local_threads(zotero_user_id, zotero_local_id);
        `);

        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS local_runs (
                id           TEXT PRIMARY KEY,
                thread_id    TEXT NOT NULL,
                seq          INTEGER NOT NULL,
                status       TEXT NOT NULL,
                run_json     TEXT NOT NULL,
                created_at   TEXT NOT NULL,
                completed_at TEXT,
                FOREIGN KEY (thread_id) REFERENCES local_threads(id) ON DELETE CASCADE
            );
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_local_runs_thread_seq
            ON local_runs(thread_id, seq);
        `);

        await this.queryAsync(`
            CREATE TABLE IF NOT EXISTS local_thread_items (
                thread_id   TEXT NOT NULL,
                run_id      TEXT NOT NULL,
                library_id  INTEGER NOT NULL,
                library_ref TEXT,
                item_key    TEXT NOT NULL,
                match_type  TEXT NOT NULL CHECK (match_type IN ('user_attachment', 'citation')),
                FOREIGN KEY (thread_id) REFERENCES local_threads(id) ON DELETE CASCADE,
                FOREIGN KEY (run_id) REFERENCES local_runs(id) ON DELETE CASCADE
            );
        `);

        await this.queryAsync(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_local_thread_items_unique
            ON local_thread_items(thread_id, run_id, library_id, COALESCE(library_ref, ''), item_key, match_type);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_local_thread_items_lookup_id
            ON local_thread_items(library_id, item_key, thread_id);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_local_thread_items_lookup_ref
            ON local_thread_items(library_ref, item_key, thread_id);
        `);

        await this.queryAsync(`
            CREATE INDEX IF NOT EXISTS idx_local_thread_items_run
            ON local_thread_items(run_id);
        `);

        await this.setSchemaVersion('local_threads', LOCAL_THREADS_SCHEMA_VERSION);
    }

    /**
     * Close the database connection permanently.
     *
     * Every caller is a teardown path, and each plugin instance opens its own
     * connection. A non-permanent close lets `Zotero.DBConnection` reopen on
     * the next query, and it keeps the connection's idle observer (backup +
     * vacuum) registered with the app. After a plugin reload or a quit, a late
     * query or an idle callback would then reopen a connection nothing closes,
     * and Sqlite.sys.mjs blocks app shutdown waiting for it.
     */
    public async closeDatabase(): Promise<void> {
        await this.conn.closeDatabase(true);
    }

    /** Capture the mutation's own result before listeners or other writes can run. */
    private async executeChangedRow(sql: string, params: readonly unknown[] = []): Promise<boolean> {
        let changed = false;
        await this.queryAsync(`${sql} RETURNING 1`, params, {
            onRow: () => { changed = true; },
        });
        return changed;
    }

    // =============================================
    // Document Cache Methods
    // =============================================

    private static normalizeDocumentCacheContentKind(value: unknown): ExtractContentKind {
        return typeof value === 'string' && isExtractContentKind(value)
            ? value
            : 'snapshot';
    }

    private static rowToDocumentCacheMetadataRecord(row: any): DocumentCacheMetadataRecord {
        const contentKind = BeaverDB.normalizeDocumentCacheContentKind(row.content_kind);
        const documentMetadata = parseCachedDocumentMetadata(
            row.content_kind,
            row.document_metadata_json,
        );
        const pdfMetadata = documentMetadata?.content_kind === 'pdf'
            ? documentMetadata
            : null;
        return {
            id: row.id,
            itemId: row.item_id,
            libraryId: row.library_id,
            zoteroKey: row.zotero_key,
            contentKind,
            filePath: row.file_path,
            fileSignature: {
                mtime_ms: row.file_mtime_ms,
                size_bytes: row.file_size_bytes,
            },
            sourceSizeBytes: row.source_size_bytes,
            contentType: row.content_type,
            documentMetadata,
            pageCount: pdfMetadata?.pageCount ?? null,
            pageLabels: pdfMetadata?.pageLabels ?? null,
            derivedPageLabels: pdfMetadata?.derivedPageLabels,
            pages: pdfMetadata?.pages ?? null,
            errorCode: row.error_code ?? null,
            extractionSchemaVersion: row.extraction_schema_version,
            metadataFormatVersion: row.metadata_format_version,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            lastAccessedAt: row.last_accessed_at ?? null,
        };
    }

    private static rowToDocumentCachePayloadRecord(row: any): DocumentCachePayloadRecord {
        return {
            id: row.id,
            metadataId: row.metadata_id,
            itemId: row.item_id,
            libraryId: row.library_id,
            zoteroKey: row.zotero_key,
            payloadKind: row.payload_kind,
            contentKind: BeaverDB.normalizeDocumentCacheContentKind(row.content_kind),
            sourceFilePath: row.source_file_path,
            sourceFileSignature: {
                mtime_ms: row.source_file_mtime_ms,
                size_bytes: row.source_file_size_bytes,
            },
            sourceSizeBytes: row.source_size_bytes,
            payloadPath: row.payload_path,
            payloadSizeBytes: row.payload_size_bytes,
            payloadSha256: row.payload_sha256 ?? null,
            extractionSource: row.extraction_source === "ocr" ? "ocr" : "native",
            sourceMd5: row.source_md5 ?? null,
            extractionSchemaVersion: row.extraction_schema_version,
            cacheFormatVersion: row.cache_format_version,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            lastAccessedAt: row.last_accessed_at ?? null,
        };
    }

    /** Read the recorded schema version for a disposable table group; null if unset. */
    private async getSchemaVersion(component: string): Promise<number | null> {
        let version: number | null = null;
        await this.queryAsync(
            `SELECT version FROM schema_versions WHERE component = ?`,
            [component],
            { onRow: (row: any) => { version = row.getResultByIndex(0); } },
        );
        return version;
    }

    /** Record the schema version for a disposable table group. */
    private async setSchemaVersion(component: string, version: number): Promise<void> {
        await this.queryAsync(
            `INSERT INTO schema_versions (component, version) VALUES (?, ?)
             ON CONFLICT(component) DO UPDATE SET version = excluded.version`,
            [component, version],
        );
    }

    /** Check for a SQLite table by name. */
    private async tableExists(tableName: string): Promise<boolean> {
        let exists = false;
        await this.queryAsync(
            `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`,
            [tableName],
            { onRow: () => { exists = true; } },
        );
        return exists;
    }

    /** Verify unversioned document-cache tables already match the current shape. */
    private async documentCacheSchemaIsCurrent(): Promise<boolean> {
        if (
            !(await this.tableExists('document_cache_metadata'))
            || !(await this.tableExists('document_cache_payloads'))
        ) {
            return false;
        }

        const metadataColumns = await this.getTableColumns('document_cache_metadata');
        const requiredMetadataColumns = [
            'id',
            'item_id',
            'library_id',
            'zotero_key',
            'content_kind',
            'file_path',
            'file_mtime_ms',
            'file_size_bytes',
            'source_size_bytes',
            'content_type',
            'document_metadata_json',
            'error_code',
            'extraction_schema_version',
            'metadata_format_version',
            'created_at',
            'updated_at',
            'last_accessed_at',
        ];
        if (requiredMetadataColumns.some((col) => !metadataColumns.has(col))) {
            return false;
        }
        const legacyMetadataColumns = [
            'page_count',
            'page_labels_json',
            'pages_json',
            'status',
            'has_text_layer',
            'needs_ocr',
            'is_encrypted',
            'is_invalid',
        ];
        if (legacyMetadataColumns.some((col) => metadataColumns.has(col))) {
            return false;
        }

        const payloadColumns = await this.getTableColumns('document_cache_payloads');
        const requiredPayloadColumns = [
            'id',
            'metadata_id',
            'item_id',
            'library_id',
            'zotero_key',
            'payload_kind',
            'content_kind',
            'source_file_path',
            'source_file_mtime_ms',
            'source_file_size_bytes',
            'source_size_bytes',
            'payload_path',
            'payload_size_bytes',
            'payload_sha256',
            'extraction_schema_version',
            'cache_format_version',
            'created_at',
            'updated_at',
            'last_accessed_at',
        ];
        if (requiredPayloadColumns.some((col) => !payloadColumns.has(col))) {
            return false;
        }

        return !payloadColumns.has('mode');
    }

    /** Read SQLite table column names. */
    private async getTableColumns(tableName: string): Promise<Set<string>> {
        const columns = new Set<string>();
        const escapedName = tableName.replace(/'/g, `''`);
        await this.queryAsync(
            `SELECT name FROM pragma_table_info('${escapedName}')`,
            [],
            { onRow: (row: any) => columns.add(row.getResultByIndex(0)) },
        );
        return columns;
    }

    private async selectDocumentCacheMetadata(sql: string, params: any[] = []): Promise<DocumentCacheMetadataRecord[]> {
        const rows: any[] = [];
        await this.queryAsync(sql, params, {
            onRow: (row: any) => {
                // These indices must match the SELECT column order above.
                rows.push({
                    id: row.getResultByIndex(0),
                    item_id: row.getResultByIndex(1),
                    library_id: row.getResultByIndex(2),
                    zotero_key: row.getResultByIndex(3),
                    content_kind: row.getResultByIndex(4),
                    file_path: row.getResultByIndex(5),
                    file_mtime_ms: row.getResultByIndex(6),
                    file_size_bytes: row.getResultByIndex(7),
                    source_size_bytes: row.getResultByIndex(8),
                    content_type: row.getResultByIndex(9),
                    document_metadata_json: row.getResultByIndex(10),
                    error_code: row.getResultByIndex(11),
                    extraction_schema_version: row.getResultByIndex(12),
                    metadata_format_version: row.getResultByIndex(13),
                    created_at: row.getResultByIndex(14),
                    updated_at: row.getResultByIndex(15),
                    last_accessed_at: row.getResultByIndex(16),
                });
            },
        });
        return rows.map((row) => BeaverDB.rowToDocumentCacheMetadataRecord(row));
    }

    private async selectDocumentCachePayloads(sql: string, params: any[] = []): Promise<DocumentCachePayloadRecord[]> {
        const rows: any[] = [];
        await this.queryAsync(sql, params, {
            onRow: (row: any) => {
                // These indices must match the SELECT column order above.
                rows.push({
                    id: row.getResultByIndex(0),
                    metadata_id: row.getResultByIndex(1),
                    item_id: row.getResultByIndex(2),
                    library_id: row.getResultByIndex(3),
                    zotero_key: row.getResultByIndex(4),
                    payload_kind: row.getResultByIndex(5),
                    content_kind: row.getResultByIndex(6),
                    source_file_path: row.getResultByIndex(7),
                    source_file_mtime_ms: row.getResultByIndex(8),
                    source_file_size_bytes: row.getResultByIndex(9),
                    source_size_bytes: row.getResultByIndex(10),
                    payload_path: row.getResultByIndex(11),
                    payload_size_bytes: row.getResultByIndex(12),
                    payload_sha256: row.getResultByIndex(13),
                    extraction_schema_version: row.getResultByIndex(14),
                    cache_format_version: row.getResultByIndex(15),
                    created_at: row.getResultByIndex(16),
                    updated_at: row.getResultByIndex(17),
                    last_accessed_at: row.getResultByIndex(18),
                    extraction_source: row.getResultByIndex(19),
                    source_md5: row.getResultByIndex(20),
                });
            },
        });
        return rows.map((row) => BeaverDB.rowToDocumentCachePayloadRecord(row));
    }

    private static documentCacheMetadataSelect(): string {
        return `SELECT id, item_id, library_id, zotero_key, content_kind,
                       file_path, file_mtime_ms, file_size_bytes,
                       source_size_bytes, content_type, document_metadata_json, error_code,
                       extraction_schema_version, metadata_format_version,
                       created_at, updated_at, last_accessed_at
                FROM document_cache_metadata`;
    }

    private static documentCachePayloadSelect(): string {
        return `SELECT id, metadata_id, item_id, library_id, zotero_key, payload_kind,
                       content_kind, source_file_path, source_file_mtime_ms, source_file_size_bytes,
                       source_size_bytes, payload_path, payload_size_bytes,
                       payload_sha256, extraction_schema_version, cache_format_version,
                       created_at, updated_at, last_accessed_at, extraction_source, source_md5
                FROM document_cache_payloads`;
    }

    private static documentMetadataSourceChanged(
        existing: DocumentCacheMetadataRecord,
        incoming: DocumentCacheMetadataInput,
    ): boolean {
        return existing.filePath !== incoming.filePath
            || existing.fileSignature.mtime_ms !== incoming.fileSignature.mtime_ms
            || existing.fileSignature.size_bytes !== incoming.fileSignature.size_bytes
            || existing.sourceSizeBytes !== incoming.sourceSizeBytes
            || existing.extractionSchemaVersion !== incoming.extractionSchemaVersion
            || existing.metadataFormatVersion !== incoming.metadataFormatVersion;
    }

    private static documentCacheMetadataMatches(
        current: DocumentCacheMetadataRecord,
        inspected: DocumentCacheMetadataRecord,
    ): boolean {
        return current.id === inspected.id
            && current.itemId === inspected.itemId
            && current.libraryId === inspected.libraryId
            && current.zoteroKey === inspected.zoteroKey
            && current.filePath === inspected.filePath
            && current.fileSignature.mtime_ms === inspected.fileSignature.mtime_ms
            && current.fileSignature.size_bytes === inspected.fileSignature.size_bytes
            && current.sourceSizeBytes === inspected.sourceSizeBytes
            && current.contentType === inspected.contentType
            && current.contentKind === inspected.contentKind
            && JSON.stringify(current.documentMetadata) === JSON.stringify(inspected.documentMetadata)
            && current.errorCode === inspected.errorCode
            && current.extractionSchemaVersion === inspected.extractionSchemaVersion
            && current.metadataFormatVersion === inspected.metadataFormatVersion;
    }

    /** Insert or update document-cache metadata by library/key. */
    public async upsertDocumentCacheMetadata(
        record: DocumentCacheMetadataInput,
    ): Promise<{ metadata: DocumentCacheMetadataRecord; deletedPayloads: DocumentCachePayloadRecord[] }> {
        let deletedPayloads: DocumentCachePayloadRecord[] = [];
        await this.conn.executeTransaction(async () => {
            const existing = await this.getDocumentCacheMetadataByKey(record.libraryId, record.zoteroKey);
            if (existing && BeaverDB.documentMetadataSourceChanged(existing, record)) {
                deletedPayloads = await this.getDocumentCachePayloadsForMetadata(existing.id);
                await this.deleteDocumentCachePayloadRowsForMetadata(existing.id);
            }
            await this.queryAsync(
                `INSERT INTO document_cache_metadata
                    (item_id, library_id, zotero_key, content_kind, file_path, file_mtime_ms,
                     file_size_bytes, source_size_bytes, content_type, document_metadata_json, error_code,
                     extraction_schema_version, metadata_format_version, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                 ON CONFLICT(library_id, zotero_key) DO UPDATE SET
                    item_id = excluded.item_id,
                    content_kind = excluded.content_kind,
                    file_path = excluded.file_path,
                    file_mtime_ms = excluded.file_mtime_ms,
                    file_size_bytes = excluded.file_size_bytes,
                    source_size_bytes = excluded.source_size_bytes,
                    content_type = excluded.content_type,
                    document_metadata_json = excluded.document_metadata_json,
                    error_code = excluded.error_code,
                    extraction_schema_version = excluded.extraction_schema_version,
                    metadata_format_version = excluded.metadata_format_version,
                    updated_at = datetime('now')`,
                [
                    record.itemId,
                    record.libraryId,
                    record.zoteroKey,
                    record.contentKind,
                    record.filePath,
                    record.fileSignature.mtime_ms,
                    record.fileSignature.size_bytes,
                    record.sourceSizeBytes,
                    record.contentType,
                    JSON.stringify(record.documentMetadata),
                    record.errorCode,
                    record.extractionSchemaVersion,
                    record.metadataFormatVersion,
                ],
            );
        });
        const metadata = await this.getDocumentCacheMetadataByKey(record.libraryId, record.zoteroKey);
        if (!metadata) {
            throw new Error('Document cache metadata upsert failed');
        }
        return { metadata, deletedPayloads };
    }

    /** Get document-cache metadata by library/key. */
    public async getDocumentCacheMetadataByKey(
        libraryId: number,
        zoteroKey: string,
    ): Promise<DocumentCacheMetadataRecord | null> {
        const rows = await this.selectDocumentCacheMetadata(
            `${BeaverDB.documentCacheMetadataSelect()} WHERE library_id = ? AND zotero_key = ?`,
            [libraryId, zoteroKey],
        );
        return rows[0] ?? null;
    }

    /** Get document-cache metadata by primary key. */
    public async getDocumentCacheMetadataById(id: number): Promise<DocumentCacheMetadataRecord | null> {
        const rows = await this.selectDocumentCacheMetadata(
            `${BeaverDB.documentCacheMetadataSelect()} WHERE id = ?`,
            [id],
        );
        return rows[0] ?? null;
    }

    /** Get all document-cache metadata rows. */
    public async getAllDocumentCacheMetadata(): Promise<DocumentCacheMetadataRecord[]> {
        return this.selectDocumentCacheMetadata(
            `${BeaverDB.documentCacheMetadataSelect()} ORDER BY library_id, zotero_key`,
        );
    }

    /** Delete one metadata row and return its payload rows for file cleanup. */
    public async deleteDocumentCacheMetadata(
        libraryId: number,
        zoteroKey: string,
    ): Promise<DocumentCachePayloadRecord[]> {
        const metadata = await this.getDocumentCacheMetadataByKey(libraryId, zoteroKey);
        if (!metadata) return [];
        const payloads = await this.getDocumentCachePayloadsForMetadata(metadata.id);
        await this.queryAsync(
            `DELETE FROM document_cache_metadata WHERE library_id = ? AND zotero_key = ?`,
            [libraryId, zoteroKey],
        );
        return payloads;
    }

    /**
     * Point one attachment's cache metadata and payloads at a new path/mtime.
     * Only rows that still record the `from` location are changed.
     */
    public async relocateDocumentCacheSource(
        libraryId: number,
        zoteroKey: string,
        from: { filePath: string; mtimeMs: number; sizeBytes: number },
        to: { filePath: string; mtimeMs: number },
    ): Promise<boolean> {
        let relocated = false;
        await this.conn.executeTransaction(async () => {
            const metadata = await this.getDocumentCacheMetadataByKey(libraryId, zoteroKey);
            if (!metadata || metadata.filePath !== from.filePath
                || metadata.fileSignature.mtime_ms !== from.mtimeMs
                || metadata.fileSignature.size_bytes !== from.sizeBytes) return;
            await this.queryAsync(
                `UPDATE document_cache_payloads SET source_file_path = ?, source_file_mtime_ms = ?
                 WHERE metadata_id = ? AND source_file_path = ?
                   AND source_file_mtime_ms = ? AND source_file_size_bytes = ?`,
                [to.filePath, to.mtimeMs, metadata.id, from.filePath, from.mtimeMs, from.sizeBytes],
            );
            relocated = await this.executeChangedRow(
                `UPDATE document_cache_metadata SET file_path = ?, file_mtime_ms = ?
                 WHERE id = ?`,
                [to.filePath, to.mtimeMs, metadata.id],
            );
        });
        return relocated;
    }

    /** Delete a metadata row only if it still matches the inspected record. */
    public async deleteDocumentCacheMetadataIfUnchanged(
        metadata: DocumentCacheMetadataRecord,
    ): Promise<DocumentCachePayloadRecord[] | null> {
        let deletedPayloads: DocumentCachePayloadRecord[] | null = null;
        await this.conn.executeTransaction(async () => {
            const current = await this.getDocumentCacheMetadataById(metadata.id);
            if (!current) {
                deletedPayloads = [];
                return;
            }
            if (!BeaverDB.documentCacheMetadataMatches(current, metadata)) {
                deletedPayloads = null;
                return;
            }

            deletedPayloads = await this.getDocumentCachePayloadsForMetadata(metadata.id);
            await this.queryAsync(
                `DELETE FROM document_cache_metadata WHERE id = ?`,
                [metadata.id],
            );
        });
        return deletedPayloads;
    }

    /**
     * Replace a row's document metadata when the row is still exactly the one
     * inspected. Leaves `updated_at` alone: the content is unchanged, only a
     * field the row was written without is filled in. Returns whether it wrote.
     */
    public async updateDocumentCacheDocumentMetadataIfUnchanged(
        metadata: DocumentCacheMetadataRecord,
        documentMetadata: CachedDocumentMetadata,
    ): Promise<boolean> {
        let updated = false;
        await this.conn.executeTransaction(async () => {
            const current = await this.getDocumentCacheMetadataById(metadata.id);
            if (!current || !BeaverDB.documentCacheMetadataMatches(current, metadata)) return;
            await this.queryAsync(
                `UPDATE document_cache_metadata SET document_metadata_json = ? WHERE id = ?`,
                [JSON.stringify(documentMetadata), metadata.id],
            );
            updated = true;
        });
        return updated;
    }

    /** Delete metadata rows for a library and return payload rows for file cleanup. */
    public async deleteDocumentCacheMetadataByLibrary(libraryId: number): Promise<DocumentCachePayloadRecord[]> {
        const payloads = await this.selectDocumentCachePayloads(
            `${BeaverDB.documentCachePayloadSelect()} WHERE library_id = ?`,
            [libraryId],
        );
        await this.queryAsync(
            `DELETE FROM document_cache_metadata WHERE library_id = ?`,
            [libraryId],
        );
        return payloads;
    }

    /**
     * Delete a library's cached content except OCR payloads and their metadata,
     * returning the deleted payload rows for file cleanup.
     */
    public async deleteUnprotectedDocumentCacheByLibrary(libraryId: number): Promise<DocumentCachePayloadRecord[]> {
        let payloads: DocumentCachePayloadRecord[] = [];
        await this.conn.executeTransaction(async () => {
            payloads = await this.selectDocumentCachePayloads(
                `${BeaverDB.documentCachePayloadSelect()} WHERE library_id = ? AND extraction_source != 'ocr'`,
                [libraryId],
            );
            await this.queryAsync(
                `DELETE FROM document_cache_payloads WHERE library_id = ? AND extraction_source != 'ocr'`,
                [libraryId],
            );
            await this.queryAsync(
                `DELETE FROM document_cache_metadata WHERE library_id = ? AND id NOT IN
                    (SELECT metadata_id FROM document_cache_payloads WHERE extraction_source = 'ocr')`,
                [libraryId],
            );
        });
        return payloads;
    }

    /** Insert or update a document-cache payload by metadata/payload kind. */
    public async upsertDocumentCachePayload(record: DocumentCachePayloadInput): Promise<DocumentCachePayloadRecord> {
        await this.queryAsync(
            `INSERT INTO document_cache_payloads
                (metadata_id, item_id, library_id, zotero_key, payload_kind, content_kind,
                 source_file_path, source_file_mtime_ms, source_file_size_bytes,
                 source_size_bytes, payload_path, payload_size_bytes, payload_sha256,
                 extraction_schema_version, cache_format_version, extraction_source, source_md5, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(metadata_id, payload_kind) DO UPDATE SET
                metadata_id = excluded.metadata_id,
                item_id = excluded.item_id,
                library_id = excluded.library_id,
                zotero_key = excluded.zotero_key,
                content_kind = excluded.content_kind,
                source_file_path = excluded.source_file_path,
                source_file_mtime_ms = excluded.source_file_mtime_ms,
                source_file_size_bytes = excluded.source_file_size_bytes,
                source_size_bytes = excluded.source_size_bytes,
                payload_path = excluded.payload_path,
                payload_size_bytes = excluded.payload_size_bytes,
                payload_sha256 = excluded.payload_sha256,
                extraction_schema_version = excluded.extraction_schema_version,
                cache_format_version = excluded.cache_format_version,
                extraction_source = excluded.extraction_source,
                source_md5 = excluded.source_md5,
                updated_at = datetime('now')`,
            [
                record.metadataId,
                record.itemId,
                record.libraryId,
                record.zoteroKey,
                record.payloadKind,
                record.contentKind,
                record.sourceFilePath,
                record.sourceFileSignature.mtime_ms,
                record.sourceFileSignature.size_bytes,
                record.sourceSizeBytes,
                record.payloadPath,
                record.payloadSizeBytes,
                record.payloadSha256,
                record.extractionSchemaVersion,
                record.cacheFormatVersion,
                record.extractionSource ?? "native",
                record.sourceMd5 ?? null,
            ],
        );
        const payload = await this.getDocumentCachePayload(record.libraryId, record.zoteroKey, record.payloadKind);
        if (!payload) {
            throw new Error('Document cache payload upsert failed');
        }
        return payload;
    }

    /** Get a payload row by library/key/payload kind. */
    public async getDocumentCachePayload(
        libraryId: number,
        zoteroKey: string,
        payloadKind: DocumentCachePayloadKind,
    ): Promise<DocumentCachePayloadRecord | null> {
        const rows = await this.selectDocumentCachePayloads(
            `${BeaverDB.documentCachePayloadSelect()} WHERE library_id = ? AND zotero_key = ? AND payload_kind = ?`,
            [libraryId, zoteroKey, payloadKind],
        );
        return rows[0] ?? null;
    }

    /** Get a payload row by primary key. */
    public async getDocumentCachePayloadById(id: number): Promise<DocumentCachePayloadRecord | null> {
        const rows = await this.selectDocumentCachePayloads(
            `${BeaverDB.documentCachePayloadSelect()} WHERE id = ?`,
            [id],
        );
        return rows[0] ?? null;
    }

    /** Get payload rows for one metadata row. */
    public async getDocumentCachePayloadsForMetadata(metadataId: number): Promise<DocumentCachePayloadRecord[]> {
        return this.selectDocumentCachePayloads(
            `${BeaverDB.documentCachePayloadSelect()} WHERE metadata_id = ?`,
            [metadataId],
        );
    }

    /** Get all payload rows. */
    public async getAllDocumentCachePayloads(): Promise<DocumentCachePayloadRecord[]> {
        return this.selectDocumentCachePayloads(
            `${BeaverDB.documentCachePayloadSelect()} ORDER BY library_id, zotero_key, payload_kind`,
        );
    }

    /** Total compressed size of every cached payload, in bytes. */
    public async getDocumentCachePayloadTotalBytes(): Promise<number> {
        const rows: number[] = [];
        await this.queryAsync(
            `SELECT COALESCE(SUM(payload_size_bytes), 0) FROM document_cache_payloads`,
            [],
            { onRow: (row: any) => rows.push(Number(row.getResultByIndex(0))) },
        );
        return rows[0] ?? 0;
    }

    public async getProtectedDocumentCacheStats(versions: { metadata: number; payload: number; pdf: string | null }): Promise<{ bytes: number; incompatible: number }> {
        const stats = { bytes: 0, incompatible: 0 };
        await this.queryAsync(`SELECT COALESCE(SUM(p.payload_size_bytes), 0),
            COUNT(DISTINCT CASE WHEN p.cache_format_version != ? OR p.extraction_schema_version != ?
                OR m.metadata_format_version != ? OR m.extraction_schema_version != ?
                THEN m.id END)
            FROM document_cache_payloads p JOIN document_cache_metadata m ON m.id = p.metadata_id
            WHERE p.extraction_source = 'ocr'`,
        [versions.payload, versions.pdf, versions.metadata, versions.pdf], {
            onRow: (row: any) => {
                stats.bytes = Number(row.getResultByIndex(0));
                stats.incompatible = Number(row.getResultByIndex(1));
            },
        });
        return stats;
    }

    /** Attachment keys in one library whose retained OCR preparation is incompatible. */
    public async getIncompatibleProtectedDocumentKeys(
        libraryId: number,
        versions: { metadata: number; payload: number; pdf: string | null },
    ): Promise<string[]> {
        const keys: string[] = [];
        await this.queryAsync(`SELECT DISTINCT m.zotero_key
            FROM document_cache_payloads p JOIN document_cache_metadata m ON m.id = p.metadata_id
            WHERE p.extraction_source = 'ocr' AND m.library_id = ? AND m.content_kind = 'pdf'
                AND (p.cache_format_version != ? OR p.extraction_schema_version != ?
                    OR m.metadata_format_version != ? OR m.extraction_schema_version != ?)
            ORDER BY m.zotero_key`,
        [libraryId, versions.payload, versions.pdf, versions.metadata, versions.pdf], {
            onRow: (row: any) => keys.push(row.getResultByIndex(0)),
        });
        return keys;
    }

    /**
     * Get one batch of least-recently-used payload rows, oldest first.
     *
     * A never-read payload falls back to `created_at` rather than sorting
     * first: during a backlog sweep it is the newest thing in the cache and is
     * usually the one still awaiting an index upsert.
     *
     * `offset` lets a caller walk past rows it already examined and chose to
     * keep. The order is fully deterministic (`id` breaks ties), so a caller
     * that deletes some rows and skips `n` others can pass `offset = n` to
     * reach unexamined rows in the next batch.
     */
    public async getDocumentCachePayloadsForEviction(
        limit: number,
        offset = 0,
    ): Promise<DocumentCachePayloadRecord[]> {
        return this.selectDocumentCachePayloads(
            `${BeaverDB.documentCachePayloadSelect()}
             ORDER BY COALESCE(last_accessed_at, created_at) ASC, id ASC
             LIMIT ? OFFSET ?`,
            [Math.max(1, Math.floor(limit)), Math.max(0, Math.floor(offset))],
        );
    }

    private async deleteDocumentCachePayloadRowsForMetadata(metadataId: number): Promise<void> {
        await this.queryAsync(
            `DELETE FROM document_cache_payloads WHERE metadata_id = ?`,
            [metadataId],
        );
    }

    /** Delete a payload row and return it for file cleanup. */
    public async deleteDocumentCachePayload(
        libraryId: number,
        zoteroKey: string,
        payloadKind: DocumentCachePayloadKind,
    ): Promise<DocumentCachePayloadRecord | null> {
        const payload = await this.getDocumentCachePayload(libraryId, zoteroKey, payloadKind);
        if (!payload) return null;
        await this.queryAsync(
            `DELETE FROM document_cache_payloads WHERE id = ?`,
            [payload.id],
        );
        return payload;
    }

    /** Delete a payload row only if it still matches the inspected record. */
    public async deleteDocumentCachePayloadIfUnchanged(
        payload: DocumentCachePayloadRecord,
    ): Promise<DocumentCachePayloadRecord | null> {
        await this.queryAsync(
            `DELETE FROM document_cache_payloads
             WHERE id = ?
               AND metadata_id = ?
               AND item_id = ?
               AND library_id = ?
               AND zotero_key = ?
               AND payload_kind = ?
               AND content_kind = ?
               AND source_file_path = ?
               AND source_file_mtime_ms = ?
               AND source_file_size_bytes = ?
               AND source_size_bytes = ?
               AND payload_path = ?
               AND payload_size_bytes = ?
               AND COALESCE(payload_sha256, '') = COALESCE(?, '')
               AND extraction_schema_version = ?
               AND cache_format_version = ?
               AND extraction_source = ?`,
            [
                payload.id,
                payload.metadataId,
                payload.itemId,
                payload.libraryId,
                payload.zoteroKey,
                payload.payloadKind,
                payload.contentKind,
                payload.sourceFilePath,
                payload.sourceFileSignature.mtime_ms,
                payload.sourceFileSignature.size_bytes,
                payload.sourceSizeBytes,
                payload.payloadPath,
                payload.payloadSizeBytes,
                payload.payloadSha256,
                payload.extractionSchemaVersion,
                payload.cacheFormatVersion,
                payload.extractionSource ?? "native",
            ],
        );

        const current = await this.getDocumentCachePayloadById(payload.id);
        if (current && (
            current.metadataId !== payload.metadataId
            || current.itemId !== payload.itemId
            || current.libraryId !== payload.libraryId
            || current.zoteroKey !== payload.zoteroKey
            || current.payloadKind !== payload.payloadKind
            || current.contentKind !== payload.contentKind
            || current.sourceFilePath !== payload.sourceFilePath
            || current.sourceFileSignature.mtime_ms !== payload.sourceFileSignature.mtime_ms
            || current.sourceFileSignature.size_bytes !== payload.sourceFileSignature.size_bytes
            || current.sourceSizeBytes !== payload.sourceSizeBytes
            || current.payloadPath !== payload.payloadPath
            || current.payloadSizeBytes !== payload.payloadSizeBytes
            || current.payloadSha256 !== payload.payloadSha256
            || current.extractionSchemaVersion !== payload.extractionSchemaVersion
            || current.cacheFormatVersion !== payload.cacheFormatVersion
        )) {
            return null;
        }
        return current ? null : payload;
    }

    /** Delete payload rows for one metadata row and return them for file cleanup. */
    public async deleteDocumentCachePayloadsForMetadata(metadataId: number): Promise<DocumentCachePayloadRecord[]> {
        const payloads = await this.getDocumentCachePayloadsForMetadata(metadataId);
        await this.deleteDocumentCachePayloadRowsForMetadata(metadataId);
        return payloads;
    }

    /** Delete all payload rows for a library and return them for file cleanup. */
    public async deleteDocumentCachePayloadsByLibrary(libraryId: number): Promise<DocumentCachePayloadRecord[]> {
        const payloads = await this.selectDocumentCachePayloads(
            `${BeaverDB.documentCachePayloadSelect()} WHERE library_id = ?`,
            [libraryId],
        );
        await this.queryAsync(
            `DELETE FROM document_cache_payloads WHERE library_id = ?`,
            [libraryId],
        );
        return payloads;
    }

    /** Mark a metadata row as accessed. */
    public async touchDocumentCacheMetadata(id: number): Promise<void> {
        await this.queryAsync(
            `UPDATE document_cache_metadata SET last_accessed_at = datetime('now') WHERE id = ?`,
            [id],
        );
    }

    /** Mark a payload row as accessed. */
    public async touchDocumentCachePayload(id: number): Promise<void> {
        await this.queryAsync(
            `UPDATE document_cache_payloads SET last_accessed_at = datetime('now') WHERE id = ?`,
            [id],
        );
    }

    /** Count document-cache metadata rows. */
    public async getDocumentCacheMetadataCount(libraryId?: number): Promise<number> {
        const rows: Array<{ count: number }> = [];
        const sql = libraryId == null
            ? `SELECT COUNT(*) FROM document_cache_metadata`
            : `SELECT COUNT(*) FROM document_cache_metadata WHERE library_id = ?`;
        await this.queryAsync(sql, libraryId == null ? [] : [libraryId], {
            onRow: (row: any) => rows.push({ count: row.getResultByIndex(0) }),
        });
        return rows[0]?.count ?? 0;
    }

    /** Count registered, compatible documents without probing source or payload files. */
    public async getCachedDocumentCount(versions: {
        metadata: number;
        payload: number;
        pdf: string | null;
        epub: string | null;
        snapshot: string | null;
    }): Promise<number> {
        let count = 0;
        await this.queryAsync(
            `SELECT COUNT(*) FROM (
                SELECT DISTINCT m.library_id, m.zotero_key
                FROM document_cache_metadata m JOIN document_cache_payloads p ON p.metadata_id = m.id
                WHERE m.error_code IS NULL AND m.document_metadata_json != 'null'
                    AND m.metadata_format_version = ? AND p.cache_format_version = ?
                    AND ((m.content_kind = 'pdf' AND m.extraction_schema_version = ?)
                        OR (m.content_kind = 'epub' AND m.extraction_schema_version = ?)
                        OR (m.content_kind = 'snapshot' AND m.extraction_schema_version = ?))
                    AND p.extraction_schema_version = m.extraction_schema_version
                    AND p.content_kind = m.content_kind AND p.source_file_path = m.file_path
                    AND p.source_file_mtime_ms = m.file_mtime_ms AND p.source_file_size_bytes = m.file_size_bytes
                    AND p.source_size_bytes = m.source_size_bytes
            )`,
            [versions.metadata, versions.payload, versions.pdf, versions.epub, versions.snapshot],
            { onRow: (row: any) => { count = row.getResultByIndex(0); } },
        );
        return count;
    }

    /** Count document-cache payload rows. */
    public async getDocumentCachePayloadCount(libraryId?: number): Promise<number> {
        const rows: Array<{ count: number }> = [];
        const sql = libraryId == null
            ? `SELECT COUNT(*) FROM document_cache_payloads`
            : `SELECT COUNT(*) FROM document_cache_payloads WHERE library_id = ?`;
        await this.queryAsync(sql, libraryId == null ? [] : [libraryId], {
            onRow: (row: any) => rows.push({ count: row.getResultByIndex(0) }),
        });
        return rows[0]?.count ?? 0;
    }

    /** Delete every document-cache metadata and payload row. */
    public async deleteAllDocumentCache(): Promise<void> {
        await this.conn.executeTransaction(async () => {
            await this.queryAsync(`DELETE FROM document_cache_payloads`);
            await this.queryAsync(`DELETE FROM document_cache_metadata`);
        });
    }

    // =====================================================================
    // External files (user-attached files behind `ext-<KEY>` ids)
    // =====================================================================

    private static externalFileSelect(): string {
        return `SELECT ext_key, filename, original_path, stored_path, content_kind,
                       mime_type, file_size, mtime_ms, page_count, sha256, created_at
                FROM external_files`;
    }

    /**
     * Normalize SQLite's datetime('now') format ("YYYY-MM-DD HH:MM:SS", UTC
     * with no timezone marker) to ISO-8601 UTC, so `new Date(createdAt)`
     * never misparses it as local time. Attach-time records already carry
     * ISO strings and pass through unchanged.
     */
    private static sqliteUtcToIso(value: string): string {
        if (!value || value.includes('T')) return value;
        return `${value.replace(' ', 'T')}Z`;
    }

    private async selectExternalFiles(sql: string, params: any[] = []): Promise<ExternalFileRecord[]> {
        const rows: ExternalFileRecord[] = [];
        await this.queryAsync(sql, params, {
            onRow: (row: any) => {
                // These indices must match the SELECT column order above.
                rows.push({
                    extKey: row.getResultByIndex(0),
                    filename: row.getResultByIndex(1),
                    originalPath: row.getResultByIndex(2) ?? null,
                    storedPath: row.getResultByIndex(3),
                    contentKind: row.getResultByIndex(4),
                    mimeType: row.getResultByIndex(5),
                    fileSize: row.getResultByIndex(6),
                    mtimeMs: row.getResultByIndex(7),
                    pageCount: row.getResultByIndex(8) ?? null,
                    sha256: row.getResultByIndex(9) ?? null,
                    createdAt: BeaverDB.sqliteUtcToIso(row.getResultByIndex(10)),
                });
            },
        });
        return rows;
    }

    /** Insert or replace the registry row for an external file. */
    public async upsertExternalFile(input: ExternalFileInput): Promise<void> {
        await this.queryAsync(
            `INSERT INTO external_files (
                ext_key, filename, original_path, stored_path, content_kind,
                mime_type, file_size, mtime_ms, page_count, sha256
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(ext_key) DO UPDATE SET
                filename = excluded.filename,
                original_path = excluded.original_path,
                stored_path = excluded.stored_path,
                content_kind = excluded.content_kind,
                mime_type = excluded.mime_type,
                file_size = excluded.file_size,
                mtime_ms = excluded.mtime_ms,
                page_count = excluded.page_count,
                sha256 = excluded.sha256`,
            [
                input.extKey,
                input.filename,
                input.originalPath,
                input.storedPath,
                input.contentKind,
                input.mimeType,
                input.fileSize,
                input.mtimeMs,
                input.pageCount,
                input.sha256,
            ],
        );
    }

    /** Get one external file by its 8-character key. */
    public async getExternalFileByKey(extKey: string): Promise<ExternalFileRecord | null> {
        const rows = await this.selectExternalFiles(
            `${BeaverDB.externalFileSelect()} WHERE ext_key = ?`,
            [extKey],
        );
        return rows[0] ?? null;
    }

    /**
     * Get the newest external file with the given content hash (attach-time
     * deduplication). Returns null when no row carries the hash.
     */
    public async getExternalFileBySha256(sha256: string): Promise<ExternalFileRecord | null> {
        const rows = await this.selectExternalFiles(
            `${BeaverDB.externalFileSelect()} WHERE sha256 = ? ORDER BY created_at DESC, ext_key DESC LIMIT 1`,
            [sha256],
        );
        return rows[0] ?? null;
    }

    /** Set the best-effort page count once it is known (async after attach). */
    public async setExternalFilePageCount(extKey: string, pageCount: number | null): Promise<void> {
        await this.queryAsync(
            `UPDATE external_files SET page_count = ? WHERE ext_key = ?`,
            [pageCount, extKey],
        );
    }

    /** Delete one external file registry row. */
    public async deleteExternalFile(extKey: string): Promise<void> {
        await this.queryAsync(`DELETE FROM external_files WHERE ext_key = ?`, [extKey]);
    }

    /** List all external file registry rows (newest first). */
    public async listExternalFiles(): Promise<ExternalFileRecord[]> {
        return this.selectExternalFiles(
            `${BeaverDB.externalFileSelect()} ORDER BY created_at DESC, ext_key DESC`,
        );
    }

    /** Count and total size of all external file registry rows. */
    public async getExternalFileStats(): Promise<{ count: number; totalBytes: number }> {
        const rows: Array<{ count: number; totalBytes: number }> = [];
        await this.queryAsync(
            `SELECT COUNT(*), COALESCE(SUM(file_size), 0) FROM external_files`,
            [],
            {
                onRow: (row: any) => rows.push({
                    count: row.getResultByIndex(0),
                    totalBytes: row.getResultByIndex(1),
                }),
            },
        );
        return rows[0] ?? { count: 0, totalBytes: 0 };
    }

    /** Delete every external file registry row. */
    public async deleteAllExternalFiles(): Promise<void> {
        await this.queryAsync(`DELETE FROM external_files`);
    }

    // =====================================================================
    // Stored-table recovery shadow
    // =====================================================================

    private static tableShadowSelect(): string {
        return `SELECT library_id, zotero_key, version, sha256, written_at,
                       payload_path, payload_size_bytes
                FROM table_recovery_shadow`;
    }

    private async selectTableShadows(sql: string, params: any[] = []): Promise<TableShadowRecord[]> {
        const rows: TableShadowRecord[] = [];
        await this.conn.queryAsync(sql, params, {
            onRow: (row: any) => {
                // These indices must match the SELECT column order above.
                rows.push({
                    libraryId: row.getResultByIndex(0),
                    zoteroKey: row.getResultByIndex(1),
                    version: row.getResultByIndex(2),
                    sha256: row.getResultByIndex(3),
                    writtenAt: row.getResultByIndex(4),
                    payloadPath: row.getResultByIndex(5) ?? null,
                    payloadSizeBytes: row.getResultByIndex(6) ?? 0,
                });
            },
        });
        return rows;
    }

    /**
     * Record what this device wrote for one version of one table. A write that
     * reuses its version number (the store's collapse rule) updates the row in
     * place rather than adding one.
     */
    public async upsertTableShadow(input: TableShadowRecord): Promise<void> {
        await this.conn.queryAsync(
            `INSERT INTO table_recovery_shadow (
                library_id, zotero_key, version, sha256, written_at,
                payload_path, payload_size_bytes
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(library_id, zotero_key, version) DO UPDATE SET
                sha256 = excluded.sha256,
                written_at = excluded.written_at,
                payload_path = excluded.payload_path,
                payload_size_bytes = excluded.payload_size_bytes`,
            [
                input.libraryId,
                input.zoteroKey,
                input.version,
                input.sha256,
                input.writtenAt,
                input.payloadPath,
                input.payloadSizeBytes,
            ],
        );
    }

    /** Every retained version for one table, most recently written first. */
    public async getTableShadows(libraryId: number, zoteroKey: string): Promise<TableShadowRecord[]> {
        return this.selectTableShadows(
            `${BeaverDB.tableShadowSelect()} WHERE library_id = ? AND zotero_key = ?
             ORDER BY written_at DESC, version DESC`,
            [libraryId, zoteroKey],
        );
    }

    /**
     * Delete the named versions and return the rows that were removed, so the
     * caller can delete their payload files. Deleting the rows first is
     * deliberate: an orphaned file is a wasted byte, an orphaned row is a
     * restore that promises a spec it cannot produce.
     */
    public async deleteTableShadowVersions(
        libraryId: number,
        zoteroKey: string,
        versions: number[],
    ): Promise<TableShadowRecord[]> {
        if (versions.length === 0) return [];
        const placeholders = versions.map(() => '?').join(', ');
        const doomed = await this.selectTableShadows(
            `${BeaverDB.tableShadowSelect()} WHERE library_id = ? AND zotero_key = ?
             AND version IN (${placeholders})`,
            [libraryId, zoteroKey, ...versions],
        );
        if (doomed.length === 0) return [];
        await this.conn.queryAsync(
            `DELETE FROM table_recovery_shadow
             WHERE library_id = ? AND zotero_key = ? AND version IN (${placeholders})`,
            [libraryId, zoteroKey, ...versions],
        );
        return doomed;
    }

    /** Delete every retained version for one table and return the removed rows. */
    public async deleteTableShadows(libraryId: number, zoteroKey: string): Promise<TableShadowRecord[]> {
        const doomed = await this.getTableShadows(libraryId, zoteroKey);
        if (doomed.length === 0) return [];
        await this.conn.queryAsync(
            `DELETE FROM table_recovery_shadow WHERE library_id = ? AND zotero_key = ?`,
            [libraryId, zoteroKey],
        );
        return doomed;
    }

}
