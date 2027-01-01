# Usage Guide

This guide covers how to use Simmetric Chat as an end user or administrator.

---

## Getting Started

First login on a **fresh install** goes through the setup wizard, not the login form: while no admin exists the server derives `setup_wizard_mode="active"`, which makes the bootstrap-admin seeding return early, and the frontend renders the wizard instead of the login page. The wizard creates the admin account, then you pick an LLM provider and a vector DB. Once an admin exists the bootstrap path is what `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_EMAIL` control (defaults `admin` / `admin123` / `admin@example.com`), and the seeded password is single-use — it must be changed at first login. After login, create a workspace from the sidebar, then upload your first document in the Documents section. Once a workspace is active, open the Chat panel to start conversing with the AI assistant.

The default roles are created automatically at first startup, so no manual configuration step is required beyond the wizard.

Workspaces are the primary unit of knowledge isolation. Each workspace has its own documents, chat history, and agent configuration. Projects group related workspaces together for organizational purposes. You can switch workspaces at any time from the sidebar selector, and the chat panel will load the corresponding context and history.

---

## Chat

Simmetric Chat provides a streaming chat experience with real-time token delivery via Server-Sent Events (SSE). Messages appear word-by-word with an abort button to stop generation at any time.

**Model Selection:** Use the `ModelSelector` in the chat input area to switch models mid-conversation. Clicking the selector opens a searchable popover that groups models by provider and flags the default model; OCR and embedding models are listed but not selectable for chat. There is no global keyboard shortcut for the selector. If the chat's saved model is no longer available, a static notice appears under the selector and the chat uses the fallback model.

**Capability Badges:** Models display badges such as `local-only` (runs on-premise), `fastest` (lowest latency), `smartest` (highest quality), and `reasoning` (chain-of-thought capable). These are derived automatically from model metadata and provider configuration.

**Skills Palette:** Type `/` at the start of the input box to open the skills palette. It filters the invocable skills by slug, name, or description as you type; pick one with the arrow keys and Enter or a click to insert `/slug `. A space after a complete slug closes the palette so you can type the skill's arguments. The invocation runs through the skill's argument schema; if required parameters are missing the message is not sent and the composer reports the error instead of silently falling back to a plain send.

**Model Comparison:** Press **Cmd+Shift+M** (Mac) or **Ctrl+Shift+M** (Windows) to open side-by-side model comparison. Two panes stream responses from different models simultaneously for the same prompt. You can select which response to keep, send to a single pane, or close the comparison and continue with one model.

**Graceful Fallback:** If the selected model is no longer available, the chat resolves the effective model silently: the chat's saved choice wins while it still exists, then the global default, then the first usable model. A static notice appears beneath the model selector while the saved choice is stale; there is no toast or Undo control. The model list is cached for 30 seconds (no periodic refetch interval), and the fallback is applied wherever the effective model is resolved rather than through a separate SSE-error path.

**Citations:** When RAG search retrieves relevant documents, a collapsible citation list appears beneath the answer. Expanding it shows one numbered row per source with the document name, page number, relevance score, and a short excerpt from the matched chunk. The rows are informational only — they are not links and are not clickable; clicking the toggle collapses or expands the list.

**Message History:** Previous conversations are listed in the chat sidebar. Click any chat to resume. You can rename or delete chats from the sidebar menu.

---

## Documents

Upload documents in PDF, DOCX, XLSX, PPTX, TXT, MD, or CSV format. You can also submit YouTube URLs for transcript extraction. After upload, each document moves through status tracking: **pending** → **processing** → **completed** or **failed**. The collector parses, chunks, embeds, and stores documents automatically.

Supported formats include:

| Format | Extensions | Notes |
|--------|-----------|-------|
| PDF | `.pdf` | Text extraction + OCR fallback for scanned pages |
| Word | `.docx` | Full text and structure preservation |
| Excel | `.xlsx` | Tabular parsing |
| PowerPoint | `.pptx` | Slide text extraction |
| Markdown | `.md` | Direct parsing |
| Plain Text | `.txt` | Direct parsing |
| CSV | `.csv` | Tabular parsing |
| YouTube | URL | Transcript extraction |

RAG queries use hybrid search: vector similarity (LanceDB/Qdrant/pgvector/Chroma/Milvus) combined with PostgreSQL full-text search (tsvector/tsquery), merged via Reciprocal Rank Fusion. Relevant sources appear as citation badges in chat responses.

---

## Admin Dashboard

**Widgets:** Navigate to the **Widget** entry in the sidebar (platform group, path `/widgets`) to create and manage embeddable chat widgets. Configure branding (primary color, bot name, logo, avatar), workspace whitelist, and allowed CORS origins. All widget management writes (create, update, delete, whitelists, grants, ceilings) are license-gated: on Community an expired license leaves the existing widgets as a read-only list, unserved to websites. See [WIDGET.md](WIDGET.md) for integration details.

**MCP Connections:** The **MCP Connections** entry under the sidebar's Platform group (path `/mcp-connections`) lets you create, edit, test, and enable/disable external MCP servers that act as agent skills. The old settings address `/settings/connessioni-mcp` redirects to this page. Each connection specifies a transport type (`sse` or `streamable-http`), a URL, and optional headers.

**Analytics:** View token usage dashboards including daily usage, usage by model, and top users. Analytics help administrators monitor consumption and identify patterns.

**Event Logs:** Browse the audit trail of significant platform actions. Event logs capture authentication, document operations, settings changes, and administrative actions.

**System Settings:** Adjust runtime configuration via the UI. Infrastructure keys (JWT_SECRET, DATABASE_URL, ports) are read-only and require environment variable changes; all other keys are editable and take effect immediately.

---

## Settings

**LLM Provider:** Choose between Ollama (local), OpenAI, Anthropic, OpenRouter, Gemini, or any of the 15+ OpenAI-compatible providers (DeepSeek, Mistral, Kimi, NVIDIA NIM, Qwen, xAI, Z.AI/GLM, MiniMax, LM Studio, and more). Set model, temperature, and max tokens. The platform supports multi-provider configurations with a global default provider.

**Embedding Provider:** Use local Xenova/Transformers (air-gap compatible) or OpenAI embeddings. Local embeddings run entirely offline.

**Vector Database:** LanceDB (default, local), Qdrant (remote), pgvector (reuses PostgreSQL), Chroma (embedded), or Milvus (`--profile milvus` compose trio; set `MILVUS_URL` yourself). LanceDB requires no external server and works fully air-gapped. pgvector stores vectors in the same PostgreSQL instance used for structured data.

**API Keys:** Create and revoke `sk-` prefixed API keys for programmatic access. API keys are verified via a deterministic HMAC-SHA256 digest and a single indexed lookup on the key hash, with the Postgres unique index providing constant-time comparison.

**User Management:** Admins can list users, create accounts, and assign roles. Open registration is resolved by `ALLOW_REGISTRATION` (environment presence > global DB toggle in Settings → Mail e registrazione > default false).

**Roles & Permissions:** Create custom roles and assign permissions from the 49 the platform defines; the role editor presents them as 22 capability groups (workspace, project, chat, document, backup, webstudio, and others) so the list stays readable. You can also map menu sections to control sidebar visibility. The 16 menu sections are dashboard, chat, documents, knowledgeBase, workspaces, projects, marketplace, mcpConnections, eventLog, analytics, widget, settings, uploads, skills, plugins, and webStudio.

---

## Widget Embedding

Admins create widgets on the top-level **Widget** page (sidebar → Widget, path `/widgets`), then copy the embed code (script tag or iframe). External websites include the script tag to load a floating chat widget powered by the platform's RAG knowledge. Each widget can be scoped to specific workspaces and customized with branding fields such as primary color, bot name, and avatar.

Widgets use a two-step embedding pattern: a loader JavaScript file creates an iframe pointing to the widget panel HTML. This isolates the widget from the host page and prevents XSS risks. For full integration details, see [WIDGET.md](WIDGET.md).

---

## Multi-Language Support

The UI is available in English, Italian, Russian, German, French, Spanish, Chinese, and Portuguese. Switch languages via the language selector in the UI. Translation parity across all eight languages is validated via `pnpm i18n:check`.

Language preference is persisted to localStorage and applies immediately without a page reload. All chat UI labels, settings descriptions, and error messages are translated. New features must include translations for all supported languages before merge.
