import type { ExcludedLibrary } from "@beaver/agent-core/types/profile";
import type { ZoteroLibrary } from "@beaver/agent-core/types/zotero";
import { config } from "../../package.json";
import { libraryRefForLibraryID } from "../utils/libraryIdentity";
import { getPref, setPref } from "../utils/prefs";

/**
 * Local library scope authority. Publishes the fail-closed `searchableLibraryIds`
 * boundary on `Zotero.Beaver` before notifying subscribers.
 */

const LOCAL_EXCLUSIONS_PREF = `${config.prefsPrefix}.localExcludedLibraries`;

/**
 * True once the instance holds a resolved scope that can back allow/deny
 * decisions. Callers that would otherwise deny should usually retry later
 * instead of failing a job permanently, because this is also the startup state.
 */
export function isLibraryScopeKnown(): boolean {
    return Zotero.Beaver?.libraryScopeInitialized === true
        && Array.isArray(Zotero.Beaver?.searchableLibraryIds);
}

/** True when `libraryId` is known to be inside the searchable set. */
export function isLibraryInScope(libraryId: number): boolean {
    if (Zotero.Beaver?.libraryScopeInitialized !== true) return false;
    const searchableLibraryIds = Zotero.Beaver?.searchableLibraryIds;
    return Array.isArray(searchableLibraryIds)
        && searchableLibraryIds.includes(libraryId);
}

function isExcludedLibraryEntry(value: unknown): value is ExcludedLibrary {
    if (!value || typeof value !== "object") return false;
    const entry = value as { type?: unknown; group_id?: unknown };
    return (
        entry.type === "user" ||
        (entry.type === "group" && typeof entry.group_id === "number")
    );
}

/**
 * Parses the `localExcludedLibraries` preference's raw JSON text.
 *
 * Returns `null` for anything that is not a JSON array of valid entries.
 * The plugin realm and the settings UI both read the preference through this
 * parser, so they always agree on what it means. Callers must treat `null` as
 * "unknown / invalid", never as "empty".
 */
export function parseLocalExcludedLibraries(raw: string): ExcludedLibrary[] | null {
    if (raw === "") return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || !parsed.every(isExcludedLibraryEntry)) return null;
    return parsed.map((entry) =>
        entry.type === "group" ? { type: "group" as const, group_id: entry.group_id } : { type: "user" as const },
    );
}

/**
 * Reads and parses the `localExcludedLibraries` preference. `null` means the
 * stored value is invalid: the plugin realm fails closed (no searchable
 * libraries) until it is fixed, and settings surface that rather than
 * guessing at a list.
 */
export function readLocalExcludedLibrariesPref(): ExcludedLibrary[] | null {
    const raw = getPref("localExcludedLibraries");
    if (raw === undefined) return [];
    return parseLocalExcludedLibraries(String(raw));
}

/** Serializes and writes the local exclusion list. Always valid JSON of the expected shape. */
export function writeLocalExcludedLibrariesPref(entries: ExcludedLibrary[]): void {
    setPref("localExcludedLibraries", JSON.stringify(entries));
}

type LocalLibraryLike = {
    libraryID: number;
    libraryType?: string;
    isGroup?: boolean;
    id?: number;
    groupID?: number;
    libraryTypeID?: number;
    name?: string;
    editable?: boolean;
    filesEditable?: boolean;
};

function excludedLibraryKey(entry: ExcludedLibrary): string {
    return entry.type === "group" ? `group:${entry.group_id}` : "user";
}

function isLocalUserOrGroupLibrary(lib: LocalLibraryLike): boolean {
    return lib.libraryType === undefined
        || lib.libraryType === "user"
        || lib.libraryType === "group";
}

function libraryGroupId(lib: LocalLibraryLike): number | null {
    return lib.isGroup || lib.libraryType === "group"
        ? (lib.groupID ?? lib.id ?? null)
        : null;
}

function libraryScopeKey(lib: LocalLibraryLike): string {
    const groupId = libraryGroupId(lib);
    return groupId !== null ? `group:${groupId}` : "user";
}

function readLocalLibraries(): ZoteroLibrary[] {
    const libraries = (Zotero.Libraries?.getAll?.() ?? []) as LocalLibraryLike[];
    return libraries
        .filter(isLocalUserOrGroupLibrary)
        .map(
            (lib) =>
                ({
                    library_id: lib.libraryID,
                    group_id: libraryGroupId(lib),
                    library_ref: libraryRefForLibraryID(lib.libraryID) ?? undefined,
                    name: lib.name ?? "",
                    is_group: Boolean(lib.isGroup || lib.libraryType === "group"),
                    type: lib.libraryType === "group" || lib.isGroup ? "group" : "user",
                    type_id: lib.libraryTypeID ?? lib.id ?? 0,
                    read_only: lib.editable === false || lib.filesEditable === false,
                }) as ZoteroLibrary,
        );
}

function publishLocalLibraryScope(): void {
    const beaver = Zotero.Beaver;
    if (!beaver) return;

    const exclusions = readLocalExcludedLibrariesPref();
    if (exclusions === null) {
        (Zotero as { logError?: (error: Error) => void }).logError?.(
            new Error(
                "Beaver: the localExcludedLibraries preference is invalid; no libraries are searchable in local mode until it is fixed.",
            ),
        );
    }

    const wasInitialized = beaver.libraryScopeInitialized === true;
    const previouslySearchable = Array.isArray(beaver.searchableLibraryIds)
        ? beaver.searchableLibraryIds
        : [];
    const excluded = new Set((exclusions ?? []).map(excludedLibraryKey));
    const libraries = (Zotero.Libraries?.getAll?.() ?? []) as LocalLibraryLike[];
    const nextSearchable = exclusions === null
        ? []
        : libraries
              .filter(isLocalUserOrGroupLibrary)
              .filter((lib) => !excluded.has(libraryScopeKey(lib)))
              .map((lib) => lib.libraryID);

    const nextSet = new Set(nextSearchable);
    if (wasInitialized && previouslySearchable.some((id) => !nextSet.has(id))) {
        beaver.libraryRevocations = (beaver.libraryRevocations ?? 0) + 1;
    }

    beaver.searchableLibraryIds = nextSearchable;
    beaver.libraryScopeInitialized = true;
}

/**
 * Starts the local library scope authority: publishes initial `searchableLibraryIds`
 * and `libraryScopeInitialized` on `Zotero.Beaver`, and observes `localExcludedLibraries`
 * pref updates (incrementing `libraryRevocations` when any library leaves scope).
 */
export function startLocalLibraryScope(onScopeUpdate?: () => void): () => void {
    let stopped = false;
    const update = () => {
        if (stopped) return;
        publishLocalLibraryScope();
        onScopeUpdate?.();
    };
    update();
    const observer = typeof Zotero.Prefs?.registerObserver === "function"
        ? Zotero.Prefs.registerObserver(LOCAL_EXCLUSIONS_PREF, update, true)
        : undefined;

    return () => {
        if (stopped) return;
        stopped = true;
        if (observer !== undefined) {
            Zotero.Prefs?.unregisterObserver?.(observer);
        }
        if (Zotero.Beaver) {
            Zotero.Beaver.searchableLibraryIds = [];
            Zotero.Beaver.libraryScopeInitialized = false;
        }
    };
}

export interface LocalAccountSnapshot {
    generation: number;
    revision: number;
    initialized: boolean;
    authenticating: boolean;
    session: { user: { id: string; email?: string } } | null;
    data: {
        profile: {
            excluded_libraries?: ExcludedLibrary[];
            has_authorized_access?: boolean;
            has_authorized_free_access?: boolean;
            has_ocr_access?: boolean;
            has_search_index_access?: boolean;
            use_zotero_sync?: boolean;
            available_subscription_credits?: number;
            available_purchased_credits?: number;
        };
    } | null;
    libraries: ZoteroLibrary[];
    scopeReady: boolean;
    migrating: boolean;
    restore: null;
    status: { kind: "ok" };
}

/** Local-only instance owner replacing `InstanceAccount` without Supabase or auth state churn. */
export interface LocalInstanceOwner {
    start(): void;
    getGeneration(): number;
    getSnapshot(): LocalAccountSnapshot;
    subscribe(listener: (snapshot: LocalAccountSnapshot) => void): () => void;
    dispose(): Promise<void>;
}

/** Create a local-only instance owner backed by `startLocalLibraryScope()`. */
export function createLocalInstanceOwner(): LocalInstanceOwner {
    let revision = 0;
    let disposed = false;
    let stopScope: (() => void) | undefined;
    const listeners = new Set<(snapshot: LocalAccountSnapshot) => void>();

    const getSnapshot = (): LocalAccountSnapshot => ({
        generation: 0,
        revision,
        initialized: true,
        authenticating: false,
        session: null,
        data: null,
        libraries: readLocalLibraries(),
        scopeReady: Zotero.Beaver?.libraryScopeInitialized === true,
        migrating: false,
        restore: null,
        status: { kind: "ok" },
    });

    const publish = (): void => {
        if (disposed) return;
        revision++;
        const snapshot = getSnapshot();
        for (const listener of [...listeners]) {
            try {
                listener(snapshot);
            } catch (error) {
                (Zotero as { logError?: (err: Error) => void }).logError?.(error as Error);
            }
        }
    };

    return {
        start(): void {
            if (disposed || stopScope) return;
            stopScope = startLocalLibraryScope(publish);
        },
        getGeneration(): number {
            return 0;
        },
        getSnapshot,
        subscribe(listener: (snapshot: LocalAccountSnapshot) => void): () => void {
            if (disposed) return () => {};
            listeners.add(listener);
            try {
                listener(getSnapshot());
            } catch (error) {
                listeners.delete(listener);
                throw error;
            }
            return () => {
                listeners.delete(listener);
            };
        },
        async dispose(): Promise<void> {
            if (disposed) return;
            disposed = true;
            const stop = stopScope;
            stopScope = undefined;
            stop?.();
            listeners.clear();
        },
    };
}
