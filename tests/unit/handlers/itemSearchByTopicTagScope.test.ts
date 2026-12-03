/**
 * Tests for the tag scoping of handleItemSearchByTopicRequest: a tags_filter is
 * resolved and validated before reporting local-mode unavailability, so an
 * entry that matches no existing tag is reported as an error rather than as an
 * empty or unavailable result. Resolving the filter itself is covered by
 * resolveTagsFilter.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@beaver/agent-core/platform/logger', () => ({
    logger: vi.fn(),
}));

vi.mock('../../../src/services/agentDataProvider/utils', () => ({
    resolveCollectionsFilter: vi.fn(),
    collectionsFilterError: vi.fn(() => null),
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
    resolveTagsFilter,
    tagsFilterError,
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

describe('handleItemSearchByTopicRequest tag scoping', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(tagsFilterError).mockReturnValue(null);
        vi.mocked(resolveTagsFilter).mockResolvedValue({ tags: [], unresolved: [] });
        (globalThis as any).Zotero = {
            Beaver: { db: {} },
            Collections: { get: vi.fn(() => null) },
            Items: { getAsync: vi.fn(async () => []), loadDataTypes: vi.fn(async () => undefined) },
        };
    });

    it('resolves the filter against the searched libraries', async () => {
        vi.mocked(resolveTagsFilter).mockResolvedValue({ tags: ['Economics'], unresolved: [] });

        const response = await handleItemSearchByTopicRequest(makeRequest({ tags_filter: ['economics'] }));

        expect(resolveTagsFilter).toHaveBeenCalledWith(['economics'], [1]);
        expect(response.items).toEqual([]);
        expect(response.error_code).toBe('internal_error');
    });

    it('returns an error when no tag exists', async () => {
        vi.mocked(resolveTagsFilter).mockResolvedValue({
            tags: [],
            unresolved: [{ input: 'econimics', suggestions: ['Economics'] }],
        });
        vi.mocked(tagsFilterError).mockReturnValue({
            message: 'Tag not found: "econimics" (did you mean "Economics"?).',
            error_code: 'tag_not_found',
        });

        const response = await handleItemSearchByTopicRequest(
            makeRequest({ tags_filter: ['econimics'] })
        );

        expect(response.items).toEqual([]);
        expect(response.error_code).toBe('tag_not_found');
        expect(response.error).toContain('did you mean "Economics"');
        expect(response.timing).toBeDefined();
    });

    it('returns no results rather than unavailable when tags_filter resolved to nothing without error', async () => {
        vi.mocked(resolveTagsFilter).mockResolvedValue({ tags: [], unresolved: [] });

        const response = await handleItemSearchByTopicRequest(
            makeRequest({ tags_filter: ['economics'] })
        );

        expect(response.items).toEqual([]);
        expect(response.error ?? null).toBeNull();
    });

    it('reports local-mode unavailability when tags resolve cleanly', async () => {
        vi.mocked(resolveTagsFilter).mockResolvedValue({ tags: ['Economics'], unresolved: [] });

        const response = await handleItemSearchByTopicRequest(
            makeRequest({ tags_filter: ['economics'] })
        );

        expect(response.items).toEqual([]);
        expect(response.error_code).toBe('internal_error');
        expect(response.error).toContain('unavailable in local mode');
    });

    it('does not resolve tags when no tags_filter is requested', async () => {
        const response = await handleItemSearchByTopicRequest(makeRequest());

        expect(resolveTagsFilter).not.toHaveBeenCalled();
        expect(response.items).toEqual([]);
        expect(response.error_code).toBe('internal_error');
    });
});
