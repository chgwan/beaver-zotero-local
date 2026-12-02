/**
 * Renderer-side adapter for `LocalAgentService` (used in unit tests where
 * `Zotero.Beaver.agentRuns` is absent and by `activeAgentService()`).
 *
 * Production plugin sessions instantiate `createPluginLocalAgentService`
 * directly inside `src/services/agentRuns/registry.ts`.
 */

import { threadRunsAtom } from '@beaver/agent-core/run-state/atoms';
import { resolveDefaultAgentDataProvider } from '@beaver/agent-core/transport/agentDataDispatch';
import { agentService } from '@beaver/agent-core/transport/agentService';
import {
    LocalAgentService as BaseLocalAgentService,
    type LocalAgentServiceDeps,
    type LocalSearchConfig,
} from '../../src/services/agentRuns/localAgentService';
import { localAgentConfigInputAtom, localSearchConfigAtom } from '../atoms/localAgentConfig';
import { isLocalMode } from '../atoms/localMode';
import { store } from '../store';

export type { LocalSearchConfig };

export class LocalAgentService extends BaseLocalAgentService {
    constructor(deps?: LocalAgentServiceDeps) {
        super(
            deps ?? {
                getThreadRuns: () => store.get(threadRunsAtom),
                getConfigInput: () => store.get(localAgentConfigInputAtom),
                getSearchConfig: () => store.get(localSearchConfigAtom),
                getDataProvider: () => resolveDefaultAgentDataProvider({}),
            },
        );
    }
}

export const localAgentService = new LocalAgentService();

/** The run-connection surface shared by the cloud and local services. */
export type ActiveAgentService = Pick<LocalAgentService, 'connect' | 'cancel' | 'close' | 'isConnected'>;

/**
 * The service runs go through: the local one in local mode, the cloud socket
 * otherwise. Local mode is fixed for the plugin's lifetime, so every call site
 * resolves to the same service for the whole session.
 */
export function activeAgentService(): ActiveAgentService {
    return isLocalMode() ? localAgentService : agentService;
}
