
declare const _globalThis: {
  [key: string]: any;
  Zotero: _ZoteroTypes.Zotero;
  ztoolkit: ZToolkit;
  addon: typeof addon;
};

declare interface SymbolConstructor {
  readonly observable: symbol;
}

declare type ZToolkit = ReturnType<
  typeof import("../src/utils/ztoolkit").createZToolkit
>;

declare const ztoolkit: ZToolkit;

declare const rootURI: string;

declare const addon: import("../src/addon").default;

declare const __env__: "production" | "development";

interface Window {
    __beaverSkipInitialSelection?: boolean;
    __beaverRuntime?: import("../src/runtime/instance").WindowRuntime;
    __beaverJotaiStore?: ReturnType<typeof import('jotai').createStore>;
    /**
     * On the separate Beaver / preferences windows: a weak reference to the
     * main window whose `BeaverReact` bundle renders this window (set in their
     * bootstrap scripts). They cannot outlive that window — see
     * `BeaverUIFactory.closeWindowsRenderedBy`.
     */
    __beaverOwnerWindowRef?: WeakRef<Window>;
    /** Stops the busy-context event-loop-lag heartbeat (registered by busyContext.ts) */
    __beaverStopBusyHeartbeat?: () => void;
}

interface ZoteroSearchWritable extends Zotero.Search {
    libraryID: number;  // Override to make it writable
}

declare namespace Zotero {
    /** Set to true at the start of shutdown to signal all in-flight operations to bail out */
    let __beaverShuttingDown: boolean | undefined;
    /** Items Beaver has just written; see beaverAnnotationRegistry.ts. Shared across bundles. */
    let __beaverWrittenAnnotationItems: WeakSet<Zotero.Item> | undefined;
    /** As above, keyed `libraryID:key` with the write timestamp, for reader writes. */
    let __beaverWrittenAnnotationKeys: Map<string, number> | undefined;
    /**
     * The stored-table surfaces, published by the esbuild bundle at startup.
     * The reader-view registry and the table tabs keep module state, so they
     * must exist in one bundle only; the webpack side reaches
     * them through here. See src/services/artifacts/tablesApi.ts.
     */
    let __beaverTables:
        | import("../src/services/artifacts/tablesApi").TablesApi
        | undefined;
    /**
     * The write half of the stored-table recovery shadow, published by the
     * *webpack* bundle. Restoring goes through `tableStore.ts`, which is
     * webpack-only (it imports the library-exclusion check), so esbuild-side
     * callers reach it through here.
     */
    let __beaverTableLocalCommands:
        | Map<Window, import("../src/services/artifacts/tablesApi").TableLocalCommands>
        | undefined;
    let __beaverTableShadowRestore:
        | import("../src/services/artifacts/tablesApi").TableShadowRestore
        | undefined;
    /**
     * Stored-table write locks, one promise chain per table. On the shared
     * global so the lock is one per process however the store is bundled.
     * See `src/services/artifacts/tablesApi.ts`.
     */
    let __beaverTableWriteLocks: Map<string, Promise<unknown>> | undefined;
    /**
     * Identifies this run of Zotero. Set once per process and kept across
     * plugin reloads, so a saved record can tell a reload from a restart.
     * See `src/ui/tableTab.ts`.
     */
    let __beaverAppSessionID: string | undefined;
    /**
     * The Beaver tabs (every kind), published by the esbuild bundle while it
     * runs. A window renderer closes its window's tabs through this before it
     * goes away. See `src/ui/beaverTabs.ts`.
     */
    let __beaverTabs: { closeForWindow(win: Window): number } | undefined;

    namespace Beaver {
        let localEndpoints: import("../src/services/instanceLocalEndpoints").InstanceLocalEndpoints | undefined;
        const threads: import('../src/services/threads/threadRepository').ThreadRepository;
        const localThreadStore: import('../src/services/threads/localThreadStore').LocalThreadStore | undefined;
        const presence: import('../src/services/threads/threadPresence').ThreadPresence;
        let documents: import("../src/services/instanceDocuments").InstanceDocuments | undefined;
        let notePreviews: import("../src/services/notePreviews").NotePreviews;
        let libraryOperations: import("../src/services/libraryOperations").LibraryOperations;
        const deferredCommits: import("../src/services/committedTransaction").DeferredCommits | undefined;
        const transactionWatch: import("../src/services/openTransaction").OpenTransactionWatch | undefined;
        let itemImport: import("../src/services/itemImport/service").ItemImportService;
        let exporter: import("../src/services/export/instanceExport").InstanceExport;
        /** Image decoding and re-encoding; plugin realm, reached from renderers through this slot. */
        let images: import("../src/services/images/instanceImages").InstanceImages;
        let backgroundTasks: import("../src/utils/backgroundTasks").BackgroundTaskSource;
        let mutations: import("../src/services/libraryMutations").LibraryMutations;
        let syncPause: ReturnType<typeof import("../src/services/syncPause").createSyncPauseService>;
        const preferences: import("../src/services/instancePreferences").InstancePreferences | undefined;
        const account: import("../src/services/libraryScope").LocalInstanceOwner | undefined;
        /** Table fill plans and jobs; plugin realm, reached from renderers through this slot. */
        const tableFills: import("../src/services/tableFills/service").InstanceTableFills | undefined;
        /** Chat run sessions, one per chat window; plugin realm, reached from renderers through this slot. */
        const agentRuns: import("../src/services/agentRuns/registry").InstanceAgentRuns | undefined;
        const runtime: import("../src/runtime/instance").BeaverInstance;
        const pluginVersion: string;
        /**
         * Local mode, read once from the `localMode` pref at plugin startup and
         * fixed until the next plugin load. While true nothing may contact
         * Beaver's servers. Read this, never the pref, from backend-access and
         * account code.
         */
        const localMode: boolean | undefined;
        /**
         * True when local mode is on because the build has no Beaver server
         * settings; the `localMode` pref cannot turn it off.
         */
        const localModeForced: boolean | undefined;

        const data: {
            env: "development" | "production";
        };

        const documentCache: import("../src/services/documentCache").DocumentCache | undefined;

        const db: {
            /**
             * Initialize the database by creating tables if they don't exist.
             * Should be called once after constructing the class.
             */
            initDatabase(pluginVersion: string): Promise<void>;

            /**
             * Close the database connection.
             */
            closeDatabase(): Promise<void>;

            initLocalThreadTables(): Promise<void>;

            executeTransaction<T>(fn: () => Promise<T>): Promise<T>;

            queryAsync(
                sql: string,
                params?: readonly unknown[],
                options?: { onRow?: (row: any) => void },
            ): Promise<any[]>;

            getDocumentCacheMetadataByKey(
                libraryId: number,
                zoteroKey: string,
            ): Promise<import("../src/services/database").DocumentCacheMetadataRecord | null>;

            getAllDocumentCacheMetadata(): Promise<import("../src/services/database").DocumentCacheMetadataRecord[]>;

            getDocumentCachePayload(
                libraryId: number,
                zoteroKey: string,
                payloadKind: import("../src/services/database").DocumentCachePayloadKind,
            ): Promise<import("../src/services/database").DocumentCachePayloadRecord | null>;

            // --- External files (user-attached files behind `ext-<KEY>` ids) ---
            upsertExternalFile(
                input: import("../src/services/database").ExternalFileInput,
            ): Promise<void>;

            getExternalFileByKey(
                extKey: string,
            ): Promise<import("../src/services/database").ExternalFileRecord | null>;

            getExternalFileBySha256(
                sha256: string,
            ): Promise<import("../src/services/database").ExternalFileRecord | null>;

            setExternalFilePageCount(extKey: string, pageCount: number | null): Promise<void>;

            deleteExternalFile(extKey: string): Promise<void>;

            listExternalFiles(): Promise<import("../src/services/database").ExternalFileRecord[]>;

            getExternalFileStats(): Promise<{ count: number; totalBytes: number }>;

            deleteAllExternalFiles(): Promise<void>;

            // --- Stored-table recovery shadow ---
            upsertTableShadow(
                input: import("../src/services/database").TableShadowRecord,
            ): Promise<void>;

            getTableShadows(
                libraryId: number,
                zoteroKey: string,
            ): Promise<import("../src/services/database").TableShadowRecord[]>;

            deleteTableShadowVersions(
                libraryId: number,
                zoteroKey: string,
                versions: number[],
            ): Promise<import("../src/services/database").TableShadowRecord[]>;

            deleteTableShadows(
                libraryId: number,
                zoteroKey: string,
            ): Promise<import("../src/services/database").TableShadowRecord[]>;
        }

        /**
         * Searchable-library mirror (local libraries minus the profile's
         * excluded libraries), synced from the webpack profile hook so esbuild
         * background code can enforce the exclusion boundary. Read it through
         * `src/services/libraryScope`, which fails closed while it is unset.
         */
        let searchableLibraryIds: number[] | undefined;

        /**
         * True once `searchableLibraryIds` reflects a loaded profile and a
         * loaded local library list.
         */
        let libraryScopeInitialized: boolean | undefined;

        /**
         * Incremented whenever a library leaves `searchableLibraryIds`, so work
         * that outlives a scope check can tell whether access was revoked since.
         */
        let libraryRevocations: number | undefined;

        /**
         * Citation object for CSL formatting
         */
        type Citation = {
            id: number;
            locator?: string;
            label?: string;
            prefix?: string;
            suffix?: string;
            suppressAuthor?: boolean;
            authorOnly?: boolean;
        }

        /**
         * Citation service for formatting citations using CSL
         */
        const citationService: {
            /**
             * Format an in-text citation for Zotero items
             * @param items Single Zotero item or array of items to format
             * @param clean If true, removes parentheses and normalizes quotes
             * @returns Formatted in-text citation or empty string on error
             */
            formatCitation(items: Zotero.Item | Zotero.Item[], clean?: boolean): string;

            /**
             * Format an in-text citation for citation objects
             * @param citationItems Array of citation objects to format
             * @param clean If true, removes parentheses and normalizes quotes
             * @returns Formatted in-text citation or empty string on error
             */
            formatCitation(citationItems: Citation[], clean?: boolean): string;

            /**
             * Format multiple items as a bibliography entry
             * @param items Single Zotero item or array of items
             * @param format Output format - "text" or "html"
             * @returns Formatted bibliography or empty string on error
             */
            formatBibliography(items: Zotero.Item | Zotero.Item[], format?: "text" | "html"): string;

            /** Format a whole document's citations as one sequence (export). */
            formatCitationSequence: import("../src/services/CitationService").CitationService["formatCitationSequence"];

            /** The installed style and locale an export formats with. */
            resolveStyle: import("../src/services/CitationService").CitationService["resolveStyle"];

            /**
             * Force recreation of the CSL engine on next use
             * Call this when preferences change
             */
            reset(): void;

            /**
             * Free resources when the service is no longer needed
             * Call during plugin shutdown
             */
            dispose(): void;
        }
    }

    interface Item {
        /**
         * Determine whether the item or any of its ancestors is in the trash
         *
         * @return {Boolean}
         */
        isInTrash(): boolean;

        /**
         * Zotero 9+ returns child annotation IDs for a file attachment without
         * consulting the object cache; the array is Zotero's internal cache.
         * Zotero 7 and 8 ignore `asIDs` and return items. Use
         * `getAnnotationIDs()` from `src/utils/zoteroDataLoading.ts` instead.
         */
        getAnnotations(
            includeTrashed: boolean | undefined,
            asIDs: true,
        ): readonly number[] | Zotero.Item[];
    }

    interface Utilities {
        Internal: {
            /**
             * Compress text content using gzip
             * @param textContent The text content to compress
             * @returns Promise that resolves to the compressed content
             */
            gzip(textContent: string): Promise<string>;
        }
    }

    interface Exception {
        UnloadedDataException: new (...args: any[]) => Error;
    }

    interface Prompt {
        confirm(options: {
            window: any;
            title: string;
            text: string;
            button0?: string;
            button1?: string;
            button2?: string;
            defaultButton?: number;
        }): number;

        BUTTON_TITLE_YES: string;
        BUTTON_TITLE_NO: string;
        BUTTON_TITLE_CANCEL: string;
        BUTTON_TITLE_OK: string;
    }
    const Exception: Exception;
    const Prompt: Prompt;
}

declare namespace Zotero {
    namespace Profile {
        const dir: string;
    }
    
    namespace BetterBibTeX {
        /**
         * Better BibTeX KeyManager API
         */
        const KeyManager: {
            /**
             * Get citation key information for a Zotero item
             * @param itemID - The Zotero item ID (number)
             * @returns Object containing citation key and metadata
             */
            get(itemID: number): {
                citationKey: string;
                pinned?: boolean;
                itemID?: number;
                libraryID?: number;
                itemKey?: string;
                lcCitationKey?: string;
                retry?: boolean;
            };

            /**
             * Find first citation key record matching query
             */
            first(query: any): any;

            /**
             * Find all citation key records matching query
             */
            find(query: any): any[];

            /**
             * Get all citation key records
             */
            all(): any[];

            /**
             * Update/generate citation key for an item
             */
            update(item: Zotero.Item): string;
        };
    }
}


declare namespace Zotero {
    namespace MenuManager {
        function registerMenu(options: any): string | false;
        function unregisterMenu(menuID: string): boolean;
    }

    /** Full-text indexing. `queueItem` is missing from zotero-types. */
    namespace FullText {
        function queueItem(item: Zotero.Item): Promise<void>;
    }
}

declare namespace _ZoteroTypes {
    interface HTTP {
        UnexpectedStatusException: new (...args: any[]) => Error;
        BrowserOfflineException: new (...args: any[]) => Error;
        TimeoutException: new (...args: any[]) => Error;
        SecurityException: new (...args: any[]) => Error;
    }

    interface FullText {
        queueItem(item: Zotero.Item): Promise<void>;
    }

    interface Zotero {
        /** Set to true at the start of shutdown to signal all in-flight operations to bail out */
        __beaverShuttingDown?: boolean;
        /**
         * Cross-bundle MuPDFWorkerClient singletons, one per slot name.
         * Typed as `unknown` to avoid pulling the implementation file into
         * the global typings (which would risk circular references).
         * Callers cast at the boundary.
         *
         *  - `_hot`: user-facing agent extraction (low-latency).
         *  - `_background`: background/queue extraction (independent heap).
         */
        __beaverMuPDFWorkerClient_hot?: unknown;
        __beaverMuPDFWorkerClient_background?: unknown;
    }
}
