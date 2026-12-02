# Local-Only Simplification & Chat History — Design Proposal

- **Date:** 2026-12-02
- **Status:** Proposed
- **Direction:** Local-only fork (remove remote/cloud code) + SQLite Chat History

## Strategic Context & Trade-Off

Keeping cloud/remote code gated behind `localMode` makes upstream `jlegewie/beaver-zotero` rebases easier, at the cost of maintaining dual transport paths, ~40+ auth/mode checks, and cloud-only services.

Committing to a **local-only fork** trades easy upstream merges for a much simpler codebase:

- Removes roughly **35–55% of the codebase** (currently ~381k LOC across `src/`, `react/`, and `packages/`, plus ~281k LOC of tests) and drops `@supabase/supabase-js`.
- Eliminates the `localMode` toggle, `if (localMode)` branching, and `backendAccessPolicy` runtime guards.
- Collapses Chat History from a dual-backend abstraction (`ThreadStoreBackend`) into a single direct ~250-LOC SQLite repository.

## Why Chat History Currently Fails

Four gaps currently keep Chat History empty in local mode:

1. **No run persistence:** `LocalAgentService` (`react/runtime/localAgentService.ts`) mints a UUID `thread_id` and streams frames only into the window's in-memory `threadRunsAtom`, so chats disappear on **New Chat** or Zotero restart.
2. **HTTP-only repository:** `ThreadRepository` (`src/services/threads/threadRepository.ts`) queries `threadService` over HTTP to the Beaver backend.
3. **Account gate in history hook:** `useThreadHistory` (`react/hooks/useThreadHistory.ts`) returns early whenever `userAtom` is `null`, keeping `viewKey` empty in both `ThreadListView` and `WindowNav`.
4. **Backend-only hydration and hidden actions:** `loadThreadAtom` (`react/atoms/threads.ts`) calls `loadThreadRuns(threadId)` without supplying local run history, `ThreadListView.tsx` renders `"Chats aren't saved in local mode."`, and `ThreadMenuButton.tsx` hides `rename`, `pin`, `open-in-window`, and `delete`.

## Local-Only Code Removal Plan (Phased Waves)

| Wave | Scope & Footprint | What Changes |
|---|---|---|
| **Wave 1 — Always-Local & No Auth** | ~35 files / ~6.1k LOC + `@supabase/supabase-js` | Delete `supabaseClient`, `credentials`, `tokenRefreshFetch`, `otp`, `instanceAccount`, `instanceRealtime`, `accountGuard`, `LoginPage`, `ProfileLoadingPage`, `SessionRestorePage`, `FreeOnboardingPage`, `DowngradeAcknowledgmentPage`, `UpdateRequiredPage`, `onboarding/*`, `BillingSection`, `CloudFeaturesBanner`, `featureCredits*`, and `pendingCreditConfirmations`; remove `localMode` toggle/branches; drive `searchableLibraryIds` directly from `localExcludedLibraries`. |
| **Wave 2 — Direct Local Runs & SQLite Chat History** | ~19 files / ~7.3k LOC removed | Delete `ApiService`, `AgentService` (WS), `connectWithRetry`, `connectionFailure`, `backendAccessPolicy`, `backendReachability`, `threadService`, `parkedRun`, `runResumeHelpers`, and `transport/clients/*`; make `LocalAgentService` the sole run service; simplify `agentRunAtoms.ts` (drop WS reconnect/reattach/epoch/admission logic while keeping `FrameEmitter` so the React UI stays intact); replace `ThreadRepository` with direct SQLite Chat History. |
| **Wave 3 — Drop Cloud Background Services & Slim `database.ts`** | ~42 files / ~13k+ LOC + ~70–80% of `database.ts` (5.4k LOC) | Delete cloud embeddings & background indexing (`embeddingIndexer`, `instanceEmbeddingIndex`, `backgroundExtractor`, `instanceBackground`, `backgroundProcessing/*`, `backgroundQueue/*`, `searchIndex/*`, `BackgroundProcessingSection`, `RebuildSearchIndexRow`), cloud OCR (`src/services/ocr/*`), optional MCP (`mcpService`, `localEndpoints/mcp.ts`), and drop unused SQLite tables (`embeddings`, `sync_logs`, `background_jobs*`, `index_cleanup_outbox`, `attachment_processing_state`, `table_recovery_shadow`). |
| **Wave 4 — Optional Deep Trim & Test Cleanup** | ~80+ files / ~30k–80k LOC | Prune optional subsystems per design decisions below (write actions, review tables/Word/jobCalls, `beaver-extract` CLI/node/debug or wider layout engine, `agent-export`), delete orphaned tests, drop `build:staging` and cloud `.env` vars in `build-env.mjs`, and update `CLAUDE.md` / `README.md`. |

## Direct SQLite Chat History Architecture (Implemented in Wave 2)

With remote thread services removed, Chat History uses a single direct path from the UI through `Zotero.Beaver.threads` into `beaver.sqlite`:

```text
Sidebar (ThreadListView) / Separate Window (WindowNav)
   │
   ├─► useThreadHistory / loadThreadAtom
   │        │
   │        ▼
   └─► Zotero.Beaver.threads (Simplified ThreadRepository + Presence)
            │
            ▼
       localThreadStore (beaver.sqlite)
         ├── local_threads
         ├── local_runs
         └── local_thread_items
```

### 1. SQLite Schema (`src/services/threads/localThreadStore.ts` + `src/services/database.ts`)

Add three versioned tables tracked in `schema_versions`:

- **`local_threads`:** `id` (PK), `name`, `starred`, `created_at`, `updated_at`, `zotero_user_id`, `zotero_local_id`, `agent_name` — indexed on `(updated_at DESC, id DESC)` and `(starred, updated_at DESC)`.
- **`local_runs`:** `id` (PK), `thread_id` (FK `ON DELETE CASCADE`), `seq`, `status`, `run_json` (serialized `AgentRun`), `created_at`, `completed_at` — indexed on `(thread_id, seq)`.
- **`local_thread_items`:** `(thread_id, run_id, library_id, library_ref, item_key, match_type)` — powers **Filter by item** without scanning `run_json`.

Storing serialized `AgentRun` JSON directly matches what `loadThreadRuns` and `buildRunHistory` consume. All SQLite reads in `src/services/` use `Zotero.DB.queryAsync` `onRow` callbacks (`row.getResultByIndex(i)`) per Zotero's cross-window DB proxy rule, while `packages/agent-local` remains Zotero- and React-free.

### 2. Simplified `ThreadRepository` (`src/services/threads/threadRepository.ts`)

Removing HTTP pagination lets `ThreadRepository` drop remote cursors, 60 s view TTLs, 404 tombstones, retry backoffs, pin locks, and account generations. It directly exposes:

- Read/mutation methods backed by `localThreadStore`: `listThreads`, `listPinnedThreads`, `findThreadsByItem`, `getThread`, `renameThread`, `setThreadPinned`, and `deleteThread`.
- Run persistence helpers on `Zotero.Beaver.threads`:
  - `saveLocalRun(threadMeta, run)` — transactionally upserts `local_threads`, `local_runs`, and `local_thread_items`, refreshes repository snapshots, and notifies `Zotero.Beaver.presence` so sidebar and separate Beaver windows update synchronously.
  - `truncateLocalRuns(threadId, deletedRunIds)` — persists local Retry / Regenerate truncations.
  - `getLocalThreadRuns(threadId)` — returns a `ThreadRunsResponse` (`{ runs, agent_actions: null, tail_run_id, activity: { state: 'idle', run_id: null } }`).

### 3. Run Persistence & Truncation (`react/runtime/localAgentService.ts`)

- Create the `local_threads` row when `onReady` assigns `thread_id`, using an instant fallback title derived from the first ~60 characters of the user prompt (zero extra LLM cost; renameable anytime).
- Save the finalized `AgentRun` via `Zotero.Beaver.threads.saveLocalRun(...)` on terminal state (`done`, `error`, or `canceled`).
- Call `Zotero.Beaver.threads.truncateLocalRuns(...)` whenever local Retry or Regenerate truncates `threadRunsAtom` in memory.

### 4. Renderer Updates

- **`react/hooks/useThreadHistory.ts`:** remove the `userAtom` gate so `ThreadListView` and `WindowNav` always load local threads.
- **`react/atoms/threads.ts` (`loadThreadAtom`):** fetch `ThreadRunsResponse` from `Zotero.Beaver.threads.getLocalThreadRuns(threadId)` and pass `options.history` into `loadThreadRuns(threadId, { history, onToolReturn })`.
- **`react/components/ThreadListView.tsx`:** render `'No chats yet'` instead of `"Chats aren't saved in local mode."`.
- **`react/components/ui/buttons/ThreadMenuButton.tsx`:** enable `rename`, `pin`, `open-in-window`, and `delete` while keeping cloud-only `copy-link` removed.

## Open Decisions Before Implementation

- **Optional subsystems (keep vs. drop):**
  - Write actions (`src/services/agentDataProvider/actions/*`, ~15k+ LOC): keep only if planning to wire local tool calls to PDF/note/library edits later. keep. 
  - Export (`packages/agent-export` + `src/services/export`, ~12k LOC): Save as Note and DOCX/Markdown export (recommended keep)., keep 
  - MCP server (`src/services/mcpService.ts`, `localEndpoints/mcp.ts`, ~1.8k LOC). Keep. 
  - Review tables & Word protocol (`src/services/artifacts/*`, `wordProtocol.ts`, `jobCalls`, ~7.8k LOC). Keep
  - `beaver-extract` depth: drop `cli/`, `node/`, and `debug/` (~8.8k LOC) immediately, and evaluate whether `read_attachment` needs the full 56.6k-LOC layout engine. keep shallow 
- **Thread auto-titling:** instant prompt snippet (~60 chars) vs. optional background summarization via the local model. Do instant prompt snippet, but pls also support rename. 
- **Mid-thread library exclusions:** decide whether excluded-library tool results saved earlier in a thread should be filtered on reload after a library is excluded. Keeep.

## Verification Plan

- **Per-wave gates (run in a dedicated git worktree after each wave):**
  - `npx tsc --noEmit`
  - `npm run typecheck:core`
  - `npm run typecheck:ui`
  - `npm run typecheck:local`
  - `npm run check:bundle`
  - `npm test`
  - `npm run lint:check`
  - `npm run build`
- **Chat History unit tests:** cover `localThreadStore` (CRUD, ordering, item filtering, cascade delete, truncation), simplified `ThreadRepository`, `useThreadHistory`, `loadThreadAtom` with `options.history`, and `LocalAgentService` persistence/truncation.
- **Live Zotero verification (`vnc-zotero-testing`):** run a local chat → start **New Chat** → open **Chat History** → reopen thread → send follow-up turn → test **Rename** / **Pin** / **Delete** / **Open in Beaver window** → restart Zotero and verify threads survive restart.
