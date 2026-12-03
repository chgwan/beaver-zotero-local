import { describe, expect, it, vi } from 'vitest';

vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

import { fetchImportProposal } from '../../../src/services/itemImport/importProposals';

describe('fetchImportProposal (local-only stub)', () => {
    it('reports ClinicalTrials.gov as unavailable in local-only mode', async () => {
        await expect(fetchImportProposal('NCT03548935')).rejects.toMatchObject({
            code: 'provider_unavailable',
            message: expect.stringMatching(/ClinicalTrials\.gov.*local-only mode/),
        });
    });

    it('reports PubMed by provider name when unavailable in local-only mode', async () => {
        await expect(fetchImportProposal('pmid:1')).rejects.toMatchObject({
            code: 'provider_unavailable',
            message: expect.stringMatching(/PubMed.*local-only mode/),
        });
    });

    it('falls back to explicit provider or generic source label', async () => {
        await expect(fetchImportProposal('custom-id', 'openalex')).rejects.toMatchObject({
            code: 'provider_unavailable',
            message: expect.stringMatching(/OpenAlex.*local-only mode/),
        });
        await expect(fetchImportProposal('unknown-id')).rejects.toMatchObject({
            code: 'provider_unavailable',
            message: expect.stringMatching(/The source import proposals are unavailable in local-only mode/),
        });
    });
});
