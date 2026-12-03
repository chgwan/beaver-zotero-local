# ![](/addon/content/icons/beaver_nomargin.png) Beaver Local

[![zotero target version](https://img.shields.io/badge/Zotero-7--10-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat-square)](LICENSE)

**Beaver Local is a purely local fork of [Beaver](https://github.com/jlegewie/beaver-zotero) for Zotero that runs directly on your own LLM provider.** It has no Beaver account, no Supabase client, and no Beaver servers: your library, your API key, your model.

Beaver is an AI research agent that lives inside Zotero, created by [jlegewie](https://github.com/jlegewie) at [beaverapp.ai](https://www.beaverapp.ai). Beaver Local removes the hosted Beaver backend, cloud OCR, embedding queue, and login stack, while keeping the local agent loop (`LocalAgentService`), persistent SQLite chat history, read-only local chat tools (with preserved write-action handlers/approval UI), review tables, exports, and MCP server inside the plugin.

> **Status: active development.** Report issues with the Error Console output (`Tools -> Developer -> Error Console`) at [chgwan/beaver-zotero-local](https://github.com/chgwan/beaver-zotero-local/issues).

---

## What Beaver Local does

- **No login.** Bring your own API key (or a keyless local loopback server); there is no Beaver account or subscription.
- **No Beaver servers.** Requests go only to your configured model endpoint and, when enabled, OpenAlex / Semantic Scholar APIs.
- **Persistent cross-window chat history.** Chats persist in `<Zotero Data Directory>/beaver.sqlite` (`local_threads`, `local_runs`, `local_thread_items`), sync across windows, auto-title from the prompt (up to 60 characters without overwriting manual renames), support rename, pin, delete, open-in-window, and search, and scrub newly excluded library data on reload and replay.
- **Any compatible provider.** OpenAI-compatible endpoints (OpenAI, OpenRouter, DeepSeek, Ollama, LM Studio, vLLM) and the Anthropic Messages API.
- **Read-only local chat tools & preserved write infrastructure.** The local chat agent (`LocalToolCatalog`) exposes read-only library tools (`READ_ONLY_TOOLS`: metadata/full-text search, items, collections, tags, libraries, notes, annotations, and MuPDF WASM `read_attachment`) plus `scholarly_search` and provider-hosted web search; write-action handlers and approval UI (`agentDataProvider/actions/`, UI action cards) and MCP server write tools remain preserved in the codebase.
- **Review tables, exports & MCP server.** Built-in review tables & Word protocol (`artifacts`), note/report/DOCX/Markdown export (`@beaver/agent-export`), and Zotero MCP server integration.
- **Reader integration & search.** Ask about the open paper, run selection/annotation actions, query OpenAlex / Semantic Scholar (`scholarly_search`), or use provider-hosted web search via the composer globe button.
- **Library exclusions.** Libraries excluded in **Preferences → Search & Files → Libraries** are blocked from tools/attachments and scrubbed on reload and replay.

### Removed hosted / cloud / CLI features

- Beaver accounts, hosted plans/credits, `@supabase/supabase-js`, and cross-device cloud thread sync
- Cloud OCR, background embedding/OCR processing queues, and remote semantic (embedding) search
- Hosted sentence-level inline citation alignment
- Standalone `beaver-extract` Node CLI / debug tooling

---

## Install

1. Download `beaver-local.xpi` from the [latest release](https://github.com/chgwan/beaver-zotero-local/releases).
2. In Zotero, open **Tools → Plugins**, click the gear icon, choose **Install Plugin From File…** and select the `.xpi`.
3. Restart Zotero.

Beaver Local uses the same add-on ID as Beaver, so it **replaces** an installed official Beaver; the two cannot run side by side. Updates come only from this repository.

## Set up a provider

1. Open Beaver with the icon at the top right of the main window, or press **Ctrl+J** (**⌘J** on macOS).
2. Open Beaver **Preferences → API Keys → Custom Providers**.
3. Add a provider:
    - **Endpoint:** for example `https://api.openai.com/v1`, `https://openrouter.ai/api/v1`, `https://api.anthropic.com` or `http://localhost:11434/v1`
    - **API key:** may be left empty for a local server on `localhost`
    - **Format:** `openai` or `anthropic`
4. Use **Test Endpoint** to check the connection, then restart Zotero.
5. Pick the model in the composer and start chatting.

Optional settings:

- **Preferences → API Keys → Search:** turn scholarly search on or off, add OpenAlex and Semantic Scholar API keys, allow web search and set the maximum searches per request.
- **Preferences → Search & Files → Libraries:** exclude libraries from the agent.

---

## Building from source

Requires Node.js 24 (Node 25 is not supported by `zotero-plugin-scaffold`).

```bash
git clone https://github.com/chgwan/beaver-zotero-local.git
cd beaver-zotero-local
npm ci
npm run build
```

The XPI is written to `.scaffold/build/beaver-local.xpi`. No server environment variables or `.env` files are needed; the build is purely local-only (`build:staging`, `build-react:staging`, and CLI `beaver-extract` scripts were removed).

Dependency install scripts are disabled in `.npmrc`; neither the build nor the tests need them. The unit tests need Node 22.16 or later, for `node:sqlite`.

Run the unit tests with `npm test`, and verify package boundaries with `npm run typecheck:core`, `npm run typecheck:ui`, `npm run typecheck:export`, `npm run typecheck:local`, and `npm run check:bundle`.

## Versioning

Beaver Local uses standard 3-part SemVer (`<upstream-major>.<upstream-minor>.<patch>`), for example `0.28.1`:

- The major and minor numbers track the [upstream Beaver](https://github.com/jlegewie/beaver-zotero) release series (for example `0.28`).
- The patch number increments for each Beaver Local release on that series (`0.28.1`, `0.28.2`, ...), whether it adds local improvements or merges upstream patch updates, and resets when moving to a new upstream minor series (`0.29.1`).
- Each GitHub release note records the exact upstream version/commit it is based on.

Because `"version"` in `package.json` stays valid SemVer, `npm version` and `npm run release` (`zotero-plugin release`) work out of the box. Since upstream also publishes patch tags such as `v0.28.1`, fetch upstream without tags (`git fetch upstream --no-tags`, or configure `git config remote.upstream.tagOpt --no-tags`) so upstream tags do not collide with Beaver Local release tags (`v0.28.1`, `v0.28.2`, ...).

## Credits and license

Beaver is created by [jlegewie](https://github.com/jlegewie); see the [upstream repository](https://github.com/jlegewie/beaver-zotero) and [beaverapp.ai](https://www.beaverapp.ai) for the full, hosted version. Local mode is developed by [chgwan](https://github.com/chgwan).

Licensed under the [GNU Affero General Public License v3.0 or later](LICENSE), like upstream Beaver.
