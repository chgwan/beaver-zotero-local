/**
 * Runs an agent turn in-process against the user's own model provider.
 *
 * Implements the part of `AgentService` the run engine uses (`connect`,
 * `cancel`, `close`, `isConnected`) with the same timing, so every
 * `WSCallbacks` consumer is unaware of which one it is talking to:
 *
 *  - `connect` resolves once `ready` has been emitted, not when the run ends.
 *    The run continues in the background and reports through the callbacks.
 *  - `connect` never rejects. A thrown error reads as a connection failure to
 *    the retry loop and is filed as a transport diagnostic; a missing API key
 *    is neither, so every failure is reported through `onError`.
 *  - `cancel` and `close` stop the run and report a clean close without
 *    connection evidence, as the client's own closes do on the socket. After
 *    that, nothing more from the stopped run reaches its callbacks.
 *
 * Lives in `src/services/agentRuns/` (no React/Jotai-React imports) so the
 * plugin-realm session registry can instantiate it directly without pulling
 * the webpack React graph into the esbuild bundle.
 */

import type { createStore } from 'jotai/vanilla';
import {
    isReattachRequest,
    type AgentConnectRequest,
    type AgentRunRequest,
    type ExtractSchemaVersionsWire,
    type WSCallbacks,
    type WSErrorEvent,
    type ZoteroInstanceWire,
} from '@beaver/agent-core/protocol/agentProtocol';
import type { AgentRun, BeaverAgentPrompt } from '@beaver/agent-core/agents/types';
import type { ModelConfig } from '@beaver/agent-core/types/models';
import { threadRunsAtom } from '@beaver/agent-core/run-state/atoms';
import type { ConnectRecoveryAuthFields } from '@beaver/agent-core/transport/connectionFailure';
import { resolveDefaultAgentDataProvider, type AgentDataProviderMap } from '@beaver/agent-core/transport/agentDataDispatch';
import type {
    AgentRunTransport,
    LiveJobWait,
    ParkOutcome,
    RunTransportEvent,
} from '@beaver/agent-core/types/threads';
import { logger } from '@beaver/agent-core/platform/logger';
import { resolveLocalAgentConfig, type LocalAgentConfigInput } from '@beaver/agent-local/config/localAgentConfig';
import { clientForRun } from '@beaver/agent-local/llm/clientForFormat';
import type { LlmWebSearchOptions } from '@beaver/agent-local/llm/types';
import { isHostedWebSearchAvailable } from '@beaver/agent-local/llm/webSearchCapability';
import { runLocalAgentLoop } from '@beaver/agent-local/run/localAgentLoop';
import { buildRunHistory } from '@beaver/agent-local/run/runHistory';
import { scopePromptToLibraries } from '@beaver/agent-local/run/userPrompt';
import { createOpenAlexSource } from '@beaver/agent-local/search/openAlex';
import { createScholarlySearchTool } from '@beaver/agent-local/search/scholarlySearchTool';
import { createSemanticScholarSource } from '@beaver/agent-local/search/semanticScholar';
import { buildToolCatalog, type NativeTool } from '@beaver/agent-local/tools/toolCatalog';
import { getSearchableLibraryIds } from '../agentDataProvider/utils';
import { resolveLibraryName, resolveLibraryRef } from '../../utils/libraryIdentity';
import { readAttachmentEntry } from '../agentDataProvider/handleReadAttachmentRequest';
import { getPref } from '../../utils/prefs';
import { randomUuid } from '../../utils/uuid';

/** Search settings for a local run. */
export interface LocalSearchConfig {
    /** Offer `scholarly_search` (OpenAlex + Semantic Scholar). */
    scholarlySearch: boolean;
    openAlexApiKey: string;
    semanticScholarApiKey: string;
    /** Master switch for the provider's hosted web search. */
    webSearch: boolean;
    /** Most searches the provider may run in one request. */
    webSearchMaxUses: number;
}

/** Searches per provider request when the preference is unset or invalid. */
export const DEFAULT_LOCAL_WEB_SEARCH_MAX_USES = 3;

export function readLocalSearchConfigFromPrefs(): LocalSearchConfig {
    const maxUses = Number(getPref('localWebSearchMaxUses'));
    return {
        scholarlySearch: getPref('localScholarlySearch') !== false,
        openAlexApiKey: String(getPref('openAlexApiKey') ?? ''),
        semanticScholarApiKey: String(getPref('semanticScholarApiKey') ?? ''),
        webSearch: getPref('localWebSearch') === true,
        webSearchMaxUses: Number.isInteger(maxUses) && maxUses > 0 ? maxUses : DEFAULT_LOCAL_WEB_SEARCH_MAX_USES,
    };
}

export interface LocalAgentServiceDeps {
    getThreadRuns: () => AgentRun[];
    getConfigInput: () => LocalAgentConfigInput;
    getSearchConfig: () => LocalSearchConfig;
    getDataProvider: () => Partial<AgentDataProviderMap>;
}

interface ActiveLocalRun {
    controller: AbortController;
    /** The caller's callbacks, unwrapped, for the close this service reports itself. */
    callbacks: WSCallbacks;
}

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function localError(runId: string, type: string, message: string): WSErrorEvent {
    return { event: 'error', type, message, run_id: runId, is_retryable: false };
}

/** An API key option for a search source: omitted when the key is blank. */
const keyOption = (key: string): { apiKey?: string } => (key.trim() ? { apiKey: key.trim() } : {});

/**
 * The tools this package implements itself, per the search preferences. Each
 * API key goes only to its own service.
 */
function buildNativeTools(search: LocalSearchConfig): NativeTool[] {
    if (!search.scholarlySearch) return [];
    return [
        createScholarlySearchTool({
            sources: [
                createOpenAlexSource(keyOption(search.openAlexApiKey)),
                createSemanticScholarSource(keyOption(search.semanticScholarApiKey)),
            ],
        }),
    ];
}

/**
 * Hosted web search for a run: only when the message asked for it (the
 * composer's globe), the preference allows it, and the provider has it.
 */
function webSearchFor(
    request: AgentRunRequest,
    search: LocalSearchConfig,
    model: Parameters<typeof isHostedWebSearchAvailable>[0],
): LlmWebSearchOptions | undefined {
    const requested = request.user_prompt.tool_requests?.some(
        (toolRequest) => toolRequest.function === 'search_external_references',
    ) === true;
    if (!requested || !search.webSearch || !isHostedWebSearchAvailable(model)) return undefined;
    return { enabled: true, maxUses: search.webSearchMaxUses };
}

export class LocalAgentService implements AgentRunTransport {
    private active: ActiveLocalRun | null = null;

    constructor(private readonly deps: LocalAgentServiceDeps) {}

    /** Whether a run is in flight. */
    isConnected(): boolean {
        return this.active !== null;
    }

    async connect(
        request: AgentConnectRequest,
        callbacks: WSCallbacks,
        _frontendVersion?: string,
        _clientType?: string,
        _clientFeatures?: string[],
        _zoteroInstance?: ZoteroInstanceWire,
        _connectRecovery?: ConnectRecoveryAuthFields,
        _extractSchemaVersions?: ExtractSchemaVersionsWire,
    ): Promise<void> {
        if (isReattachRequest(request)) {
            callbacks.onError(localError(request.run_id, 'local_agent_error', 'Local runs cannot reattach.'));
            return;
        }
        // One run at a time, like the single socket. The superseded run's
        // caller has moved on, so it is not told.
        this.close(1000, 'Client closing', { notifyClose: false });

        const resolved = resolveLocalAgentConfig(this.deps.getConfigInput());
        if (!resolved.ok) {
            callbacks.onError(localError(request.run_id, 'local_config_error', resolved.message));
            return;
        }
        const config = resolved.config;

        // The search preferences are read once, when the run starts.
        const search = this.deps.getSearchConfig();
        let catalog: ReturnType<typeof buildToolCatalog>;
        let history: ReturnType<typeof buildRunHistory>;
        let userPrompt: BeaverAgentPrompt;
        try {
            // One scope snapshot for the whole run: the tools, this prompt and
            // the replayed history all see the same searchable libraries, and
            // nothing from an excluded library reaches the model.
            const searchableLibraryIds = getSearchableLibraryIds();
            const searchable = new Set(searchableLibraryIds);
            const isLibrarySearchable = (libraryId: number) => searchable.has(libraryId);
            userPrompt = scopePromptToLibraries(request.user_prompt, isLibrarySearchable);
            catalog = buildToolCatalog({
                // The shared map's document entry answers in the backend wire
                // format; the local reader returns a bounded page window instead.
                provider: {
                    ...this.deps.getDataProvider(),
                    read_attachment_request: readAttachmentEntry,
                },
                searchableLibraryIds,
                contextWindow: config.model.context_window,
                nativeTools: buildNativeTools(search),
            });
            history = buildRunHistory(this.deps.getThreadRuns(), request.thread_id ?? null, {
                contextWindow: config.model.context_window,
                isLibrarySearchable,
                resolveLibraryId: resolveLibraryRef,
                resolveLibraryName,
            });
        } catch (error) {
            callbacks.onError(localError(request.run_id, 'local_agent_error', describeError(error)));
            return;
        }

        const run: ActiveLocalRun = { controller: new AbortController(), callbacks };
        this.active = run;

        let markReady!: () => void;
        const ready = new Promise<void>((resolve) => { markReady = resolve; });
        const forwarded = this.forwardWhileActive(run, callbacks, markReady);

        const webSearch = webSearchFor(request, search, config.model);

        callbacks.onOpen?.();
        const loop = runLocalAgentLoop({
            runId: request.run_id,
            threadId: request.thread_id ?? null,
            newThreadId: () => randomUuid(),
            userPrompt,
            history,
            config,
            client: clientForRun(config.model, webSearch),
            catalog,
            callbacks: forwarded,
            signal: run.controller.signal,
            ...(webSearch ? { webSearch } : {}),
        });
        void loop
            .catch((error: unknown) => {
                // The loop reports its own failures; this is one it could not,
                // thrown before it started streaming.
                logger(`LocalAgentService: run ${request.run_id} failed: ${describeError(error)}`, 1);
                if (this.active !== run) return;
                callbacks.onError(localError(request.run_id, 'local_agent_error', describeError(error)));
            })
            .finally(() => {
                // A run the caller did not close itself (it ended in an error,
                // or its `done` was not acted on) closes here, as the server
                // closes the socket after a run's last frame.
                if (this.active === run) {
                    this.active = null;
                    callbacks.onClose?.(1000, '', true);
                }
                markReady();
            });

        await ready;
    }

    /** Stop the run the user is watching. */
    async cancel(_timeoutMs?: number, _options?: { closeOnEnd?: boolean }): Promise<void> {
        const run = this.stop();
        run?.callbacks.onClose?.(1000, 'Canceled', true);
    }

    close(
        code?: number,
        reason?: string,
        options: { notifyClose?: boolean; onlyIfConnectionId?: number; keepDetachedRun?: boolean } = {},
    ): void {
        const run = this.stop();
        if (run && options.notifyClose !== false) {
            run.callbacks.onClose?.(code ?? 1000, reason ?? '', true);
        }
    }

    // Cloud-only AgentService surface — safe no-ops in local mode.
    canLeaveRun(_runId: string): boolean { return false; }
    leaveRun(_runId: string): boolean { return false; }
    isReattaching(_runId: string): boolean { return false; }
    cancelHandoff(): Promise<void> | null { return null; }
    failReattach(_runId: string, _reason: unknown): void {}
    isApprovalAnswerHeld(_actionId: string): boolean { return false; }
    async parkRun(_runId: string, _waitMs?: number): Promise<ParkOutcome> { return 'unavailable'; }
    sendPark(_runId: string): boolean { return false; }
    onJobWait(_listener: (wait: LiveJobWait) => void): () => void { return () => {}; }
    sendApprovalResponse(..._args: unknown[]): boolean { return false; }
    sendAskUserQuestionResponse(..._args: unknown[]): boolean { return false; }
    sendCreditConfirmationResponse(..._args: unknown[]): boolean { return false; }
    sendBatchApprovalResponse(..._args: unknown[]): boolean { return false; }
    sendTableCardResponse(..._args: unknown[]): boolean { return false; }
    sendCardAnswer(..._args: unknown[]): boolean { return false; }
    send(_data: unknown): boolean { return false; }
    recentRunEvents(): RunTransportEvent[] { return []; }
    runLinkState(): null { return null; }

    private stop(): ActiveLocalRun | null {
        const run = this.active;
        if (!run) return null;
        this.active = null;
        run.controller.abort();
        return run;
    }

    /**
     * The callbacks the loop writes to: forwarded while `run` is the active
     * run and dropped after it was stopped, the way a closed socket delivers
     * nothing more. `onReady` also releases the pending `connect`.
     */
    private forwardWhileActive(run: ActiveLocalRun, callbacks: WSCallbacks, markReady: () => void): WSCallbacks {
        const forwarded: Record<string, unknown> = {};
        for (const [name, callback] of Object.entries(callbacks)) {
            if (typeof callback !== 'function') continue;
            forwarded[name] = (...args: unknown[]) => {
                if (this.active !== run) return undefined;
                try {
                    return (callback as (...callbackArgs: unknown[]) => unknown)(...args);
                } finally {
                    if (name === 'onReady') markReady();
                }
            };
        }
        return forwarded as unknown as WSCallbacks;
    }
}

/**
 * Create a plugin-realm `LocalAgentService` bound to a session's store, data
 * provider, and host model selector.
 */
export function createPluginLocalAgentService(
    store: ReturnType<typeof createStore>,
    dataProvider: Partial<AgentDataProviderMap>,
    getModel: () => ModelConfig | null,
): LocalAgentService {
    return new LocalAgentService({
        getThreadRuns: () => store.get(threadRunsAtom),
        getConfigInput: () => {
            const selected = getModel();
            const maxRounds = Number(getPref('localMaxRounds'));
            return {
                model: selected?.is_custom ? selected.custom_model ?? null : null,
                maxRounds: maxRounds > 0 ? maxRounds : null,
            };
        },
        getSearchConfig: readLocalSearchConfigFromPrefs,
        getDataProvider: () => dataProvider ?? resolveDefaultAgentDataProvider({}),
    });
}
