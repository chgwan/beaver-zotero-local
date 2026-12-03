/**
 * Import proposals stub in local-only mode (no Beaver backend).
 */

import type { ImportItemProposedData } from '@beaver/agent-core/types/itemImport';
import { supplierForExternalId } from '@beaver/agent-core/citations/externalRecords';
import { externalSourceLabel } from '@beaver/agent-core/citations/externalRecordDisplay';
import { ImportItemError } from './errors';

export interface ImportProposalError {
    code: 'not_found' | 'provider_unavailable' | string;
    message: string;
}

export interface ImportProposalsResponse {
    proposals?: Record<string, ImportItemProposedData>;
    errors?: Record<string, ImportProposalError>;
}

function sourceName(externalId: string, provider?: string | null): string {
    return externalSourceLabel(provider || supplierForExternalId(externalId)) || 'The source';
}

/**
 * Remote import proposal preparation is unavailable in local-only mode.
 */
export async function fetchImportProposal(
    externalId: string,
    provider?: string | null,
): Promise<ImportItemProposedData> {
    const name = sourceName(externalId, provider);
    throw new ImportItemError(
        'provider_unavailable',
        `${name} import proposals are unavailable in local-only mode.`,
    );
}
