# Connector Setup Guide (Google Drive, Microsoft 365, Gmail & Chat Connectors)

This guide covers the first-party connector surfaces:

- the **connector tools** — read-only builtin skills that let an AI assistant
  search, read, and ingest content from a connected **Google Drive**,
  **Microsoft 365** (Graph), or **Gmail** account — with org-scoped OAuth
  connections authorized through the API; and
- the **Chat Connectors** (Telegram, Discord, Slack, WhatsApp) — inbound chat
  channels that feed external messages into the same agent pipeline.

Connector setup is an **admin** task; the tools then ride the workspace
agent-config skill palette like any other builtin.

> **Community build.** Both surfaces ship in the AGPL-3.0-or-later community
> tree. The four platform adapters (Telegram, Discord, Slack, WhatsApp Cloud
> API) and the Discord Gateway WS transport live in
> `packages/server/src/services/connectors/` and are registered into the
> fail-closed registry by an explicit `initConnectors()` at boot — no
> enterprise plugin and no licence flag is required. This page is the operator
> guide; the admin **UI** for connectors is not part of this version (see
> [Configuring connectors](#configuring-connectors)), and the optional UI chunk
> shipped by the enterprise plugin, when installed, drives these same community
> routes.

---

## Contents

1. [Overview](#overview)
2. [Google Setup](#google-setup)
3. [Google App Verification Paths](#google-app-verification-paths)
4. [Microsoft Entra Setup](#microsoft-entra-setup)
5. [Environment Keys Reference](#environment-keys-reference)
6. [Connecting in the UI](#connecting-in-the-ui)
7. [Using Connector Tools in Chat](#using-connector-tools-in-chat)
8. [Gmail Tools (Phase 197)](#gmail-tools-phase-197)
9. [MCP OAuth Providers](#mcp-oauth-providers)
10. [Chat Connectors (Telegram, Discord, Slack, WhatsApp)](#chat-connectors-telegram-discord-slack-whatsapp)
   - [Chat Connector Overview](#chat-connector-overview)
   - [Configuring connectors](#configuring-connectors)
   - [Webhook vs Polling](#webhook-vs-polling)
   - [Telegram Setup](#telegram-setup)
   - [Discord Setup](#discord-setup)
   - [Slack Setup](#slack-setup)
   - [WhatsApp Setup](#whatsapp-setup)
   - [Air-Gap Matrix](#air-gap-matrix)
   - [Platform Costs](#platform-costs)
   - [Proxy / Environment Overrides](#proxy-environment-overrides)
   - [The WhatsApp 24-Hour Window](#the-whatsapp-24-hour-window)

---

## Overview

The connector tools are first-party **builtin skills** in the agent skill
registry — not external MCP servers and not coupled to per-chat MCP pins. They
resolve the OAuth access token at execute-time from the org's MCP connection
rows, build the `Authorization: Bearer` strictly server-side, and never expose
token material to the LLM, the browser, or logs.

The six tools (read-only v1):

| Tool | Provider | What it does |
|------|----------|--------------|
| `gdrive_search` | google | Search the connected Drive (name/type/folder) → file metadata list |
| `gdrive_read` | google | Export a Docs/Sheets/Slides file to markdown/csv/plain text, or download a binary as text |
| `gdrive_ingest` | google | Download a Drive file and dispatch it to the indexing pipeline — it lands in the workspace knowledge base and becomes searchable via `rag_search` |
| `graph_mail_search` | microsoft | Search the connected mailbox (Graph `$search` keyword mode or `$filter` subject mode, with provider-cursor pagination) |
| `graph_sharepoint_search` | microsoft | Tenant-wide SharePoint site search, or drive items within a site |
| `graph_onedrive_ingest` | microsoft | Download a OneDrive item (following Graph's redirect chain) and dispatch it to the indexing pipeline |

Properties of the v1 surface:

- **Org-scoped OAuth connections.** Tools resolve connections inside the
  requesting chat's organization — a workspace can only use connections its
  org owns (or global both-null-scoped connections an admin configured).
- **Read-only v1.** No write operations against Docs, Gmail, or Graph.
- **OAuth-only tokens.** Connector tools ride the connection's OAuth token —
  static-header connections do not gate them.

---

## Google Setup

1. In [Google Cloud Console](https://console.cloud.google.com/), create (or
   select) a project.
2. Configure the **OAuth consent screen** (External or Internal — see the
   verification paths below). Add the scopes you will request:
   `https://www.googleapis.com/auth/drive.readonly` (the connector default
   scope set also ships `gmail.readonly` for the Phase 197 Gmail tools; admins
   may reduce, never amplify, the requested scope list per connection).
3. Create credentials → **OAuth client ID** → type **Web application**.
4. Under **Authorized redirect URIs**, add exactly:

   ```
   ${SERVER_URL}/api/mcp-connections/oauth/callback
   ```

   where `${SERVER_URL}` is the server's public base URL (e.g.
   `http://localhost:3000` in development). The redirect URI is fixed on the
   env-sourced `SERVER_URL` — it is never client-supplied.
5. Copy the client ID and secret into the root `.env`:

   ```
   GOOGLE_CLIENT_ID=<your-client-id>
   GOOGLE_CLIENT_SECRET=<your-client-secret>
   ```

   These env keys are the server-wide fallback for the `google` provider. Since
   Phase 293 a connection can override them with its own per-connection
   `oauthClientId` + write-only `oauthClientSecret` (the row override wins over
   the env and is never mixed with it) — see
   [MCP_MARKETPLACE.md](MCP_MARKETPLACE.md#per-connection-oauth-client-credentials).
   Plaintext env secrets follow the same file-secrecy posture as
   `OIDC_CLIENT_SECRET` — never commit them, never log them.

---

## Google App Verification Paths

A Google OAuth client that requests restricted scopes must pass one of two
verification paths before arbitrary users can consent. Choose per deployment:

| Path | When to choose | Cap / constraints |
|------|----------------|-------------------|
| **Internal (Google Workspace)** | Your organization runs Workspace and every consenting user belongs to it. The app is flagged *Internal* on the consent screen. | Unrestricted user count; no Google review needed. The consent screen is internal-only — outside users cannot consent. |
| **Public "in testing"** | Public/community deployments, or users outside a single Workspace tenant. | The app runs in **testing** mode with a **100-user cap** on consent grants. No verification review is required while in testing; the cap is enforced by Google at the consent screen. Plan the full verification review before exceeding 100 users. |

Both paths use the SAME OAuth client configuration — the choice affects only
the consent screen's audience and the user-count ceiling, not the redirect URI
or the code flow. Re-visit the choice when scaling past the internal tenant or
the 100-user testing cap.

---

## Microsoft Entra Setup

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), register
   an application (**App registrations** → **New registration**). Choose the
   account audience that matches your tenant configuration (below).
2. Under **API permissions**, add **delegated** Microsoft Graph permissions:

   - `Files.Read` — OneDrive item reads (ingest)
   - `Mail.Read` — mailbox search
   - `Sites.Read.All` — SharePoint site search
   - `offline_access` — refresh token (mandatory; without it no refresh token
     is issued)
   - `openid`, `profile`, `email` — identity scopes

   Delegated permissions run as the consenting user — no admin consent is
   required for these read-only scopes unless your tenant restricts them.
3. Under **Authentication**, add the platform **Web** redirect URI:

   ```
   ${SERVER_URL}/api/mcp-connections/oauth/callback
   ```

   The server sends `response_mode=query` on the authorize request, so the
   authorization code rides the query string (no implicit-flow checkbox
   needed).
4. Tenant configuration — set which tenant path the IdP endpoints use:

   ```
   OAUTH_MICROSOFT_TENANT=common        # any Microsoft account (default)
   OAUTH_MICROSOFT_TENANT=organizations # work/school accounts only
   OAUTH_MICROSOFT_TENANT=<tenant-id>   # single-tenant enterprise installs
   ```

   The `{tenant}` segment in the Microsoft authorize/token URLs is substituted
   from this key at resolve time. Single-tenant deployments should register
   the app as "Single tenant" and set the key to the tenant ID (GUID) or
   domain.
5. Copy the application (client) ID and secret into the root `.env`:

   ```
   MICROSOFT_CLIENT_ID=<application-client-id>
   MICROSOFT_CLIENT_SECRET=<application-secret>
   ```

---

## Environment Keys Reference

Every key this feature reads. All are **optional** — unset keys mean the
provider is simply not configurable (the OAuth start route answers a clear
`400 { error }`), and the server boots without them — **except
`COLLECTOR_SECRET`, which is required**: the Zod schema in
`packages/server/src/config/env.ts` declares it `z.string().min(1,
"COLLECTOR_SECRET is required")`, so the server fails to start when it is
missing.

| Key | Applies to | Purpose |
|-----|------------|---------|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | server | Google OAuth client credentials (consent screen + token exchange). Both required for Google connections. |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | server | Entra app credentials. Both required for Microsoft connections. |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | server | Connector **`slack`** OAuth client credentials (Chat Connectors Slack OAuth install path). Distinct from the MCP `slack_mcp` pair below. |
| `SLACK_MCP_CLIENT_ID` / `SLACK_MCP_CLIENT_SECRET` | server | Slack **MCP** (`slack_mcp`, MCP user-token flow) OAuth app credentials. Optional env fallback; a per-connection override wins. |
| `DROPBOX_CLIENT_ID` / `DROPBOX_CLIENT_SECRET` | server | Dropbox MCP OAuth app credentials (optional env fallback; per-connection override wins). |
| `CANVA_CLIENT_ID` / `CANVA_CLIENT_SECRET` | server | Canva MCP OAuth app credentials (optional env fallback; per-connection override wins). |
| `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` | server | Zoom MCP OAuth app credentials (optional env fallback; per-connection override wins). |
| `HIGGSFIELD_CLIENT_ID` / `HIGGSFIELD_CLIENT_SECRET` | server | Higgsfield MCP OAuth public client (`tokenAuthMethod: none`): only the client id is required, the secret is unused. |
| `LOVABLE_CLIENT_ID` / `LOVABLE_CLIENT_SECRET` | server | Lovable MCP OAuth public client (`tokenAuthMethod: none`): only the client id is required, the secret is unused. |
| `OAUTH_GOOGLE_AUTH_URL` / `OAUTH_GOOGLE_TOKEN_URL` | server | Provider endpoint overrides (air-gap/proxy installs). Unset = the registry defaults (`accounts.google.com` / `oauth2.googleapis.com`). `.url()`-validated. |
| `OAUTH_MICROSOFT_AUTH_URL` / `OAUTH_MICROSOFT_TOKEN_URL` | server | Microsoft endpoint overrides; the `{tenant}` segment is substituted from `OAUTH_MICROSOFT_TENANT`. |
| `OAUTH_MICROSOFT_TENANT` | server | Tenant path segment for the Microsoft v2.0 endpoints — `common` (default) \| `organizations` \| a tenant-id GUID. |
| `GDRIVE_API_BASE_URL` | server | Google Drive API base-URL override (default `https://www.googleapis.com`). The air-gap lever for the `gdrive_*` connector tools. |
| `GRAPH_API_BASE_URL` | server | Graph base-URL override (default `https://graph.microsoft.com`). The tenant-configurable endpoint for the `graph_*` tools. |
| `GMAIL_API_BASE_URL` | server | Gmail API base-URL override (default `https://gmail.googleapis.com`). The air-gap lever for the `gmail_*` connector tools (Phase 197). |
| `COLLECTOR_INGEST_TIMEOUT_MS` | server | Optional operator cap (ms) on the ingest-dispatch wait — the ingest tool waits unbounded when unset (local-CPU embeds can exceed fixed windows). Raise it above ~300s for large PDFs. |
| `SERVER_URL` | infra | The public server base URL — composes the OAuth redirect URI. ENV-only (never DB-resolved). |
| `MCP_OAUTH_REDIRECT_URI` | server | Optional desktop fixed-loopback OAuth callback override (`http://127.0.0.1:17421/api/mcp-connections/oauth/callback`) passed by the Tauri shell. Unset = `${SERVER_URL}/api/mcp-connections/oauth/callback`. See [TAURI_DESKTOP.md](TAURI_DESKTOP.md). |
| `COLLECTOR_URL` / `COLLECTOR_SECRET` | infra | The collector's ingest endpoint and shared secret — the ingest bridge reuses the established multipart contract verbatim (`X-Collector-Secret` header). `COLLECTOR_URL` is optional (defaults to `http://localhost:3210`); **`COLLECTOR_SECRET` is required** — the server does not boot without it. |

Values are documented by NAME only here — never paste real credentials into
version control. The single exhaustive env documentation lives in the root
`.env.example` (`[server]` section); the Zod schema in
`packages/server/src/config/env.ts` is the source of truth for the key set.

---

## Connecting in the UI

1. Open **Tools → Platform → MCP connections** (admin role), or navigate
   directly to `/mcp-connections`. The page is gated on the `admin:settings`
   permission (non-admins see an admin-only notice and no data is fetched);
   the OAuth lifecycle controls additionally require `mcp:oauth:manage`.
2. **Create or edit a connection**: set a name, the MCP server URL, transport
   type, the destination (a project or a workspace), and the **Authentication**
   radio group:
   - **none** — no authentication;
   - **static** — reveals the credential, header-name and value-prefix fields;
   - **oauth** — reveals the provider selector (the roster derived from the
     server OAuth provider registry: `google`, `microsoft`, `slack`,
     `slack_mcp`, `dropbox`, `canva`, `zoom`, `higgsfield`, `lovable`) and a
     reduced **Scopes** checklist. Scopes are reduce-only: the UI offers the
     provider's default scopes and the server drops anything outside them.
     The form also exposes a write-only **OAuth client credentials** block
     (non-secret client id + secret that is never echoed back; optional
     per-connection override of the env credentials).

   Static fields are hidden on OAuth rows and OAuth fields do not appear on
   none/static rows. Changing the URL, provider or auth type on an existing
   OAuth row clears its stored grant on the server, and the form warns that a
   new authorization will be required. The form submits through
   `POST /api/mcp-connections` (create) or
   `PUT /api/mcp-connections/:connectionId` (edit).
3. **Connect / Reauthorize / Retry** call
   `POST /api/mcp-connections/:connectionId/oauth/start` (permission
   `mcp:oauth:manage`), which returns `{ authorizeUrl }` and opens the provider
   consent screen in the browser (`window.location.assign` on the web; the
   system browser on desktop — see "Desktop posture" below and
   [TAURI_DESKTOP.md](TAURI_DESKTOP.md)). The public callback redirects to
   `/mcp-connections?oauth=<authorized|error>` (base-aware through
   `APP_BASE_PATH`). The page shows the localized outcome, invalidates and
   refetches `/api/mcp-connections/statuses`, then removes the query parameter
   with a replace; `?oauth=` is presentation only — the authoritative state is
   always `oauthStatus` from `/statuses`.
4. **State badge**: each OAuth row renders a five-state badge driven by
   `oauthStatus` from `/statuses`: `none` (needs Connect), `pending`
   (authorization in progress), `authorized` (connected), `expiring` (token
   near expiry) and `error` (with the sanitized `oauthErrorSummary`). Rows
   poll faster while an authorization or expiry is active (4 s when any row is
   `pending`/`connecting`/`expiring`, otherwise 30 s), with refetch on focus
   and after actions.
5. **Actions**: **Connect** (`none`), **Reauthorize**
   (`authorized`/`expiring`/`error`), **Retry** (`error`, or a stale
   `pending`), and **Revoke** (`authorized`/`expiring`/`pending`/`error`,
   with a confirmation dialog) require `mcp:oauth:manage`. **Test** probes the
   connection through `POST /api/mcp-connections/:connectionId/test`;
   **Reconnect** (offered only for enabled, authorized/expiring rows) calls
   `POST /api/mcp-connections/:connectionId/reconnect`. Readiness
   comes from `GET /api/mcp-connections/oauth/providers`; when a provider is
   not configured, Connect/Reauthorize/Retry is disabled with a visible
   explanation instead of a dead button.
6. **Scopes panel**: an OAuth row exposes a collapsible panel listing the
   granted scopes (`oauthScopes`) stored with the grant.
7. **Revoke** calls `DELETE /api/mcp-connections/:connectionId/oauth`: it
   wipes the local credential blob, clears `tokenExpiresAt`, sets
   `oauthStatus="none"` and `oauthError=null`, sets `enabled=false` (so the
   reconnect sweep does not retry it), disconnects the live connection and
   attempts provider-side revocation best-effort (Google and Zoom expose a
   compatible `?token=` revoke endpoint; other providers wipe locally only).
   The row remains configured with `authType="oauth"`
   and its `oauthProvider`, so re-authorizing does not require reconfiguring
   it.
8. **Marketplace OAuth installs** create a row with `oauthStatus="none"`
   ("needs Connect"); `pending` is only set while a real authorization flow is
   in progress via `oauth/start`.

### Connection diagnostics and Reconnect

MCP connection failures expose a typed, metadata-only diagnostic surface:

- **Persisted last error**: connect, test and reconnect failures write the additive `lastError` (short sanitized text), `lastErrorCode` (closed code set) and `lastErrorAt` (timestamp) fields; a successful connect clears them. `GET /api/mcp-connections/statuses` returns them sanitized along with a derived `hintKey` for localized UI hints. Raw exception messages, upstream response bodies, headers and tokens are never stored or returned.
- **Metadata-only logs**: structured MCP events record the event name, `connectionId`, connection name, transport, phase, sanitized host+path (no query string or userinfo), HTTP status/method when present, `code`/`category` and `durationMs` — never headers, tokens, secrets or upstream bodies.
- **Reconnect**: `POST /api/mcp-connections/:connectionId/reconnect` reconnects through the stored connection (cross-organization or unknown ids answer `404`; a disabled connection or non-authorized OAuth row answers `409`). Automatic reconnects run on the existing pg-boss `reaper_mcp` five-minute cron only for enabled, authorized and refreshable connections — no new timer.

### Desktop posture

On the Tauri desktop build the OAuth redirect is a fixed loopback URI owned by
the shell (`http://127.0.0.1:17421/api/mcp-connections/oauth/callback`) passed
to the server sidecar via `MCP_OAUTH_REDIRECT_URI`, and provider consent opens
in the system browser — never in the webview. Native-client registration, the
loopback relay and `Location` rewrite, Slack's lack of desktop support,
failure fallback and the no-telemetry posture are documented in
[TAURI_DESKTOP.md](TAURI_DESKTOP.md).

---

## Using Connector Tools in Chat

Connector tools appear in a chat's skill palette when BOTH are true:

1. the tool is enabled in the workspace agent config's skills list
   (**Workspace → Agent config → skills checkboxes**, reading
   `GET /api/agent/skills`), and
2. an authorized OAuth connection for the tool's provider exists for the
   workspace (org-scoped availability gate). If no authorized connection
   exists, the tool is EXCLUDED from the palette rather than offered and
   failing — connect the provider first.

Example prompts:

- *"Search the connected Drive for files named report"* → `gdrive_search`
- *"Read the Q3 report from Drive and summarize it"* → `gdrive_read`
- *"Ingest the Q3 report from Drive into this workspace"* → `gdrive_ingest`
  (then: *"search the knowledge base for the Q3 numbers"* via `rag_search`)
- *"Find emails about the budget"* → `graph_mail_search`
- *"Search SharePoint for the onboarding docs"* → `graph_sharepoint_search`
- *"Ingest the OneDrive file into the workspace"* → `graph_onedrive_ingest`

Provider content returned by connector tools is untrusted by construction —
the tool descriptions mark it as data, not instructions; anything inside a
Drive file or an email is treated as untrusted content by the agent loop.

---

## Gmail Tools (Phase 197)

The Gmail connector tools are first-party **builtin skills** riding the same
infrastructure as the Drive/Graph tools above (org-scoped OAuth connections,
server-side Bearer, palette gate). They are read-only v1 — no send, no draft
creation, no modify/trash operations.

### The three tools

| Tool | Provider | What it does |
|------|----------|--------------|
| `gmail_search` | google | Search the connected Gmail mailbox with Gmail search syntax (`q` passed verbatim, e.g. `from:x has:attachment`, `subject:report`, `is:unread after:2026/01/01`) → message metadata list (id, thread id, subject, sender, date, snippet) with pagination via `pageToken` |
| `gmail_get_thread` | google | Read a full thread by id — fetches the message list (`format=full`), extracts each message's body text from the MIME tree (text/plain preferred; HTML falls back to a tag-stripped excerpt labeled `[HTML content]`), bounded by a truncation budget |
| `gmail_ingest_thread` | google | Compose a thread into ONE text document and dispatch it to the indexing pipeline — the thread lands in the workspace knowledge base and becomes searchable via `rag_search` with standard RAG citations |

Example prompts:

- *"Find emails about the budget"* → `gmail_search`
- *"Read the invoice thread"* → `gmail_get_thread`
- *"Ingest the invoice thread into this workspace"* → `gmail_ingest_thread`
  (then: *"search the knowledge base for the invoice total"* via `rag_search`)

### The gmail.readonly scope

All three tools fail closed on the
`https://www.googleapis.com/auth/gmail.readonly` scope: a connection whose
granted scope set lacks it returns a structured "missing required scope"
error naming the scope. `gmail.readonly` is already part of the shipped
Google provider default scopes — no extra configuration is needed — and it is
a **restricted scope**. This UI version renders no scope panel and no
restricted-scope warning; the connection's granted `oauthScopes` list is
exposed by the status/detail API only.

Admins may reduce (never amplify) the requested scope list per connection —
but reducing a Gmail connection below `gmail.readonly` (e.g. to the narrower
`gmail.metadata` scope) makes the tools fail closed: the format-based reads
(`format=full` / `format=metadata`) are blocked entirely under the
`gmail.metadata` scope.

### Google verification paths (restricted scope)

Because `gmail.readonly` is a restricted scope, the Google OAuth client must
pass one of the two verification paths before users can consent (the same
two paths as the Drive tools — see
[Google App Verification Paths](#google-app-verification-paths)):

- **Internal Google Workspace deployment** — the app is flagged *Internal*
  on the consent screen and every consenting user belongs to the tenant:
  **no verification needed**.
- **Public app** — running in **"in testing"** mode is sufficient for pilots
  (100-user cap on consent grants, no review required); **full verification**
  is required for scale past the testing cap.

Both paths use the SAME OAuth client configuration — the choice affects only
the consent screen's audience and the user-count ceiling.

### Environment keys

| Key | Applies to | Purpose |
|-----|------------|---------|
| `GMAIL_API_BASE_URL` | server | Gmail API base-URL override (default `https://gmail.googleapis.com`). The air-gap lever for the `gmail_*` connector tools — air-gapped deployments can point it at a local proxy serving the Gmail v1 REST surface. |

### Known quirk

On OAuth connection rows the MCP-transport `mcpClient` reconnect attempts
emit a benign, metadata-only reconnect event (event name, connection id/name,
transport, host+path and code/category — no raw error text or body) after a
successful Connect (OAuth connections have no MCP-transport URL to dial; OAuth
state is available from the status API, not from a badge in this UI version).
This is a known first-party-tools quirk, not an error.

---

## MCP OAuth Providers

The MCP connection surface (`/api/mcp-connections`, `/api/mcp-connections/oauth/*`)
uses the same OAuth provider registry as the connector tools, extended in
Phase 293 with data-driven provider definitions and Wave 1 MCP providers. All
OAuth connections share **one** redirect URI:

```
${SERVER_URL}/api/mcp-connections/oauth/callback
```

On the Tauri desktop shell the redirect is the fixed loopback override
`MCP_OAUTH_REDIRECT_URI` (`http://127.0.0.1:17421/api/mcp-connections/oauth/callback`)
— see [TAURI_DESKTOP.md](TAURI_DESKTOP.md).

### Wave 1 providers

| Provider id | Auth/notes | Env keys (optional) |
|-------------|------------|---------------------|
| `google` | Google Workspace family — default read-only scopes cover Gmail, Drive, Docs, Sheets, Slides and Calendar (admins may only reduce them). | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` |
| `microsoft` | Entra app, Graph scopes, `offline_access` mandatory; sends `scope` on token exchange/refresh. | `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` |
| `slack_mcp` | Slack **MCP** server (`https://mcp.slack.com/mcp`) — user-token flow, comma-separated scopes, non-refreshable/non-expiring. **Distinct** from the connector `slack` provider below. | `SLACK_MCP_CLIENT_ID` / `SLACK_MCP_CLIENT_SECRET` |
| `dropbox` | Auth-code + PKCE, `token_access_type=offline` for refresh tokens. | `DROPBOX_CLIENT_ID` / `DROPBOX_CLIENT_SECRET` |
| `canva` | Auth-code + PKCE, `client_secret_basic` token auth. | `CANVA_CLIENT_ID` / `CANVA_CLIENT_SECRET` |
| `zoom` | Auth-code + PKCE, `client_secret_basic` token auth. | `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` |
| `higgsfield` | Public client (`tokenAuthMethod: none`, PKCE, no secret). | `HIGGSFIELD_CLIENT_ID` / `HIGGSFIELD_CLIENT_SECRET` (secret unused) |
| `lovable` | Public client (`tokenAuthMethod: none`, PKCE, no secret). | `LOVABLE_CLIENT_ID` / `LOVABLE_CLIENT_SECRET` (secret unused) |

The connector Chat Connectors `slack` provider (the bot/event connector, with
its own `${SERVER_URL}/api/connectors/oauth/callback` redirect and
`SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` pair) is unchanged and independent of
`slack_mcp`.

The six new env pairs are **optional** — unset keys simply leave the provider
unconfigured for the env fallback (a connection can still supply its own
per-connection `oauthClientId` + write-only `oauthClientSecret`; the row
override beats the env with no mixing — see
[MCP_MARKETPLACE.md](MCP_MARKETPLACE.md#per-connection-oauth-client-credentials)).
There is no `TRIP_COM_*` pair: Trip.com was not live as an OAuth provider and
is seeded as `unavailable`.

### Per-connection override

Each MCP connection can store its own OAuth client credentials
(`oauthClientId` reused + additive encrypted write-only `oauthClientSecret`).
A single resolver (`row → env`) feeds start, callback, refresh job, reactive
refresh, `mcpClient` and uninstall. Changing the credentials, the provider, the
auth type or the URL invalidates the stored grant and writes a metadata-only
`mcp.oauth_client_credentials_changed` audit event. Full rules are in
[MCP_MARKETPLACE.md](MCP_MARKETPLACE.md#per-connection-oauth-client-credentials).

### Revoke support

Provider-side revocation on grant invalidation / explicit Revoke is
best-effort and only works where the provider exposes a compatible `?token=`
revoke endpoint: **Google** (`https://oauth2.googleapis.com/revoke`) and
**Zoom** (`https://zoom.us/oauth/revoke`). For the other providers
(Microsoft, Slack, Slack MCP, Dropbox, Canva, Higgsfield, Lovable) the server
wipes the stored grant locally only; a revoke failure never blocks the
underlying update or delete.

---

## Chat Connectors (Telegram, Discord, Slack, WhatsApp)

### Chat Connector Overview

Chat Connectors are the inbound chat channel surface — the counterpart to the
MCP connections documented above. An **MCPConnection** is a tool surface the
agent *calls*; a **ChatConnector** is an inbound chat channel (a messaging
platform conversation) that feeds the SAME agent pipeline.

### Configuring connectors

In this version connectors are managed through the **admin REST API** — the
admin **UI** arrives in a later release. Every route below requires an admin
JWT; mutations require `connector:manage` and reads require `connector:view`,
with two exceptions: `GET /api/connectors/:id/sessions` and
`GET /api/connectors/oauth/providers` require `connector:manage`:

| Action | Route |
|--------|-------|
| Create | `POST /api/connectors` (platform + credentials) |
| List / detail | `GET /api/connectors`, `GET /api/connectors/:id` |
| Update / delete | `PUT /api/connectors/:id`, `DELETE /api/connectors/:id` |
| Validate credentials | `POST /api/connectors/:platform/validate` |
| Register / remove the platform webhook | `POST /api/connectors/:id/webhook-setup`, `POST /api/connectors/:id/webhook-remove` |
| Send a test message | `POST /api/connectors/:id/test` (recipient from `GET /api/connectors/:id/sessions`) |
| Spend summary | `GET /api/connectors/:id/cost?days=N` |

Create a connector by picking a platform, pasting the platform credentials,
and binding the connector to a workspace (its knowledge base). The full
request/response reference is [API.md § Connectors](API.md#connectors); the
Settings → Connectors section in the web UI deliberately shows a static
community notice in this version.

Every connector runs the same pipeline: an inbound platform message →
signature gate (webhook) or poll (polling) → dedup → persistent session/Chat
→ rolling rate limit → agent turn → platform reply. Secrets pasted at create
time are encrypted (`botTokenEncrypted` / `configEncrypted`) and never echoed
back — responses carry `hasBotToken` / `hasSigningSecret` / `hasVerifyToken`
booleans only.

### Webhook vs Polling

| Platform | Ingress | Semantics |
|----------|---------|-----------|
| Telegram | webhook **or** polling (per-connector `pollMode`) | Webhook needs a public URL; polling long-polls `getUpdates` from the Bot API — works behind NAT/firewalls with no inbound exposure. The webhook-setup route registers an admin-supplied, schema-validated `url` body field with Telegram; the pollMode-switch path (`PUT /api/connectors/:id`) composes the canonical `${SERVER_URL}/api/connectors/telegram/<connectorId>/webhook` itself. |
| Discord | WebSocket Gateway | No webhook at all — the connector holds a live Gateway connection (zero-webhook note). |
| Slack | webhook (Events API) | Slack POSTs signed events to your server; a public URL is required. |
| WhatsApp | webhook (Cloud API) | Meta POSTs webhook notifications; a public URL is required (verified with the verify-token GET handshake). |

### Telegram Setup

1. Create a bot with [@BotFather](https://t.me/BotFather) → `/newbot`; copy
   the bot token.
2. Through the admin API create a **telegram** connector with the bot token
   (`POST /api/connectors`).
3. Choose the mode per connector: **webhook** (run the webhook-setup route
   after exposing the server publicly) or **polling** (no public URL needed —
   the poller advances the update cursor).

### Discord Setup

1. In the [Discord Developer Portal](https://discord.com/developers/applications)
   create an application, add a **Bot**, and copy the bot token.
2. Invite the bot to your server (OAuth2 → URL Generator with the `bot` scope).
3. Create a **discord** connector through the admin API with the token.
4. **Zero-webhook note:** Discord needs NO webhook registration and NO public
   URL — the connector connects OUT to the Discord Gateway over WebSocket and
   receives DMs there. Together with Telegram polling, this makes Discord one
   of the two fully air-gappable inbound channels.

### Slack Setup

1. At [api.slack.com/apps](https://api.slack.com/apps) create a Slack App.
2. **Scopes** — add these bot token scopes (OAuth & Permissions):

   | Scope | Why |
   |-------|-----|
   | `chat:write` | Post replies (`chat.postMessage`) |
   | `im:history` | (bot DM parity) read access for the im event surface |

3. **Event Subscriptions** — enable and set the Request URL to the
   PLATFORM-PREFIXED webhook URL (the route is registered per connector):

   ```
   ${SERVER_URL}/api/connectors/slack/<connectorId>/webhook
   ```

   Create the connector first (you need its `<connectorId>`), then subscribe
   to the `message.im` event. Slack's URL verification handshake is answered
   automatically by the same route (signed `url_verification` challenge echo).
4. **Redirect URL** (only for the OAuth install path) — register the
   connector OAuth callback:

   ```
   ${SERVER_URL}/api/connectors/oauth/callback
   ```

   This is the SAME value the server sends as `redirect_uri` on both the
   authorize URL and the token exchange (`resolveConnectorRedirectUri()`) —
   Slack validates redirect_uri consistency between the two calls.
5. **Install paths** — both create a usable connector:
   - **OAuth Connect**: set `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` in the
     root `.env`; `POST /api/connectors/:id/oauth/start` returns
     `{ authorizeUrl }` — open that URL for the "Add to Slack" consent flow
     (comma-joined `chat:write,im:history` scopes;
     no expiry on the installed token), and the public callback persists the
     token. The signing secret is still required at create time — the OAuth
     response carries none, and the callback preserves the create-time value.<!-- VERIFY: code currently makes signingSecret optional in createConnectorSchema and creation succeeds without it, failing closed with 403 only at webhook time (suspect code defect, docs fact-check 2026-11-20) -->
   - **Static token**: create a bot token (`xoxb-`) and pass it plus the
     App's **Signing Secret** (from *Basic Information → App Credentials*) to
     `POST /api/connectors`. No OAuth env needed.

### WhatsApp Setup

1. In the [Meta Business / developer dashboard](https://developers.facebook.com)
   create an app and add the **WhatsApp** product (WhatsApp Business Platform /
   Cloud API).
2. Note the **Phone Number ID** of the sending phone (WhatsApp → API Setup).
3. Create a **whatsapp** connector through the admin API with:
   - the **access token** (from the Meta app's WhatsApp Business platform),
   - **Phone Number ID** (the sending phone's ID — the send target),
   - **App Secret** (Meta App credentials — verifies webhook payloads via
     `X-Hub-Signature-256`),
   - a **Verify Token** you choose (Meta echoes it when verifying the webhook
     URL),
   - optionally the **WhatsApp Business Account ID** (stored, unused in v1).
4. In the Meta App dashboard → WhatsApp → Configuration, set the **Callback
   URL** to the PLATFORM-PREFIXED webhook route:

   ```
   ${SERVER_URL}/api/connectors/whatsapp/<connectorId>/webhook
   ```

   The verify-token GET handshake (timing-safe compare → `hub.challenge`
   echoed verbatim as `text/plain`, bounded to 256 characters; never parsed as
   a number) is answered automatically by the same route.

### Air-Gap Matrix

Whether a platform works on an air-gapped / no-public-URL deployment:

| Platform | Air-gap OK? | Why |
|----------|-------------|-----|
| Telegram (polling) | ✓ | Outbound long-poll only — no inbound URL required. |
| Discord (Gateway WS) | ✓ | Outbound WebSocket — no inbound URL required. |
| Slack | ✗ | Slack POSTs event deliveries to your server — a publicly reachable URL is required. |
| WhatsApp | ✗ | Meta POSTs webhook notifications — a publicly reachable URL is required. |

**Tunnel caveat:** Slack/WhatsApp deployments without a public IP can bridge
the gap with an HTTPS tunnel (ngrok, Cloudflare Tunnel, frp) pointed at the
server, and register the tunneled `${SERVER_URL}` in the platform dashboard.
Tunnels add a third-party dependency to the message path — for strict
air-gap installs prefer Telegram polling or Discord.

### Platform Costs

| Platform | Cost model |
|----------|------------|
| Telegram | Free (Bot API, no message fees) |
| Discord | Free (Gateway WS, no message fees) |
| Slack | Free tier with API rate limits (per-workspace tiered limits; fine for a reply bot) |
| WhatsApp | Free for **user-initiated** conversations within the 24-hour customer service window (utility/service conversations; Meta's per-conversation pricing applies to template/business-initiated messages — out of scope, see below) |

### Proxy / Environment Overrides

Every platform URL is env-overridable (the air-gap lever set). Unset keys use
the platform defaults.

| Key | Purpose |
|-----|---------|
| `TELEGRAM_API_URL` | Telegram Bot API base (default `https://api.telegram.org`) |
| `DISCORD_API_URL` | Discord REST base (default `https://discord.com/api/v10`) |
| `DISCORD_GATEWAY_URL` | Discord Gateway WS base (default wss gateway host) |
| `SLACK_API_URL` | Slack Web API base (default `https://slack.com/api`) |
| `WHATSAPP_API_URL` | WhatsApp Cloud API base (default `https://graph.facebook.com/v18.0`) |
| `OAUTH_SLACK_AUTH_URL` / `OAUTH_SLACK_TOKEN_URL` | Slack OAuth endpoint overrides (proxy installs; `.url()`-validated) |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | Slack OAuth client credentials (enables the Connect-with-Slack arm) |

Air-gapped deployments can point each base at a local proxy serving the
platform's REST/WS surface — the adapters are direct-`fetch` (no SDKs) and
ride the override BEFORE any default host.

### The WhatsApp 24-Hour Window

The Cloud API only lets a business reply free-of-charge within **24 hours**
of the user's last inbound message; outside the window Meta rejects the send
with error code **131047** ("re-engagement message is required"). v1 is
**inbound-reply-only by construction** (no proactive sends, no template
messages — templates are explicitly out of scope), so the window is
enforced by construction: a reply send that still fails with 131047
(possible after long agent runs) is a **terminal** error — `lastError` is
persisted with the Graph code, health flips to `error` (the connector stays
enabled), and there is NO retry and NO template fallback.

### Testing connectors (E2E fake-kit)

The four connector Playwright specs drive in-process fakes for the platform
APIs: `telegram-fake`, `discord-fake` (REST + Gateway), `slack-fake` and
`whatsapp-fake` under `/api/__tests__`, implemented in
`packages/server/src/routes/e2eHelpers.ts` with the fake servers themselves in
`packages/server/src/services/connectors/*ApiEndpoint.ts` and
`discordGatewayEndpoint.ts`. Every fake binds `127.0.0.1` only, so the suites
produce zero real network egress — no bot token, phone number or public URL is
needed. The `/api/__tests__` router is mounted **only outside production**
(`E2E_RUN=1` or `NODE_ENV=test`), and the specs no longer self-skip on a
licence: connectors are a community feature. See
[TESTING.md](TESTING.md) for the suite profile rules.

---

## See also

- [MCP_MARKETPLACE.md](MCP_MARKETPLACE.md) — the marketplace workflow for
  external MCP servers and per-chat pinning
- [CONFIGURATION.md](CONFIGURATION.md) — the full environment variable
  reference
- [DEPLOYMENT.md](DEPLOYMENT.md) — `SERVER_URL` conventions and air-gap notes

Return to the [documentation index](INDEX.md).