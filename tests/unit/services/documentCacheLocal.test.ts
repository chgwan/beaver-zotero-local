import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    SCHEMA_VERSION,
    type BeaverExtractResult,
} from "@beaver/agent-core/extract/schema";
import { BeaverDB } from "../../../src/services/database";
import { DocumentCache } from "../../../src/services/documentCache";
import { handleReadAttachmentRequest } from "../../../src/services/agentDataProvider/handleReadAttachmentRequest";
import { MockDBConnection } from "../../mocks/mockDBConnection";

const CACHE_DIR = "/mock/profile/beaver/document-cache";
const SOURCE_PATH = "/mock/storage/ABCD1234/paper.pdf";

const mockIOUtils = (globalThis as any).IOUtils as {
    exists: ReturnType<typeof vi.fn>;
    stat: ReturnType<typeof vi.fn>;
    read: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    makeDirectory: ReturnType<typeof vi.fn>;
    getChildren: ReturnType<typeof vi.fn>;
};

const markdownResult: BeaverExtractResult = {
    schemaVersion: SCHEMA_VERSION,
    mode: "markdown",
    document: {
        pageCount: 2,
        pageLabels: { "0": "1", "1": "2" },
        pages: [
            { index: 0, label: "1", markdown: "Page one local content." },
            { index: 1, label: "2", markdown: "Page two local content." },
        ],
    },
};

function makeLocalFileNode(initialPath: string, createdDirs: string[]) {
    let currentPath = initialPath;
    const node = {
        get path() {
            return currentPath;
        },
        clone: () => makeLocalFileNode(currentPath, createdDirs),
        append(name: string) {
            currentPath = `${currentPath}/${name}`;
        },
        exists: vi.fn(() => false),
        create: vi.fn(() => {
            createdDirs.push(currentPath);
        }),
    };
    return node;
}

describe("DocumentCache & handleReadAttachmentRequest without background/embedding services", () => {
    let conn: MockDBConnection;
    let db: BeaverDB;
    let cache: DocumentCache;
    let files: Map<string, Uint8Array>;
    let existingKeys: Set<string>;
    let createdDirs: string[];
    let previousBeaver: unknown;
    let previousPathToFile: unknown;
    let previousZoteroDB: unknown;
    let previousItems: unknown;
    let previousLibraries: unknown;
    let previousGroups: unknown;
    let previousUtilities: unknown;
    let previousAttachments: unknown;
    let warnSpy: ReturnType<typeof vi.spyOn>;
    let errorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(async () => {
        vi.clearAllMocks();
        warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

        files = new Map([[SOURCE_PATH, new Uint8Array([1, 2, 3, 4])]]);
        existingKeys = new Set(["ABCD1234"]);
        createdDirs = [];

        mockIOUtils.exists.mockImplementation(async (path: string) =>
            files.has(path),
        );
        mockIOUtils.stat.mockResolvedValue({ lastModified: 1000, size: 4 });
        mockIOUtils.write.mockImplementation(
            async (path: string, bytes: Uint8Array) => {
                files.set(path, new Uint8Array(bytes));
            },
        );
        mockIOUtils.read.mockImplementation(async (path: string) => {
            const bytes = files.get(path);
            if (!bytes) throw new Error(`missing ${path}`);
            return bytes;
        });
        mockIOUtils.remove.mockImplementation(async (path: string) => {
            files.delete(path);
        });
        mockIOUtils.makeDirectory.mockResolvedValue(undefined);
        mockIOUtils.getChildren.mockResolvedValue([]);

        previousBeaver = Zotero.Beaver;
        previousPathToFile = Zotero.File.pathToFile;
        previousZoteroDB = (globalThis as any).Zotero.DB;
        previousItems = (globalThis as any).Zotero.Items;
        previousLibraries = (globalThis as any).Zotero.Libraries;
        previousGroups = (globalThis as any).Zotero.Groups;
        previousUtilities = (globalThis as any).Zotero.Utilities;
        previousAttachments = (globalThis as any).Zotero.Attachments;

        Zotero.File.pathToFile = vi.fn(
            (dir: string) => makeLocalFileNode(dir, createdDirs) as any,
        );
        (globalThis as any).Zotero.Attachments = {
            ...(globalThis as any).Zotero.Attachments,
            getTotalFileSize: vi.fn().mockResolvedValue(4),
        };
        (globalThis as any).Zotero.Prefs.get = vi.fn((key: string) => {
            if (key === "extensions.zotero.beaver.documentCacheMaxBytes")
                return 10 * 1024 * 1024;
            return undefined;
        });
        (globalThis as any).Zotero.DB = {
            queryAsync: vi.fn(
                async (_sql: string, params: any[], options?: any) => {
                    if (!options?.onRow) return [];
                    for (const key of params.slice(1)) {
                        if (!existingKeys.has(key)) continue;
                        options.onRow({
                            getResultByIndex: (i: number) => [key, 0, 0][i],
                        });
                    }
                    return [];
                },
            ),
        };
        (globalThis as any).Zotero.Libraries = {
            userLibraryID: 1,
            getAll: vi.fn(() => [
                {
                    libraryID: 1,
                    libraryType: "user",
                    name: "My Library",
                    editable: true,
                },
            ]),
            get: vi.fn((libraryId: number) =>
                libraryId === 1
                    ? {
                          libraryID: 1,
                          libraryType: "user",
                          name: "My Library",
                          editable: true,
                      }
                    : null,
            ),
        };
        (globalThis as any).Zotero.Groups = {
            getLibraryIDFromGroupID: vi.fn(() => false),
            getGroupIDFromLibraryID: vi.fn(() => false),
        };
        (globalThis as any).Zotero.Utilities = {
            ...(globalThis as any).Zotero.Utilities,
            isValidObjectKey: (key: string) => /^[A-Z0-9]{8}$/.test(key),
        };

        conn = new MockDBConnection();
        db = new BeaverDB(conn);
        await db.initDatabase("0.99.0");
        cache = new DocumentCache(db);

        const attachmentItem = {
            id: 42,
            key: "ABCD1234",
            libraryID: 1,
            parentItemID: null,
            attachmentContentType: "application/pdf",
            attachmentLinkMode: Zotero.Attachments.LINK_MODE_IMPORTED_FILE,
            isAttachment: () => true,
            isPDFAttachment: () => true,
            isRegularItem: () => false,
            isNote: () => false,
            isAnnotation: () => false,
            getField: vi.fn((field: string) =>
                field === "title" ? "Local Paper" : "",
            ),
            getFilePathAsync: vi.fn(async () => SOURCE_PATH),
            loadAllData: vi.fn(async () => undefined),
            loadDataType: vi.fn(async () => undefined),
            numAnnotations: vi.fn(() => 0),
        };
        (globalThis as any).Zotero.Items = {
            getByLibraryAndKeyAsync: vi.fn(
                async (libraryId: number, key: string) =>
                    libraryId === 1 && key === "ABCD1234"
                        ? attachmentItem
                        : null,
            ),
            getAsync: vi.fn(async () => null),
        };

        // Intentionally omit backgroundExtractor, background, processingReconciler,
        // newItemWatcher, hasOcrAccess, and hasSearchIndexAccess.
        (Zotero as any).Beaver = {
            data: { env: "production" },
            db,
            documentCache: cache,
            libraryScopeInitialized: true,
            searchableLibraryIds: [1],
        };
    });

    afterEach(async () => {
        await conn.closeDatabase();
        (Zotero as any).Beaver = previousBeaver;
        Zotero.File.pathToFile = previousPathToFile as any;
        (globalThis as any).Zotero.DB = previousZoteroDB;
        (globalThis as any).Zotero.Items = previousItems;
        (globalThis as any).Zotero.Libraries = previousLibraries;
        (globalThis as any).Zotero.Groups = previousGroups;
        (globalThis as any).Zotero.Utilities = previousUtilities;
        (globalThis as any).Zotero.Attachments = previousAttachments;
        expect(warnSpy).not.toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalled();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
    });

    it("initializes DocumentCache and runs startup GC without backgroundExtractor or embeddingIndexer", async () => {
        await cache.init();
        expect(createdDirs).toEqual(["/mock/profile/beaver", CACHE_DIR]);

        // Seed one valid entry and one entry whose item no longer exists in Zotero.
        await cache.putResult({
            item: { id: 42, libraryID: 1, key: "ABCD1234" },
            filePath: SOURCE_PATH,
            mode: "markdown",
            sourceSizeBytes: 4,
            contentType: "application/pdf",
            result: markdownResult,
            metadata: {
                pageCount: 2,
                pageLabels: { "0": "1", "1": "2" },
                pages: null,
            },
        });
        await cache.putResult({
            item: { id: 99, libraryID: 1, key: "STALE999" },
            filePath: SOURCE_PATH,
            mode: "markdown",
            sourceSizeBytes: 4,
            contentType: "application/pdf",
            result: markdownResult,
            metadata: {
                pageCount: 2,
                pageLabels: { "0": "1", "1": "2" },
                pages: null,
            },
        });

        await cache.runStartupGC();

        const stats = await cache.getStats();
        expect(stats.cached_document_count).toBe(1);
        expect(
            await db.getDocumentCacheMetadataByKey(1, "ABCD1234"),
        ).not.toBeNull();
        expect(
            await db.getDocumentCacheMetadataByKey(1, "STALE999"),
        ).toBeNull();
    });

    it("serves handleReadAttachmentRequest from DocumentCache without background or embedding services", async () => {
        await cache.init();
        await cache.runStartupGC();
        await cache.putResult({
            item: { id: 42, libraryID: 1, key: "ABCD1234" },
            filePath: SOURCE_PATH,
            mode: "markdown",
            sourceSizeBytes: 4,
            contentType: "application/pdf",
            result: markdownResult,
            metadata: {
                pageCount: 2,
                pageLabels: { "0": "1", "1": "2" },
                pages: null,
            },
        });

        const response = await handleReadAttachmentRequest({
            event: "read_attachment_request",
            request_id: "req-local-cache",
            attachment_id: "u-ABCD1234",
            start_page: 1,
            end_page: 2,
            max_chars: 1000,
        });

        expect(response.error).toBeUndefined();
        expect(response.total_pages).toBe(2);
        expect(response.pages).toEqual([
            { page_number: 1, text: "Page one local content." },
            { page_number: 2, text: "Page two local content." },
        ]);
    });
});
