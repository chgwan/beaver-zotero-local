/**
 * Earlier runs of a thread, replayed to the model as conversation history.
 *
 * Each run contributes its user message (rendered with its attached context,
 * scoped to the searchable libraries), the assistant's text, and every tool
 * call that has a matching tool return, with the return right after the call
 * that asked for it. Reasoning is not replayed. A call without a return (the
 * run was stopped while the tool ran) and a return without a call are both
 * dropped: providers reject a transcript in which either is unpaired.
 */

import type { AgentRun, ToolCallPart, ToolReturnPart } from '@beaver/agent-core/agents/types';
import {
    EXTERNAL_FILE_LIBRARY_SENTINEL,
    UNRESOLVED_LIBRARY_ID,
    parseItemReference,
    parseLibraryRef,
    resolveObjectIdReference,
} from '@beaver/agent-core/identity/libraryRef';
import type { LlmMessage } from '../llm/types';
import { elideToolResults, estimateTokens } from './contextBudget';
import { renderUserPrompt, scopePromptToLibraries } from './userPrompt';

export interface RunHistoryOptions {
    /**
     * The model's context window in tokens. When set, the oldest runs are
     * dropped until the history fits in `HISTORY_CONTEXT_SHARE` of it, leaving
     * the rest for the system prompt, tool definitions, the new message, and
     * the reply. The most recent run is always kept; when it alone is over
     * that share, its tool results are elided instead.
     */
    contextWindow?: number | null;
    /**
     * Whether a library is inside the searchable scope. Earlier prompts keep
     * only the attached context from libraries it accepts; when absent, none
     * is kept.
     */
    isLibrarySearchable?: (libraryId: number) => boolean;
    /**
     * Host resolver for portable `library_ref` values ("u" | "g<groupID>").
     * When omitted, `resolveObjectIdReference` is tried first and unresolved refs fail closed.
     */
    resolveLibraryId?: (ref: { library_id?: number | null; library_ref?: string | null }) => number | null;
    /** Optional case-insensitive resolver for library names in tool arguments (`args.library` / `args.libraries_filter`). */
    resolveLibraryName?: (name: string) => number | null;
}

/** The share of the context window history may use. */
export const HISTORY_CONTEXT_SHARE = 0.5;

/** Envelope and diagnostic fields that carry nothing for the model. */
const TRANSCRIPT_OMITTED_FIELDS = new Set(['type', 'request_id', 'timing']);

/** Standard message when an entire stored tool return belongs to an excluded library. */
export const OMITTED_EXCLUDED_TOOL_RESULT_ERROR =
    'Tool result omitted because the referenced library is no longer searchable.';

export interface ScrubToolReturnOptions {
    isLibrarySearchable: (libraryId: number) => boolean;
    /** Optional host resolver for portable `library_ref` values when Zotero libraries are loaded. */
    resolveLibraryId?: (ref: { library_id?: number | null; library_ref?: string | null }) => number | null;
    /** Optional case-insensitive resolver for library names in tool arguments (`args.library` / `args.libraries_filter`). */
    resolveLibraryName?: (name: string) => number | null;
    /** Arguments of the paired tool call, used when the payload lacks top-level target fields. */
    toolCallArgs?: Record<string, unknown>;
    /**
     * `'replay'` keeps paired `{ toolCalls, tool }` turns valid by emitting a structured
     * `library_excluded` error payload when a return is wholly excluded.
     * `'ui'` returns `null` when wholly excluded so the return is omitted from UI hydration.
     */
    mode?: 'replay' | 'ui';
}

const OBJECT_ID_FIELDS = [
    'item_id',
    'attachment_id',
    'note_id',
    'collection_id',
    'annotation_id',
    'parent_item_id',
    'parent_id',
    'file',
] as const;

const ARG_LIBRARY_ARRAY_FIELDS = ['libraries_filter'] as const;
const ARG_OBJECT_ID_ARRAY_FIELDS = ['item_ids', 'attachment_ids'] as const;

const NESTED_RECORD_FIELDS = ['item', 'attachment', 'note_item', 'collection', 'parent_item', 'reference'] as const;
const CITATION_REF_FIELDS = ['resolved_ref', 'requested_ref', 'parent_ref'] as const;
const NESTED_CONTAINER_FIELDS = ['table', 'view', 'summary', 'supplemental_data'] as const;

const LIBRARY_ENTRY_ARRAY_KEYS = new Set(['libraries', 'groups']);
const PRIMARY_ARRAY_KEYS = new Set([
    'items',
    'rows',
    'collections',
    'libraries',
    'groups',
    'annotations',
    'attachments',
    'notes',
    'citations',
    'pages',
]);
const AUXILIARY_ARRAY_KEYS = new Set([
    'cited_items',
    'library_items',
    'matched_items',
    'references',
    'results',
    'extra_snapshots',
    'supplemental_data',
    'chunks',
    'lines',
    'images',
    'not_found',
]);
const COUNT_FIELDS = [
    'result_count',
    'total_count',
    'total_found',
    'returned',
    'shown',
    'count',
    'library_count',
    'collection_count',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

function isPermittedLibraryId(libraryId: number | null, isLibrarySearchable: (id: number) => boolean): boolean {
    if (libraryId === EXTERNAL_FILE_LIBRARY_SENTINEL) return true;
    if (libraryId === null || !Number.isInteger(libraryId) || libraryId <= 0) return false;
    return isLibrarySearchable(libraryId);
}

function resolveLibraryIdFromFields(
    libraryId: unknown,
    libraryRef: unknown,
    customResolve?: ScrubToolReturnOptions['resolveLibraryId']
): number | null {
    const rawId = typeof libraryId === 'number' ? libraryId : null;
    const rawRef = typeof libraryRef === 'string' && libraryRef.length > 0 ? libraryRef : null;
    if (rawId === EXTERNAL_FILE_LIBRARY_SENTINEL) return EXTERNAL_FILE_LIBRARY_SENTINEL;
    if (customResolve) {
        return customResolve({ library_id: rawId, library_ref: rawRef });
    }
    if (rawRef) {
        // When a portable library_ref is present, it is authoritative: never fall
        // back to a stale device-local library_id if the ref cannot resolve here.
        if (!parseLibraryRef(rawRef)) return null;
        const parsed = resolveObjectIdReference(`${rawRef}-DUMMY000`);
        return parsed && parsed.library_id !== UNRESOLVED_LIBRARY_ID ? parsed.library_id : null;
    }
    return rawId;
}

function resolveLibrarySelector(
    selector: unknown,
    options: Pick<ScrubToolReturnOptions, 'resolveLibraryId' | 'resolveLibraryName'>
): number | null | 'unscoped' {
    if (selector === undefined || selector === null) return 'unscoped';
    if (typeof selector === 'number') return selector;
    if (typeof selector !== 'string') return 'unscoped';
    const trimmed = selector.trim();
    if (!trimmed) return 'unscoped';
    if (parseLibraryRef(trimmed)) {
        return resolveLibraryIdFromFields(null, trimmed, options.resolveLibraryId);
    }
    if (/^[1-9][0-9]*$/.test(trimmed)) {
        return parseInt(trimmed, 10);
    }
    if (options.resolveLibraryName) {
        return options.resolveLibraryName(trimmed);
    }
    return null;
}

function resolveObjectIdString(
    rawId: string,
    customResolve?: ScrubToolReturnOptions['resolveLibraryId']
): { libraryId: number | null } | null {
    const trimmed = rawId.trim();
    if (!trimmed) return null;
    if (/^ext-/i.test(trimmed)) {
        return { libraryId: EXTERNAL_FILE_LIBRARY_SENTINEL };
    }
    const parsed = parseItemReference(trimmed);
    if (!parsed) return null;
    if (parsed.library_ref) {
        if (customResolve) {
            return { libraryId: customResolve({ library_id: null, library_ref: parsed.library_ref }) };
        }
        const resolved = resolveObjectIdReference(trimmed);
        return {
            libraryId: resolved && resolved.library_id !== UNRESOLVED_LIBRARY_ID ? resolved.library_id : null,
        };
    }
    return { libraryId: parsed.library_id ?? null };
}

type RecordScope = 'allowed' | 'excluded' | 'unscoped';

function inspectRecordScope(
    record: Record<string, unknown>,
    options: ScrubToolReturnOptions,
    treatBareIdAsLibrary = false
): RecordScope {
    let sawPermitted = false;

    if (treatBareIdAsLibrary && typeof record.id === 'number') {
        const libraryId = resolveLibraryIdFromFields(record.id, record.library_ref, options.resolveLibraryId);
        if (!isPermittedLibraryId(libraryId, options.isLibrarySearchable)) return 'excluded';
        sawPermitted = true;
    }

    const hasExplicitLibraryField =
        ('library_id' in record && record.library_id !== undefined && record.library_id !== null) ||
        (typeof record.library_ref === 'string' && record.library_ref.length > 0);
    if (hasExplicitLibraryField) {
        const libraryId = resolveLibraryIdFromFields(record.library_id, record.library_ref, options.resolveLibraryId);
        if (!isPermittedLibraryId(libraryId, options.isLibrarySearchable)) return 'excluded';
        sawPermitted = true;
    }

    if ('library' in record && record.library !== undefined && record.library !== null) {
        const resolved = resolveLibrarySelector(record.library, options);
        if (resolved !== 'unscoped') {
            if (!isPermittedLibraryId(resolved, options.isLibrarySearchable)) return 'excluded';
            sawPermitted = true;
        }
    }

    if (options.resolveLibraryName && typeof record.library_name === 'string' && record.library_name.trim().length > 0) {
        const resolvedByName = options.resolveLibraryName(record.library_name);
        if (resolvedByName !== null && !isPermittedLibraryId(resolvedByName, options.isLibrarySearchable)) {
            return 'excluded';
        }
    }

    for (const field of OBJECT_ID_FIELDS) {
        const value = record[field];
        if (typeof value !== 'string') continue;
        const resolved = resolveObjectIdString(value, options.resolveLibraryId);
        if (!resolved) continue;
        if (!isPermittedLibraryId(resolved.libraryId, options.isLibrarySearchable)) return 'excluded';
        sawPermitted = true;
    }

    if (!treatBareIdAsLibrary && typeof record.id === 'string') {
        const resolved = resolveObjectIdString(record.id, options.resolveLibraryId);
        if (resolved) {
            if (!isPermittedLibraryId(resolved.libraryId, options.isLibrarySearchable)) return 'excluded';
            sawPermitted = true;
        }
    }

    for (const field of CITATION_REF_FIELDS) {
        const ref = record[field];
        if (!isRecord(ref)) continue;
        if (ref.kind === 'external' || ref.kind === 'external_file') {
            sawPermitted = true;
            continue;
        }
        if (ref.kind === 'zotero') {
            const libraryId = resolveLibraryIdFromFields(ref.library_id, ref.library_ref, options.resolveLibraryId);
            if (!isPermittedLibraryId(libraryId, options.isLibrarySearchable)) return 'excluded';
            sawPermitted = true;
        }
    }

    for (const field of NESTED_RECORD_FIELDS) {
        const nested = record[field];
        if (!isRecord(nested)) continue;
        const nestedScope = inspectRecordScope(nested, options, false);
        if (nestedScope === 'excluded') return 'excluded';
        if (nestedScope === 'allowed') sawPermitted = true;
    }

    return sawPermitted ? 'allowed' : 'unscoped';
}

function areAllArrayTargetsExcluded(
    entries: unknown[],
    resolveEntry: (entry: unknown) => number | null | 'unscoped',
    isLibrarySearchable: (id: number) => boolean
): boolean {
    let allowed = 0;
    let excluded = 0;
    for (const entry of entries) {
        const resolved = resolveEntry(entry);
        if (resolved === 'unscoped') continue;
        if (isPermittedLibraryId(resolved, isLibrarySearchable)) allowed++;
        else excluded++;
    }
    return allowed === 0 && excluded > 0;
}

/**
 * True when a tool-call's target arguments resolve strictly to excluded libraries
 * (including `library`, `libraries_filter`, `item_ids`, `attachment_ids`, and `file`).
 */
export function isToolCallArgsExcluded(
    args: Record<string, unknown> | undefined,
    options: Omit<ScrubToolReturnOptions, 'toolCallArgs' | 'mode'>
): boolean {
    if (!args) return false;
    if (inspectRecordScope(args, options, false) === 'excluded') return true;

    for (const field of ARG_LIBRARY_ARRAY_FIELDS) {
        const value = args[field];
        if (Array.isArray(value) && areAllArrayTargetsExcluded(
            value,
            (entry) => resolveLibrarySelector(entry, options),
            options.isLibrarySearchable
        )) {
            return true;
        }
    }

    for (const field of ARG_OBJECT_ID_ARRAY_FIELDS) {
        const value = args[field];
        if (Array.isArray(value) && areAllArrayTargetsExcluded(
            value,
            (entry) => {
                if (typeof entry !== 'string') return 'unscoped';
                const resolved = resolveObjectIdString(entry, options.resolveLibraryId);
                return resolved ? resolved.libraryId : 'unscoped';
            },
            options.isLibrarySearchable
        )) {
            return true;
        }
    }

    return false;
}

/**
 * Strips excluded entries from mixed array tool arguments (`libraries_filter`, `item_ids`, `attachment_ids`)
 * so UI request chips / label enrichment do not reveal excluded identifiers.
 */
export function scrubToolCallArgs(
    args: Record<string, unknown>,
    options: Omit<ScrubToolReturnOptions, 'toolCallArgs' | 'mode'>
): Record<string, unknown> {
    let next: Record<string, unknown> | null = null;
    for (const field of ARG_LIBRARY_ARRAY_FIELDS) {
        const value = args[field];
        if (!Array.isArray(value)) continue;
        const filtered = value.filter((entry) => {
            const resolved = resolveLibrarySelector(entry, options);
            return resolved === 'unscoped' || isPermittedLibraryId(resolved, options.isLibrarySearchable);
        });
        if (filtered.length !== value.length) {
            next = next ?? { ...args };
            next[field] = filtered;
        }
    }
    for (const field of ARG_OBJECT_ID_ARRAY_FIELDS) {
        const value = args[field];
        if (!Array.isArray(value)) continue;
        const filtered = value.filter((entry) => {
            if (typeof entry !== 'string') return true;
            const resolved = resolveObjectIdString(entry, options.resolveLibraryId);
            return !resolved || isPermittedLibraryId(resolved.libraryId, options.isLibrarySearchable);
        });
        if (filtered.length !== value.length) {
            next = next ?? { ...args };
            next[field] = filtered;
        }
    }
    return next ?? args;
}

interface ScrubResult<T> {
    value: T;
    whollyExcluded: boolean;
    removed: number;
}

function adjustRecordCounts(record: Record<string, unknown>, removed: number, remainingPrimary: number | null): void {
    if (removed <= 0) return;
    for (const key of COUNT_FIELDS) {
        const current = record[key];
        if (typeof current !== 'number' || !Number.isFinite(current)) continue;
        const decremented = Math.max(0, current - removed);
        if ((key === 'returned' || key === 'shown') && remainingPrimary !== null) {
            record[key] = Math.min(decremented, remainingPrimary);
        } else {
            record[key] = decremented;
        }
    }
}

function scrubArrayEntries(
    entries: unknown[],
    key: string,
    options: ScrubToolReturnOptions,
    emptiedExternalIds?: Set<string>
): { items: unknown[]; removed: number; droppedExcluded: boolean; survivingExternal: number } {
    const treatBareIdAsLibrary = LIBRARY_ENTRY_ARRAY_KEYS.has(key);
    const items: unknown[] = [];
    let removed = 0;
    let droppedExcluded = false;
    let survivingExternal = 0;

    for (const entry of entries) {
        if (key === 'not_found' && typeof entry === 'string') {
            const resolved = resolveObjectIdString(entry, options.resolveLibraryId);
            if (resolved && !isPermittedLibraryId(resolved.libraryId, options.isLibrarySearchable)) {
                removed++;
                droppedExcluded = true;
                continue;
            }
            items.push(entry);
            continue;
        }

        if (!isRecord(entry)) {
            items.push(entry);
            continue;
        }

        const scope = inspectRecordScope(entry, options, treatBareIdAsLibrary);
        if (scope === 'excluded') {
            removed++;
            droppedExcluded = true;
            continue;
        }

        const scrubbed = scrubRecord(entry, options, 0, emptiedExternalIds);
        if (scrubbed.whollyExcluded) {
            removed++;
            droppedExcluded = true;
            continue;
        }

        if (key === 'references' || key === 'results' || key === 'extra_snapshots' || key === 'supplemental_data') {
            survivingExternal++;
        }
        items.push(scrubbed.value);
    }

    return { items, removed, droppedExcluded, survivingExternal };
}

function scrubRecord(
    record: Record<string, unknown>,
    options: ScrubToolReturnOptions,
    inheritedRemovedCount = 0,
    emptiedExternalIds?: Set<string>
): ScrubResult<Record<string, unknown>> {
    if (inspectRecordScope(record, options, false) === 'excluded') {
        return { value: record, whollyExcluded: true, removed: 1 };
    }

    const next: Record<string, unknown> = { ...record };
    let totalRemoved = 0;
    let droppedExcluded = false;
    let primaryBefore = 0;
    let primaryAfter = 0;
    let notFoundBefore = 0;
    let notFoundAfter = 0;
    let survivingExternal = 0;

    for (const [key, value] of Object.entries(record)) {
        if (Array.isArray(value) && (PRIMARY_ARRAY_KEYS.has(key) || AUXILIARY_ARRAY_KEYS.has(key))) {
            const { items, removed, droppedExcluded: arrDropped, survivingExternal: ext } = scrubArrayEntries(
                value,
                key,
                options,
                emptiedExternalIds
            );
            next[key] = items;
            totalRemoved += removed;
            if (arrDropped) droppedExcluded = true;
            survivingExternal += ext;

            if (PRIMARY_ARRAY_KEYS.has(key)) {
                primaryBefore += value.length;
                primaryAfter += items.length;
            } else if (key === 'not_found') {
                notFoundBefore += value.length;
                notFoundAfter += items.length;
            } else if ((key === 'library_items' || key === 'matched_items') && value.length > 0 && items.length === 0) {
                if ('already_in_library' in next) {
                    next.already_in_library = false;
                }
                if (typeof next.external_id === 'string' && emptiedExternalIds) {
                    emptiedExternalIds.add(next.external_id);
                }
            }
            continue;
        }

        if (isRecord(value) && NESTED_CONTAINER_FIELDS.includes(key as (typeof NESTED_CONTAINER_FIELDS)[number])) {
            const nested = scrubRecord(value, options, 0, emptiedExternalIds);
            if (nested.whollyExcluded) {
                if (key === 'table') {
                    return { value: next, whollyExcluded: true, removed: totalRemoved + nested.removed };
                }
                delete next[key];
                droppedExcluded = true;
                totalRemoved += nested.removed;
            } else {
                next[key] = nested.value;
            }
        }
    }

    const effectiveRemoved = totalRemoved > 0 ? totalRemoved : inheritedRemovedCount;
    const remainingPrimary = primaryBefore > 0 ? primaryAfter : null;
    adjustRecordCounts(next, effectiveRemoved, remainingPrimary);

    const primaryEmptied = droppedExcluded && primaryBefore > 0 && primaryAfter === 0 && survivingExternal === 0;
    const notFoundEmptied =
        droppedExcluded && primaryBefore === 0 && notFoundBefore > 0 && notFoundAfter === 0 && survivingExternal === 0;

    return {
        value: next,
        whollyExcluded: primaryEmptied || notFoundEmptied,
        removed: totalRemoved,
    };
}

function clearEmptiedExternalInReferences(value: unknown, emptiedExternalIds: ReadonlySet<string>): unknown {
    if (emptiedExternalIds.size === 0 || !isRecord(value)) return value;
    let changed = false;
    const next: Record<string, unknown> = { ...value };

    for (const listKey of ['references', 'items'] as const) {
        const list = value[listKey];
        if (!Array.isArray(list)) continue;
        let listChanged = false;
        const mapped = list.map((entry) => {
            if (!isRecord(entry) || typeof entry.external_id !== 'string' || !emptiedExternalIds.has(entry.external_id)) {
                return entry;
            }
            if ('already_in_library' in entry && entry.already_in_library !== false) {
                listChanged = true;
                return { ...entry, already_in_library: false };
            }
            return entry;
        });
        if (listChanged) {
            next[listKey] = mapped;
            changed = true;
        }
    }

    return changed ? next : value;
}

function excludedErrorPayload(): Record<string, string> {
    return {
        error: OMITTED_EXCLUDED_TOOL_RESULT_ERROR,
        error_code: 'library_excluded',
    };
}

function scrubMetadata(
    metadata: Record<string, unknown> | undefined,
    options: ScrubToolReturnOptions,
    contentRemoved: number,
    emptiedExternalIds: Set<string>
): Record<string, unknown> | undefined {
    if (!metadata || !isRecord(metadata)) return metadata;
    const next: Record<string, unknown> = { ...metadata };

    if (isRecord(metadata.summary)) {
        const scrubbedSummary = scrubRecord(metadata.summary, options, contentRemoved, emptiedExternalIds);
        if (scrubbedSummary.whollyExcluded) {
            delete next.summary;
        } else {
            next.summary = scrubbedSummary.value;
        }
    }

    if (Array.isArray(metadata.supplemental_data)) {
        next.supplemental_data = scrubArrayEntries(
            metadata.supplemental_data,
            'supplemental_data',
            options,
            emptiedExternalIds
        ).items;
    } else if (isRecord(metadata.supplemental_data)) {
        const scrubbedSupp = scrubRecord(metadata.supplemental_data, options, contentRemoved, emptiedExternalIds);
        if (scrubbedSupp.whollyExcluded) {
            delete next.supplemental_data;
        } else {
            next.supplemental_data = scrubbedSupp.value;
        }
    }

    if (isRecord(metadata.view)) {
        const scrubbedView = scrubRecord(metadata.view, options, contentRemoved, emptiedExternalIds);
        if (scrubbedView.whollyExcluded) {
            delete next.view;
        } else {
            next.view = clearEmptiedExternalInReferences(scrubbedView.value, emptiedExternalIds);
        }
    }

    if (Array.isArray(metadata.citations)) {
        next.citations = scrubArrayEntries(metadata.citations, 'citations', options, emptiedExternalIds).items;
    }

    return next;
}

function scrubStructuredValue(
    value: unknown,
    options: ScrubToolReturnOptions,
    emptiedExternalIds?: Set<string>
): ScrubResult<unknown> {
    if (isRecord(value)) {
        return scrubRecord(value, options, 0, emptiedExternalIds);
    }
    if (Array.isArray(value)) {
        const { items, removed, droppedExcluded } = scrubArrayEntries(value, 'items', options, emptiedExternalIds);
        return {
            value: items,
            whollyExcluded: droppedExcluded && value.length > 0 && items.length === 0,
            removed,
        };
    }
    return { value, whollyExcluded: false, removed: 0 };
}

function tryParseJson(raw: string): { parsed: unknown; ok: boolean } {
    try {
        return { parsed: JSON.parse(raw), ok: true };
    } catch {
        return { parsed: undefined, ok: false };
    }
}

/**
 * Removes or masks tool-return payload data whose Zotero library is outside `isLibrarySearchable`.
 * Preserves external files (`ext-` / `library_id: -1`) and external search references.
 */
export function scrubToolReturnPart(part: ToolReturnPart, options: ScrubToolReturnOptions): ToolReturnPart | null {
    const mode = options.mode ?? 'replay';
    const isStringContent = typeof part.content === 'string';
    const argsExcluded = isToolCallArgsExcluded(options.toolCallArgs, options);
    const summaryExcluded =
        isRecord(part.metadata) && isRecord(part.metadata.summary)
            ? inspectRecordScope(part.metadata.summary, options, false) === 'excluded'
            : false;

    const finishExcluded = (): ToolReturnPart | null => {
        if (mode === 'ui') return null;
        return {
            ...part,
            content: isStringContent ? JSON.stringify(excludedErrorPayload()) : excludedErrorPayload(),
            metadata: undefined,
        };
    };

    if (argsExcluded || summaryExcluded) {
        return finishExcluded();
    }

    const emptiedExternalIds = new Set<string>();
    const parsedString = isStringContent ? tryParseJson(part.content) : null;
    if (parsedString && !parsedString.ok) {
        return {
            ...part,
            metadata: mode === 'replay' ? undefined : scrubMetadata(part.metadata, options, 0, emptiedExternalIds),
        };
    }

    const structuredInput = parsedString ? parsedString.parsed : part.content;
    const scrubbed = scrubStructuredValue(structuredInput, options, emptiedExternalIds);
    if (scrubbed.whollyExcluded) return finishExcluded();

    const scrubbedMetadata = scrubMetadata(part.metadata, options, scrubbed.removed, emptiedExternalIds);
    const finalStructured = clearEmptiedExternalInReferences(scrubbed.value, emptiedExternalIds);

    const scrubbedContent = isStringContent
        ? typeof structuredInput === 'object' && structuredInput !== null
            ? JSON.stringify(finalStructured)
            : part.content
        : finalStructured;

    return {
        ...part,
        content: scrubbedContent,
        metadata: mode === 'replay' ? undefined : scrubbedMetadata,
    };
}

export { estimateTokens };

/**
 * A stored call's arguments, replayable as-is. Arguments that were not a JSON
 * object when the model sent them (the call was refused, never run) replay as
 * `{}`: strict servers reject a transcript with invalid tool-call arguments.
 */
function toolCallArgs(part: ToolCallPart): { args: Record<string, unknown>; rawArgs: string } {
    if (isRecord(part.args)) return { args: part.args, rawArgs: JSON.stringify(part.args) };
    if (typeof part.args === 'string') {
        try {
            const parsed: unknown = JSON.parse(part.args);
            if (isRecord(parsed)) return { args: parsed, rawArgs: part.args };
        } catch {
            // Replayed as an empty object below.
        }
    }
    return { args: {}, rawArgs: '{}' };
}

/** The text a tool return carried to the model when it was first produced. */
function toolReturnText(part: ToolReturnPart): string {
    if (typeof part.content === 'string') return part.content;
    if (isRecord(part.content)) {
        return JSON.stringify(
            Object.fromEntries(Object.entries(part.content).filter(([key]) => !TRANSCRIPT_OMITTED_FIELDS.has(key)))
        );
    }
    return JSON.stringify(part.content ?? null);
}

/** Whether `part` carries the `library_excluded` masking envelope. */
function isExcludedLibraryReturn(part: ToolReturnPart): boolean {
    if (isRecord(part.content)) {
        return part.content.error_code === 'library_excluded';
    }
    if (typeof part.content === 'string') {
        const parsed = tryParseJson(part.content);
        return parsed.ok && isRecord(parsed.parsed) && parsed.parsed.error_code === 'library_excluded';
    }
    return false;
}

/**
 * Redacts or filters tool-call replay arguments against the searchable library
 * scope so excluded identifiers never leak in `assistant.toolCalls`.
 */
function replayToolCallArgs(
    parsedArgs: { args: Record<string, unknown>; rawArgs: string },
    scrubbedReturn: ToolReturnPart,
    scope: Pick<ScrubToolReturnOptions, 'isLibrarySearchable' | 'resolveLibraryId' | 'resolveLibraryName'>
): { args: Record<string, unknown>; rawArgs: string } {
    if (isToolCallArgsExcluded(parsedArgs.args, scope) || isExcludedLibraryReturn(scrubbedReturn)) {
        return { args: {}, rawArgs: '{}' };
    }
    const scrubbedArgs = scrubToolCallArgs(parsedArgs.args, scope);
    if (scrubbedArgs === parsedArgs.args) return parsedArgs;
    return { args: scrubbedArgs, rawArgs: JSON.stringify(scrubbedArgs) };
}

/** One run's messages, or an empty list when the run has no user message. */
function runMessages(
    run: AgentRun,
    scope: Pick<ScrubToolReturnOptions, 'isLibrarySearchable' | 'resolveLibraryId' | 'resolveLibraryName'>
): LlmMessage[] {
    if (!run.user_prompt || (run.user_prompt.content ?? '').trim().length === 0) return [];
    const prompt = renderUserPrompt(scopePromptToLibraries(run.user_prompt, scope.isLibrarySearchable));

    const returns = new Map<string, ToolReturnPart>();
    for (const message of run.model_messages ?? []) {
        if (message.kind !== 'request') continue;
        for (const part of message.parts) {
            if (part.part_kind === 'tool-return') returns.set(part.tool_call_id, part);
        }
    }

    const messages: LlmMessage[] = [{ role: 'user', content: prompt }];
    for (const message of run.model_messages ?? []) {
        if (message.kind !== 'response') continue;
        let text = '';
        const calls: ToolCallPart[] = [];
        for (const part of message.parts) {
            if (part.part_kind === 'text') text += part.content;
            else if (part.part_kind === 'tool-call' && returns.has(part.tool_call_id)) calls.push(part);
        }
        if (text.length === 0 && calls.length === 0) continue;

        const preparedCalls = calls.map((call) => {
            const parsedArgs = toolCallArgs(call);
            const rawReturn = returns.get(call.tool_call_id)!;
            const scrubbedReturn =
                scrubToolReturnPart(rawReturn, {
                    isLibrarySearchable: scope.isLibrarySearchable,
                    resolveLibraryId: scope.resolveLibraryId,
                    resolveLibraryName: scope.resolveLibraryName,
                    toolCallArgs: parsedArgs.args,
                    mode: 'replay',
                }) ?? rawReturn;
            return {
                call,
                replayedArgs: replayToolCallArgs(parsedArgs, scrubbedReturn, scope),
                scrubbedReturn,
            };
        });

        messages.push({
            role: 'assistant',
            content: text,
            ...(preparedCalls.length > 0
                ? {
                      toolCalls: preparedCalls.map(({ call, replayedArgs }) => ({
                          id: call.tool_call_id,
                          name: call.tool_name,
                          ...replayedArgs,
                          parseError: null,
                      })),
                  }
                : {}),
        });
        for (const { call, scrubbedReturn } of preparedCalls) {
            messages.push({
                role: 'tool',
                content: toolReturnText(scrubbedReturn),
                toolCallId: call.tool_call_id,
            });
        }
    }
    return messages;
}

/**
 * Build the history for a new run from the thread's earlier runs, oldest
 * first. Only runs belonging to `threadId` are used; a new thread (null) has
 * no history.
 */
export function buildRunHistory(
    runs: readonly AgentRun[],
    threadId: string | null,
    options: RunHistoryOptions = {}
): LlmMessage[] {
    if (threadId === null) return [];
    const scope = {
        isLibrarySearchable: options.isLibrarySearchable ?? (() => false),
        resolveLibraryId: options.resolveLibraryId,
        resolveLibraryName: options.resolveLibraryName,
    };
    const groups = runs
        .filter((run) => run.thread_id === threadId)
        .map((run) => runMessages(run, scope))
        .filter((group) => group.length > 0);

    const contextWindow = options.contextWindow;
    if (contextWindow && contextWindow > 0 && groups.length > 0) {
        const budget = Math.floor(contextWindow * HISTORY_CONTEXT_SHARE);
        let total = groups.reduce((sum, group) => sum + estimateTokens(group), 0);
        while (groups.length > 1 && total > budget) {
            total -= estimateTokens(groups.shift()!);
        }
        // The latest run is always kept, so a follow-up still has the
        // exchange it follows; its tool results give way first.
        if (total > budget) groups[0] = elideToolResults(groups[0], budget);
    }
    return groups.flat();
}
