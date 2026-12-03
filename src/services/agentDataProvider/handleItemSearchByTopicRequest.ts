/**
 * Agent Data Provider — topic search handler.
 *
 * Semantic topic search depended on cloud embeddings and is unavailable in
 * local mode. Input, library, collection, and tag scoping validation still run
 * before reporting local-mode unavailability so callers get accurate filter
 * diagnostics.
 */

import { logger } from '@beaver/agent-core/platform/logger';
import {
    WSItemSearchByTopicRequest,
    WSItemSearchByTopicResponse,
} from '@beaver/agent-core/protocol/agentProtocol';
import {
    collectionsFilterError,
    getCollectionScopeItemIds,
    getSearchableLibraryIds,
    librariesFilterError,
    resolveCollectionsFilter,
    resolveLibrariesFilter,
    resolveTagsFilter,
    tagsFilterError,
} from '../agentDataProvider/utils';

/**
 * Handle item_search_by_topic_request event.
 * Validates library/collection/tag scoping and returns a local-mode
 * unavailable response since cloud semantic search has been removed.
 */
export async function handleItemSearchByTopicRequest(
    request: WSItemSearchByTopicRequest
): Promise<WSItemSearchByTopicResponse> {
    const startTime = Date.now();
    const unresolvedCollections: string[] = [];

    if (!Zotero.Beaver?.db) {
        logger('handleItemSearchByTopicRequest: Database not available', 1);
        return {
            type: 'item_search_by_topic',
            ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
            request_id: request.request_id,
            items: [],
            timing: {
                total_ms: Date.now() - startTime,
                item_count: 0,
                attachment_count: 0,
            },
        };
    }

    // Get searchable library IDs. An explicit libraries_filter is resolved even
    // when none are searchable, so the model is told the library is excluded
    // instead of reading an empty result as "that library holds nothing".
    const searchableLibraryIds = getSearchableLibraryIds();
    if (searchableLibraryIds.length === 0 && !request.libraries_filter?.length) {
        logger('handleItemSearchByTopicRequest: no searchable libraries available', 1);
        return {
            type: 'item_search_by_topic',
            ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
            request_id: request.request_id,
            items: [],
            timing: {
                total_ms: Date.now() - startTime,
                item_count: 0,
                attachment_count: 0,
            },
        };
    }

    // Resolve library IDs from filter, intersecting with searchable libraries.
    let libraryIds: number[] = [...searchableLibraryIds];
    if (request.libraries_filter && request.libraries_filter.length > 0) {
        const resolution = resolveLibrariesFilter(request.libraries_filter);
        const filterError = librariesFilterError(resolution);
        if (filterError) {
            logger(`handleItemSearchByTopicRequest: ${filterError.message}`, 1);
            return {
                type: 'item_search_by_topic',
                ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
                request_id: request.request_id,
                items: [],
                error: filterError.message,
                error_code: filterError.error_code,
                timing: {
                    total_ms: Date.now() - startTime,
                    item_count: 0,
                    attachment_count: 0,
                },
            };
        }

        libraryIds = resolution.libraryIds;
    }

    // Resolve collections_filter and check its scope before reporting unavailability.
    if (request.collections_filter && request.collections_filter.length > 0) {
        const resolution = resolveCollectionsFilter(request.collections_filter, libraryIds);
        unresolvedCollections.push(...resolution.unresolved);

        const filterError = collectionsFilterError(resolution);
        if (filterError) {
            logger(`handleItemSearchByTopicRequest: ${filterError.message}`, 1);
            return {
                type: 'item_search_by_topic',
                ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
                request_id: request.request_id,
                items: [],
                error: filterError.message,
                error_code: filterError.error_code,
                timing: {
                    total_ms: Date.now() - startTime,
                    item_count: 0,
                    attachment_count: 0,
                },
            };
        }

        const collectionItemIds = await getCollectionScopeItemIds(resolution.collections);
        if (collectionItemIds.length === 0) {
            logger(`handleItemSearchByTopicRequest: collections_filter resolved to ${resolution.collections.length} collections holding no items`, 1);
            return {
                type: 'item_search_by_topic',
                ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
                request_id: request.request_id,
                items: [],
                timing: {
                    total_ms: Date.now() - startTime,
                    item_count: 0,
                    attachment_count: 0,
                },
            };
        }
    }

    // Resolve tags_filter before reporting unavailability so unknown tags still error.
    const tagsFilter = request.tags_filter ?? [];
    if (tagsFilter.length > 0) {
        const resolution = await resolveTagsFilter(tagsFilter, libraryIds);

        const filterError = tagsFilterError(resolution);
        if (filterError) {
            logger(`handleItemSearchByTopicRequest: ${filterError.message}`, 1);
            return {
                type: 'item_search_by_topic',
                ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
                request_id: request.request_id,
                items: [],
                error: filterError.message,
                error_code: filterError.error_code,
                timing: {
                    total_ms: Date.now() - startTime,
                    item_count: 0,
                    attachment_count: 0,
                },
            };
        }

        if (resolution.tags.length === 0) {
            logger('handleItemSearchByTopicRequest: tags_filter resolved to no tags', 1);
            return {
                type: 'item_search_by_topic',
                ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
                request_id: request.request_id,
                items: [],
                timing: {
                    total_ms: Date.now() - startTime,
                    item_count: 0,
                    attachment_count: 0,
                },
            };
        }
    }

    logger('handleItemSearchByTopicRequest: Semantic topic search is unavailable in local mode', 1);
    return {
        type: 'item_search_by_topic',
        ...(unresolvedCollections.length ? { unresolved_collections: unresolvedCollections } : {}),
        request_id: request.request_id,
        items: [],
        error: 'Semantic topic search is unavailable in local mode.',
        error_code: 'internal_error',
        timing: {
            total_ms: Date.now() - startTime,
            item_count: 0,
            attachment_count: 0,
        },
    };
}
