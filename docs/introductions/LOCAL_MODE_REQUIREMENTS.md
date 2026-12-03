# Beaver Local Mode — Requirements Summary

- **Date:** 2026-12-02
- **Source branch:** `local-only-chat-history` (supersedes initial `local-mode` milestone)
- **Status:** Purely local-only architecture, persistent SQLite chat history, preserved local tools/exports/tables/MCP, and test/build gates implemented.

## Goal

Run Beaver strictly inside Zotero against the user's own LLM provider with zero Beaver servers, zero Beaver accounts/Supabase, and durable cross-window local chat history, exposing read-only local chat tools (`READ_ONLY_TOOLS` plus `scholarly_search` and provider-hosted web search) while preserving write-action handlers/approval UI, exports, review tables, MCP server support, and MuPDF WASM document extraction (`read_attachment`).

## Functional Requirements

### 1. Account-Free Operation (No Login)

- No Beaver account, login, billing, or subscription exists; `userAtom === null` and runs execute under `LOCAL_USER_ID` (`'local'`).
- All plugin panes, settings tabs, reader selection/annotation actions, `@`-mentions, recent chats, `zotero://beaver` deep links, and interrupted-thread recovery run unconditionally without login.

### 2. Zero Beaver Server Traffic & Removed Cloud Stack

- Requests go strictly to the user-configured LLM endpoint (and OpenAlex / Semantic Scholar when scholarly search is enabled).
- `@supabase/supabase-js`, cloud transport/auth/billing clients, cloud `.env` / staging build configs, cloud OCR, embedding indexing, and the background processing queue are completely removed from the codebase (`src/beaver-extract/{cli,node,debug}` removed as well).

### 3. Persistent Cross-Window Local Chat History

- Store threads, runs, and indexed item references in `<Zotero Data Directory>/beaver.sqlite` via `local_threads`, `local_runs`, and `local_thread_items` (`LocalThreadStore` + `ThreadRepository` + `LocalChatScrubber`).
- Derive initial thread titles automatically from the first prompt (capped at ~60 characters via `DEFAULT_TITLE_MAX_LEN = 60`) without overwriting explicit user renames.
- Support Rename, Pin/Unpin, Delete, Open in Window, Search/filter by title or referenced items, cross-window invalidation, and startup recovery of interrupted chats.
- Scrub newly excluded libraries from persisted history on thread reload and replay.

### 4. Preserved Local Capabilities & LLM Providers

- Support OpenAI-compatible Chat Completions (OpenAI, OpenRouter, DeepSeek, Ollama, LM Studio, vLLM) and Anthropic Messages API, localhost keyless mode, custom CT bypass for HTTPS IP-literal endpoints, provider-hosted web search, and `scholarly_search`.
- Expose read-only Zotero library tools (`READ_ONLY_TOOLS` in `LocalToolCatalog`), `scholarly_search`, provider-hosted web search, and MuPDF WASM `read_attachment` to the local chat agent, while preserving write-action handlers and approval components (`src/services/agentDataProvider/actions/`, UI action cards for `edit_metadata`, `edit_note`, `create_note`, `manage_collections`, `manage_tags`, `merge_items`, `edit_annotations`), review tables & Word protocol (`src/services/artifacts/`), report/DOCX/Markdown exports (`@beaver/agent-export`), and MCP server tools (`mcpService.ts`).
- Enforce `localExcludedLibraries` (**Preferences → Search & Files → Libraries**) fail-closed before data enters model context, tools, mutations, or tables, and scrub excluded libraries from replayed chat history.

### 5. Compact Separate Window & Packaging

- Allow standalone Beaver window sizing down to `200x300` with auto-collapsed history navigation below ~584 px.
- Package and brand as **Beaver Local** (`beaver@jlegewie.com`) outputting `.scaffold/build/beaver-local.xpi` with zero server env configuration.

## Architectural & Anti-Regression Invariants

- Four package gates (`typecheck:core`, `typecheck:ui`, `typecheck:export`, `typecheck:local`), `tsc --noEmit`, `check:bundle`, and `eslint` enforce bundle and dependency boundaries cleanly.
- `packages/agent-local` depends only on `@beaver/agent-core` (no React, no Zotero, no `src/*` or `react/*` imports), preserving R1 (no empty `{}` tool args), R2 (single-writer frame coordinates), context budgeting, and round caps.
- Two-bundle boundary between `src/` (esbuild) and `react/` (webpack) goes solely through `Zotero.Beaver.*` / `Zotero.__beaver*` with zero `process.env` reads in runtime code (`WEBAPP_BASE_URL` fixed to `""`).

## Scope Notes

- Out of scope (removed by architecture): Beaver hosted accounts/billing/credits, cloud OCR/embeddings/background processing queue, remote cross-device sync, hosted citation alignment, and `beaver-extract` CLI/node/debug tooling.
- Open verification: standalone live desktop checks on `ManToGPU` are outside automated CI unit gates.
