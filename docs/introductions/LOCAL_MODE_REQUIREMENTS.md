# Beaver Local Mode — Requirements Summary

- **Date:** 2026-12-02
- **Source branch:** `local-mode` (`fc0ae286e`, `v0.25.6`; originally branched from `v0.24.0-beta.2` / rebased onto `v0.25.3`)
- **Status:** Core requirements, search tools, compact window, and `v0.25.3`–`v0.25.6` live fixes implemented and unit-tested; full live Zotero verification checklist partially pending.

## Goal

Run Beaver inside Zotero directly against the user's own LLM provider with no Beaver account and no Beaver servers, keeping the existing chat UI intact by swapping only the run-frame producer (`LocalAgentService` in `packages/agent-local`) behind the existing `ConnectableAgentService` and `AgentDataProviderMap` seams.

## Functional Requirements

### 1. Account-Free Operation (No Login)

- No Beaver account, login, or subscription is required; the user supplies their own API key (or a keyless loopback server).
- Builds made without Beaver server configuration automatically start in local mode without crashing or blocking toolbar, sidebar, or settings pane registration.
- Preferences open and render cleanly while signed out (using `uuid` rather than `crypto.randomUUID` for provider IDs).
- Reader integration (open paper context, text-selection actions, annotation actions, reader tab tracking) and `@`-mentioned item attachments work without a signed-in account.

### 2. Zero Beaver Server Traffic (Local Execution Boundary)

- Requests go strictly to the configured model endpoint (and OpenAlex / Semantic Scholar when scholarly search is enabled).
- A single transport-layer backend access policy chokepoint enforces the block in both plugin and renderer realms (`ApiService`, WebSockets, Supabase client creation, diagnostics, and voice upload), pinned to the startup `localMode` flag.
- Backend-bound UI is hidden or disabled (Plan & Usage tab, hosted-fallback error actions, cloud thread-menu actions such as Resume); local thread admission, retry, and regenerate stay in memory.

### 3. LLM Provider Compatibility & Network Resilience

- Support OpenAI-compatible Chat Completions (OpenAI, OpenRouter, DeepSeek, Ollama, LM Studio, vLLM, etc.) and the Anthropic Messages API (including role alternation, `/v1` normalization, direct-access header, and counting Anthropic `cache_creation_input_tokens` and `cache_read_input_tokens` in usage).
- Allow localhost/loopback endpoints and blank API keys only for local servers on loopback.
- Provide a local **Test Endpoint** action that exercises the same resolved config path as a live run and aborts on unmount.
- Exempt HTTPS custom endpoints addressed by IP literal from Firefox 140 / Zotero 10 Certificate Transparency rejection (`security.pki.certificate_transparency.disable_for_hosts`), tracking only Beaver-added entries and keeping domain-named endpoints under full CT checking.
- Surface legible local run error titles and actionable network failure causes (unreachable server, firewall, rejected certificate, bad API key, rate limit, model or endpoint not found).

### 4. Unified Provider List

- Use one provider list with no cloud-only model menus; restrict composer model selection to configured custom providers and replace stale hosted `lastUsedModel` values.
- Onboarding must not switch the user's selected model in local mode.

### 5. Local Library Tools & Library Exclusions

- Reuse existing Zotero read-only data handlers (`item_search_by_metadata`, `zotero_search`, `list_items`, `get_metadata`, `list_collections`, `list_tags`, `list_libraries`, `read_note`, `find_annotations`) plus local PDF/EPUB `read_attachment` (paged extraction scaled to the context budget).
- Enforce `localExcludedLibraries` as a strict access-control boundary before any data reaches the model (both tool catalog and attached context), failing closed on invalid lists and applying edits in Preferences without requiring a restart.

### 6. Scholarly Search (`scholarly_search`)

- Provide a plugin-side tool querying OpenAlex and Semantic Scholar free tiers with no API key required by default, plus optional keys in **Preferences → Search** for higher rate limits.
- Apply polite per-host pacing, abortable backoff, no retries on exhausted daily quota or when every source needs configuration, field-merging deduplication, and ranking, rendered with the existing external-reference ("Literature search") card.

### 7. Provider-Hosted Web Search

- Use the provider's own hosted search tool — never a plugin-side search engine or scraper: Anthropic (`web_search_20250305` with `pause_turn` continuation and Sources citations), OpenAI (`api.openai.com` via stateless Responses API only for web-search runs), and OpenRouter (`openrouter:web_search`).
- Gate the composer globe toggle on provider capability, warn when hosted search support is unconfirmed off Anthropic's host, expose allow/max-searches controls in **Preferences → Search**, and tell the model when the user enabled web search.

### 8. Compact Separate Window

- Allow the separate Beaver window to resize down to `200×300`.
- Auto-collapse chat history navigation below ~584 px without overwriting the user's saved navigation preference (keeping the toggle tooltip visible when force-collapsed), and ensure narrow-width markdown and URL wrapping.

### 9. Packaging, Branding & Updates

- Rebrand the add-on as **Beaver Local** with updates pointing at `chgwan/beaver-zotero-local` so upstream releases cannot overwrite it.
- Keep upstream's add-on ID (`beaver@jlegewie.com`) intentionally so it replaces official Beaver rather than colliding on `chrome://beaver`, `Zotero.Beaver`, and the `beaver` preference branch.

## Architectural & Anti-Regression Invariants

- `packages/agent-local` is a standalone, typechecked (`typecheck:local`) package depending only on `agent-core` (no React, no Zotero, no `src/*` or `react/*` imports).
- **R1 (No empty `{}` tool arguments):** accumulate streamed tool-call argument fragments per index/block/item and parse once at block close; report parse errors to the model instead of executing `{}` and never replay invalid JSON.
- **R2 (No duplicated assistant text):** enforce a single writer per `(message_index, part_index)` coordinate with serial, awaited frame delivery; continuations and Sources footers write to the same coordinate.
- Enforce context budgeting and a round cap (no tool calls offered on the final allowed round).
- Keep dev-only HTTP test endpoints and `run-parts` inspection usable in local mode in dev/staging builds.

## Post-Initial Live-Use Fixes (`v0.25.3` → `v0.25.6`)

| Commit / Version | Change |
|---|---|
| `c47d11085` | Auto-enable local mode when a build has no Beaver server settings |
| `4b90bb4f6` | Enable reader selection/annotation actions and tab tracking without an account |
| `94b90a38e`, `c20942cd8` | Rebrand add-on as Beaver Local and point updates at `beaver-zotero-local` |
| `59cd90c8d` (`v0.25.3` / `v0.25.4`) | Count `cache_creation_input_tokens` and `cache_read_input_tokens` in Anthropic usage |
| `2a14e2d80` (`v0.25.5`) | Allow `@`-mentioned items without a signed-in account |
| `f91938082` (`v0.25.6`) | Exempt HTTPS IP-literal endpoints from CT enforcement and clarify network error causes |

## Explicitly Out of Scope

- Thread persistence across Zotero restarts
- Syncing local threads across windows
- Sentence-level / inline citations
- Semantic (embedding) search
- Write actions with approvals (annotating PDFs, editing notes, organizing the library)
- Cloud OCR and the MCP server
- Batch extraction and rerank
- Live (no-restart) `localMode` toggling

## Open Items & Verification Gaps

- Complete the live Zotero checklist (`.worktrees/local-mode/docs/superpowers/local-mode-live-checklist.md`), including `@`-mention attachment and typing-dependent flows, real network verification of zero Beaver traffic, and running `tests/live/localMode.live.test.ts` (R1/R2).
- Decide policy on whether to scrub earlier tool results in an active session-only thread if the user excludes that library mid-thread.
- Known minor gaps: plain-text attachments are not readable via `read_attachment`, literature-search history replays full JSON, hosted web search shows a Sources footer without a separate tool row, and the final round cannot search.
