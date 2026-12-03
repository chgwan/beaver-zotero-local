/**
 * Tests for the collection scoping of handleItemSearchByTopicRequest: the
 * collections filter is resolved to an item allowlist and validated before
 * reporting local-mode unavailability — and a filter that resolves to no
 * usable collection is reported as an error rather than as an empty result.
 * Resolving the filter itself is covered by collectionScope.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@beaver/agent-core/platform/logger', () => ({
    logger: vi.fn(),
}));

vi.mock('../../../src/services/agentDataProvider/utils', () => ({
    resolveCollectionsFilter: vi.fn(),
    collectionsFilterError: vi.fn(),
    getCollectionScopeItemIds: vi.fn(),
    getSearchableLibraryIds: vi.fn(() => [1]),
    resolveLibrariesFilter: vi.fn(() => ({ libraryIds: [1], unresolved: [], excluded: [] })),
    librariesFilterError: vi.fn(() => null),
    resolveTagsFilter: vi.fn(async () => ({ tags: [], unresolved: [] })),
    tagsFilterError: vi.fn(() => null),
}));

import type { WSItemSearchByTopicRequest } from '@beaver/agent-core/protocol/agentProtocol';
import { handleItemSearchByTopicRequest } from '../../../src/services/agentDataProvider/handleItemSearchByTopicRequest';
import {
    collectionsFilterError,
    getCollectionScopeItemIds,
    resolveCollectionsFilter,
} from '../../../src/services/agentDataProvider/utils';

function makeRequest(overrides: Partial<WSItemSearchByTopicRequest> = {}): WSItemSearchByTopicRequest {
    return {
        type: 'item_search_by_topic_request',
        request_id: 'req-1',
        topic_query: 'climate adaptation',
        limit: 10,
        ...overrides,
    } as WSItemSearchByTopicRequest;
}

const collection = { id: 7, key: 'COLL7', libraryID: 1 };

describe('handleItemSearchByTopicRequest collection scoping', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(collectionsFilterError).mockReturnValue(null);
        vi.mocked(resolveCollectionsFilter).mockReturnValue({
            collections: [],
            unresolved: [],
            outOfScope: [],
        });
        (globalThis as any).Zotero = {
            Beaver: { db: {} },
            Collections: { get: vi.fn(() => null) },
            Items: { getAsync: vi.fn(async () => []), loadDataTypes: vi.fn(async () => undefined) },
        };
    });

    it('returns an error and skips collection item loading when the collections filter resolves to nothing', async () => {
        vi.mocked(resolveCollectionsFilter).mockReturnValue({
            collections: [],
            unresolved: ['Nonexistent'],
            outOfScope: [],
        });
        vi.mocked(collectionsFilterError).mockReturnValue({
            message: 'Collection not found: "Nonexistent". Use list_collections to discover the available collections.',
            error_code: 'collection_not_found',
        });

        const response = await handleItemSearchByTopicRequest(
            makeRequest({ collections_filter: ['Nonexistent'] })
        );

        expect(response.items).toEqual([]);
        expect(response.error).toContain('Collection not found: "Nonexistent"');
        expect(response.error_code).toBe('collection_not_found');
        expect(response.timing).toBeDefined();
        expect(getCollectionScopeItemIds).not.toHaveBeenCalled();
    });

    it('reports an excluded library rather than a missing collection', async () => {
        vi.mocked(resolveCollectionsFilter).mockReturnValue({
            collections: [],
            unresolved: [],
            outOfScope: [{ input: 'ABCD1234', name: 'Private', libraryId: 42 }],
        });
        vi.mocked(collectionsFilterError).mockReturnValue({
            message: 'The library "Excluded" is excluded from Beaver.',
            error_code: 'library_not_searchable',
        });

        const response = await handleItemSearchByTopicRequest(
            makeRequest({ collections_filter: ['ABCD1234'] })
        );

        expect(response.error_code).toBe('library_not_searchable');
        expect(response.error).not.toContain('Private');
    });

    it('returns no items and no error when the collection scope holds no items', async () => {
        vi.mocked(resolveCollectionsFilter).mockReturnValue({
            collections: [collection],
            unresolved: [],
            outOfScope: [],
        });
        vi.mocked(getCollectionScopeItemIds).mockResolvedValue([]);

        const response = await handleItemSearchByTopicRequest(
            makeRequest({ collections_filter: ['Empty'] })
        );

        expect(response.items).toEqual([]);
        expect(response.error ?? null).toBeNull();
        expect(response.timing).toBeDefined();
        expect(getCollectionScopeItemIds).toHaveBeenCalledWith([collection]);
    });

    it('resolves the collection scope item IDs before reporting local-mode unavailability', async () => {
        vi.mocked(resolveCollectionsFilter).mockReturnValue({
            collections: [collection],
            unresolved: [],
            outOfScope: [],
        });
        vi.mocked(getCollectionScopeItemIds).mockResolvedValue([11, 22, 33]);

        const response = await handleItemSearchByTopicRequest(makeRequest({ collections_filter: ['Reading'] }));

        expect(resolveCollectionsFilter).toHaveBeenCalledWith(['Reading'], [1]);
        expect(getCollectionScopeItemIds).toHaveBeenCalledWith([collection]);
        expect(response.items).toEqual([]);
        expect(response.error_code).toBe('internal_error');
        expect(response.error).toContain('unavailable in local mode');
    });

    it('does not resolve collections when no collections filter is requested', async () => {
        const response = await handleItemSearchByTopicRequest(makeRequest());

        expect(resolveCollectionsFilter).not.toHaveBeenCalled();
        expect(getCollectionScopeItemIds).not.toHaveBeenCalled();
        expect(response.items).toEqual([]);
        expect(response.error_code).toBe('internal_error');
    });
});
