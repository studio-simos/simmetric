<!-- generated-by: gsd-doc-writer -->
# MCP Marketplace User Guide

This guide covers the MCP Marketplace workflow, from discovering servers in the catalog to managing installed connections and controlling which tools are available in your chats. Any authenticated user can browse the catalog; installing, uninstalling, creating, and deleting entries are **admin** actions (the `admin:settings` permission), and the page never offers management controls to other roles.

---

## Contents

1. [Catalog Browsing](#catalog-browsing)
2. [Server Detail Inspection](#server-detail-inspection)
3. [One-Click Installation](#one-click-installation)
4. [Provider Availability](#provider-availability)
5. [Per-Connection OAuth Client Credentials](#per-connection-oauth-client-credentials)
6. [Adding a Provider](#adding-a-provider)
7. [Enable/Disable Management](#enabledisable-management)
8. [Per-Chat Pinning](#per-chat-pinning)
9. [Troubleshooting](#troubleshooting)

---

## Catalog Browsing

The catalog is your starting point for discovering MCP servers that extend your AI assistant's capabilities with external tools.

### Opening the Marketplace

Open **Tools → Platform → MCP Marketplace** (`/mcp-marketplace`). The menu item has no permission requirement, so every authenticated user can open it; the page displays a grid of available MCP server cards, and management actions appear only for administrators.

### Searching for Servers

Use the search bar at the top of the page to filter servers by name or description. Type any keyword and the results update in real-time as you type. Clear the search box to restore the full catalog.

### Filtering by Category

Below the search bar, category chips let you narrow results by domain. The chips and the catalog **sections** are derived from one canonical kebab-case vocabulary shared by the server seed and the frontend (`packages/shared/src/constants/mcpCategories.ts`), in a fixed canonical order: `productivity`, `communication`, `software-development`, `design`, `data-analytics`, `marketing`, `payments`, `project-management`, `storage-files`, `observability`, `database`, `search`, `documentation`, `security`, `ai-models`, and `other` last. The chips are single-select (one active category at a time) in a labelled group; the **All** chip resets the filter.

The catalog is grouped into **sections**, one per canonical category in that same order, each headed by its localized heading. A section with no matching entries is omitted, and the existing search box composes with the filter: typing filters the entries inside the selected category and hides any section left empty.

Legacy or free-form `category` values (rows created by an admin or by an older seed, for example `Productivity`) are **not rewritten** in the database. The UI normalizes any non-canonical value to `other`: the entry appears under the **Other** section and its card shows the localized **Other** badge with the raw value as a muted plain-text sub-label. The filter matches the normalized canonical id, so legacy values are reachable through the **Other** chip.

### Understanding Server Cards

Each server appears as a card showing:

| Element | Description |
|---------|-------------|
| **Server name** | The MCP server's display name |
| **Description** | A brief summary of what the server does |
| **Category badge** | The server's canonical category, localized. A legacy/non-canonical raw value is shown as the localized **Other** badge with the raw label as a muted plain-text sub-label. |
| **Availability badge** | Shown only when the entry is not `available`: a localized badge for `partner_gated` (**Partner-gated**), `self_hosted` (**Self-hosted**) or `unavailable` (**Unavailable**). The stored English `availabilityNote` (when present) is rendered as plain text beneath it. An `available` entry shows no availability badge and no note. |
| **Verification badge** | Always rendered, text only. `official` uses `variant="default"` (`bg-primary` with `text-primary-foreground`; `--primary` resolves to `var(--brand)`, whose default is `oklch(0.62 0.13 165)` green), `verified_community` uses `variant="secondary"`, and `unverified` uses `variant="outline"` (foreground text on a bordered badge). No icon is rendered. |
| **Health badge** | The status label only, with no dot. `healthy` uses `variant="secondary"` (light neutral `bg-secondary`), `down` uses `variant="destructive"` (`bg-destructive`), and `stale`/`unknown` use `variant="outline"`. `unknown` ("not verified") means no probe has measured the entry yet — it is not a failure and never implies the server is healthy. |
| **Footer metadata** | Version (`v{version}`) and author, joined by `·` when both exist. The card shows no Tools label and no tool count. |
| **Install button** | Shows **Install** if not installed (only for an administrator with a workspace selected). For a non-`available` entry the button is disabled and its `aria-describedby` points to the availability note, so the install dialog never opens. If already installed, shows a visible **Uninstall** button (it opens a confirmation dialog) plus an icon-only trash button whose `aria-label`/`title` is **Delete entry** — there is no dropdown menu. Deleting a catalog entry is rejected with a 409 while the server is still installed in any workspace. |

---

## Server Detail Inspection

Click any server card to open its detail page at `/mcp-marketplace/:entryId`. This page shows the server's full information before you decide to install it.

### What You See

- **Availability**: the first field of the detail list. An `available` entry simply reads **Available** (no badge, no note); a non-available entry shows the localized availability badge, the stored English `availabilityNote` as plain text, and a disabled **Install** button whose `aria-describedby` targets the note.
- **Full description**: A detailed explanation of the server's purpose and capabilities.
- **Author and version**: Who maintains the server and the current version number.
- **Category**: the localized canonical category; a legacy raw category is appended as a plain-text suffix next to the localized **Other** label.
- **Verification tier**: An `outline` badge with a text label indicating the trust level — no icon is rendered. `official` servers are published by recognized maintainers. `verified_community` servers have been reviewed. `unverified` servers are listed but not yet vetted.
- **Health status**: An `outline` badge showing only the translated health status (`unknown` = "not verified", `healthy`, `stale`, or, for the `down` status, "unreachable" in English); the `lastHealthCheck` timestamp is not displayed. `unknown` is the state of an entry that has never been probed — the scheduled health-check job measures installed connections only, so a catalog entry nobody installed is not automatically "healthy". When the last check produced an error, a separate **Last health error** block shows the message.
- **No maintenance badge**: the detail page does not read or display the server's `lastCommitDate`, and there is no maintained/stale indicator.

### Tool List

The detail page does not list a server's tools: catalog entries carry no tool list, and the page never renders discovered tools. Administrators can run the pre-install probe from the detail page with the **Test** button; a success toast reports the number of tools and a failure toast reports the server's error message, and it never renders the tool list. To see a connection's tool count, use the **MCP connections** page; the Test action there asks the server to discover its tools. No tool count is shown in the detail-page header.

### Testing an Entry Before Installing

Administrators can probe a catalog entry without installing it, directly from the detail page: click **Test** (the button shows a progress label while the probe runs) and read the result in the toast — the tool count on success, the server's error message on failure. The page then re-reads the entry, so the health badge reflects the measurement.

The same probe is available over the API:

```bash
curl -X POST https://<your-instance>/api/mcp-marketplace/<entryId>/test \
  -H "Authorization: Bearer <admin-jwt>"
```

The endpoint reuses the same probe as the MCP Connections **Test** action (URL + stored headers + `transportType`, 10-second timeout) and creates no connection record. A success returns `{ "success": true, "toolCount": …, "tools": […] }`; a failure returns `{ "success": false, "error": "…" }`. The result is recorded on the catalog entry (a success resets it to `healthy`; repeated failures move it through `stale` to `down` at the same three-strike threshold the scheduled job uses), so the badge reflects the last real measurement. Entries whose `authType` is `oauth` are refused: their health signal is the OAuth token refresh, not an anonymous transport ping — install and authorize them first.

#### Probing Private or Loopback Servers

By default the probe rejects loopback (`127.0.0.0/8`, `::1`) and RFC1918 private targets (`10/8`, `172.16/12`, `192.168/16`), so a self-hosted MCP server reachable only on `localhost` or the LAN cannot be tested before install. An operator running a trusted network can set `MCP_PROBE_ALLOW_PRIVATE=true` in the repo-root `.env` (the single runtime config file) and restart. The flag affects **only** the two MCP probe routes — `POST /api/mcp-connections/:connectionId/test` and `POST /api/mcp-marketplace/:entryId/test` — and never widens install or live connections. Link-local (`169.254/16`, `fe80::/10`), IPv6 unique-local (`fc00::/7`) and cloud-metadata targets (`169.254.169.254`, `100.100.100.200`, `fd00:ec2::254`) stay blocked in every configuration. Leaving it unset or `false` keeps the default posture.

### Install Button

A prominent action button appears on the detail page. Proceed to the next section for the full installation workflow.

---

## One-Click Installation

Installing a server creates a workspace-scoped MCP connection so your AI assistant can use its tools.

### Prerequisites

You must have a workspace selected before installing. Use the workspace switcher in the sidebar to pick an active workspace. With no workspace selected, the detail page's Install button is disabled and the text "No workspace selected: installs are unavailable until you pick one." appears beside it; on catalog cards no Install or Uninstall button is rendered at all.

### Installation Steps

1. **Select a workspace** from the sidebar workspace switcher.
2. **Navigate to a server's detail page** by clicking its card in the catalog, or use the Install button directly on a catalog card.
3. **Click the Install button**. A static-auth entry (`authType: "static"`) opens an install dialog that asks for its API key/token: the value is required in that dialog and stored encrypted, and the entry's header name and value prefix are copied onto the connection. Entries without static auth install immediately with the server's default name; the request body carries only the workspace id (plus an optional name). Custom non-auth headers cannot be set from the marketplace and must be edited later from MCP Connections, where the connection form also exposes the authentication selector (none / static API key). The button is disabled while the request is in flight, and the system attempts to connect immediately; OAuth entries skip that automatic connect until authorization is completed.
4. **Wait for confirmation**: Once installed, an `installed` badge (`variant="secondary"`) appears above the title and the detail page replaces the Install button with a single **Uninstall** button (`variant="outline"`); there is no checkmark or extra menu. A success toast confirms the install, and the connection's tools are registered for the workspace once the server connects.

The detail page resolves the installed state for the active workspace, so after an install the same page offers **Uninstall**.

### What Happens Behind the Scenes

A new MCP connection record is created for your workspace with `source` set to `marketplace`. The system attempts to connect to the server's URL. On success, the server's tools are registered in the agent's skill registry.

### If the Connection Fails

If the server cannot be reached, the connection record is still created but marked as `disconnected`. No warning indicator is shown on the button. You can troubleshoot the connection from the MCP Connections page -- see the [Enable/Disable Management](#enabledisable-management) section for details on testing and editing connections.

### If the Provider Is Not Available

A catalog entry whose `availabilityStatus` is not `available` cannot be installed, even by an administrator: `POST /api/mcp-marketplace/:entryId/install` refuses it with `409 { "error": "<availabilityNote or fallback>", "code": "provider_unavailable" }`. The check runs **before** the static-credential and duplicate-install checks, so a non-available entry always returns the honest refusal regardless of other input. In the UI, a `provider_unavailable` conflict maps to the localized "This server is not available for installation yet." toast (`marketplace.toast.install.unavailable`) rather than the generic conflict message.

### Provider Availability

Every catalog entry carries an `availabilityStatus` from a closed four-value enum and an optional English `availabilityNote`:

| Status | Localized badge | Meaning |
|--------|-----------------|---------|
| `available` | **Available** | Installable today (no badge is rendered for this state). |
| `partner_gated` | **Partner-gated** | The vendor restricts its MCP server to approved partners/clients; the note explains what access is required. |
| `self_hosted` | **Self-hosted** | No hosted MCP server exists; you must run a reference or community server yourself (the note says which). |
| `unavailable` | **Unavailable** | No usable MCP endpoint exists today. |

For non-`available` entries the catalog `url` points to the vendor's official documentation page (not an installable MCP endpoint), and the note explains why the entry is not ready.

**Wave 1 usable providers** (seeded as `available`, OAuth): the Google Workspace family — Gmail, Google Drive, Google Docs, Google Sheets, Google Slides and Google Calendar (all riding the `google` provider); Dropbox; Canva; Slack MCP (`slack_mcp`); Zoom; Higgsfield; Lovable. Trip.com is **not** part of Wave 1: its endpoint returned anonymous responses with no OAuth discovery, so it is seeded `unavailable`.

**Wave 2 non-ready providers** (seeded with an honest status, note and docs URL):

| Entry | Status |
|-------|--------|
| Booking.com | `partner_gated` |
| Figma | `partner_gated` |
| Skyscanner | `partner_gated` |
| LinkedIn | `partner_gated` |
| Spotify | `partner_gated` (limited pilot) |
| Google Analytics | `self_hosted` |
| iCloud Calendar | `self_hosted` |
| iCloud Mail | `self_hosted` |
| Etsy | `unavailable` |
| Trip.com | `unavailable` |

The server enforces the status on install with the `409 provider_unavailable` gate described above; the UI shows the localized badge and note and disables the Install action. For OAuth provider setup (redirect URI, scopes, env keys) see [CONNECTORS.md](CONNECTORS.md).

### Per-Connection OAuth Client Credentials

Each MCP connection can carry its own OAuth client credentials instead of relying on the server-wide provider env. This lets one workspace or connection use a different OAuth app for the same provider, and lets a provider be connected without any `*_CLIENT_ID`/`*_CLIENT_SECRET` env at all.

- **Storage.** The connection reuses the non-secret `oauthClientId` column and an additive write-only `oauthClientSecret` stored as an AES-256-GCM encrypted blob (`oauthClientSecretEncrypted`, registered in the encryption-key rotation registry). The secret is **never returned** by any API: responses expose only `oauthClientId`, the boolean `clientConfigured`, and the boolean `hasOAuthClientSecret` — never the secret or its ciphertext.
- **Row override beats env, with no mixing.** A single resolver (`resolveMcpClientCredentials`) feeds every OAuth path — start, callback, refresh job, reactive refresh, `mcpClient` and uninstall. When both `oauthClientId` and the encrypted secret are set on the row, the row pair wins over the provider env. When neither is set, the provider env pair is used. When only one of the two is set on the row, the connection is treated as **not configured**: the resolver returns no source and never mixes a row client id with an env secret (or vice versa).
- **Public-client carve-out.** A provider whose `tokenAuthMethod` is `"none"` (`requiresSecret: false`, currently Higgsfield and Lovable) uses PKCE with no secret; a lone `oauthClientId` from the row or the env is a complete, valid override.
- **Write-time pair rules (`400`).** Creating or setting a new row override for a secret-requiring provider requires both the client id and the client secret (a partial pair is rejected). On a row that already has a saved secret, editing only the client id is allowed (leave the secret empty to keep it); on a row that already has a saved id, rotating only the secret is allowed. `clearOAuthClientCredentials: true` removes both values and cannot be combined with a new id or secret in the same request. Sending a secret to a public-client provider is rejected, and the OAuth fields are accepted only when the effective `authType` is `oauth`.
- **Grant invalidation.** Changing or removing the row credentials — or changing `oauthProvider`, `authType` or the connection URL on an OAuth row — invalidates the stored grant in the same update: `credentialsEncrypted` is cleared, `oauthStatus` returns to `none`, `oauthError` and `tokenExpiresAt` are nulled. Where the **old** provider exposes a compatible `?token=` revoke endpoint (Google and Zoom), the server best-effort revokes the old token first; a revoke failure never blocks the update, and providers without such an endpoint rely on the local wipe. Each change writes one metadata-only audit event (`mcp.oauth_client_credentials_changed`) carrying the provider id and `hasClientId`/`hasClientSecret` booleans — never the credentials themselves.
- **UI.** The connection form shows a write-only OAuth client credentials block (seeded client id, always-empty password secret with an "unchanged" placeholder when a secret is saved, a status line, a change warning, a **Remove credentials** confirmation dialog and pair validation). The connection list enables OAuth Connect/Reauthorize/Retry when `clientConfigured` is true even with no provider env.
- **Env fallback keys.** The server-wide `<PROVIDER>_CLIENT_ID` / `<PROVIDER>_CLIENT_SECRET` keys are documented in [CONNECTORS.md](CONNECTORS.md) and the root `.env.example`.

### Adding a Provider

Adding an OAuth/MCP provider is a data change plus a catalog seed entry, not a flow-code branch:

1. **Registry definition** in `packages/server/src/services/oauthProviderRegistry.ts` (`PROVIDER_DEFAULTS`): `id`, `authUrl`, `tokenUrl`, optional `revokeUrl`, `defaultScopes` (the maximum grantable set — `resolveScopes` stays reduce-only), `usesPkce`, `extraAuthParams`, `tokenAuthMethod` (`client_secret_post` | `client_secret_basic` | `none`), `requiresSecret` (`false` exactly when `tokenAuthMethod` is `none`), and optional `sendScopeOnToken` (Microsoft), `scopeSeparator` (Slack comma), `refreshable`, `tokensExpire`, `scopesAreRestricted`.
2. **Env keys**: add optional `<PROVIDER>_CLIENT_ID` / `<PROVIDER>_CLIENT_SECRET` to `packages/server/src/config/env.ts`, the root `.env.example`, `packages/shared/src/schemas/envEditor.schema.ts` and `docs/CONFIGURATION.md`; the env parity tests pin the key counts and sorted lists.
3. **Label**: add the provider label to all eight frontend locales (under the `settings.mcp.oauth.provider.*` keys); the connection list falls back to the raw id only if a label is missing.
4. **Catalog seed entry** in `packages/server/prisma/seed.ts` (`MCP_CATALOG_ENTRIES`): real endpoint `url`, `authType: "oauth"`, the `oauthProvider` id, a canonical `category` id, and an explicit `availabilityStatus` (plus an English `availabilityNote` and a documentation URL when it is not `available`).
5. **Offline tests**: resolver/registry unit tests and seed contract tests run without a live IdP; the CI test-count guard still applies.

`GET /api/mcp-connections/oauth/providers` derives its roster from the registry, so a new provider appears there without editing a route array.

### Uninstalling

To remove a marketplace-installed server, use the visible **Uninstall** button. On a catalog card it opens a confirmation dialog, and the removal runs only after you confirm. On the detail page it has no confirmation step: clicking **Uninstall** sends the uninstall request immediately. Either path deletes the connection record, closes the runtime connection, and unregisters all its tools. This action is **destructive** -- the configuration is permanently removed, not soft-deleted.

---

## Enable/Disable Management

Manage all your installed MCP connections from the MCP connections page.

### Finding Your Connections

Navigate to **Tools → Platform → MCP connections** — the standalone route `/mcp-connections`. It is not a Settings sub-section in this build: the legacy `/settings/connessioni-mcp` path redirects to `/mcp-connections`, and the Settings rail has no MCP entry. The `GET /api/mcp-connections/statuses` endpoint applies no workspace filter, but the page shows only the connections of the active workspace (plus those carrying that workspace's project id) by default; the **Show all workspaces** switch reveals every connection in the system, and all are listed when no workspace is active. This covers both marketplace-installed and manually created ones.

### Connection Table

| Column | Description |
|--------|-------------|
| **Name** | The connection's display name |
| **URL** | The server URL |
| **Transport** | Transport type: SSE (`sse`) or streamable HTTP (`streamable-http`) — these are the only two transport types offered in the UI (stdio is excluded from the UI) |
| **Status** | A text badge showing the translated live status (`Connected`, `Connecting…`, `Disconnected`, `Error`), using `variant="default"` when connected and `variant="outline"` otherwise. When the connection reports one, a diagnostics block appears beneath the row: a localized hint derived from the classified `lastErrorCode`, the sanitized `lastError` technical line and a timestamp (`lastErrorAt`). |
| **Enabled** | Toggle switch to enable or disable the connection |
| **Actions** | Test, Reconnect (shown only for enabled, authorized/expiring OAuth rows), Edit, Delete buttons |

### Enabling and Disabling

Toggle the switch next to a connection to enable or disable it:
- **Enabled**: The runtime connection activates and tools become available to the AI assistant.
- **Disabled**: The runtime connection closes and tools are unregistered, but the configuration stays in the database. You can re-enable it at any time.

### Live Status

Connection status is not polled on a timer: the shared query has a 15-second `staleTime` and re-reads when the page mounts. Status meanings:
- **Connected**: Connection is active and tools are available.
- **Disconnected**: Connection is disabled or never successfully connected.
- **Error**: Connection attempt failed; the badge reads "Error" like any other status (there is no red dot and no tooltip). When the API reports one, the row's diagnostics block shows a localized hint by classified error code, the sanitized last error and its timestamp; otherwise run the Test action.

The last error is **sanitized** and **persisted across restarts**: connect, test and reconnect failures write the additive `lastError`, `lastErrorCode` and `lastErrorAt` fields, and a successful connect clears them. `GET /api/mcp-connections/statuses` returns them sanitized together with a derived `hintKey`; raw exception text, upstream response bodies, tokens and headers are never stored or displayed.

### Testing a Connection

Click the **Test** text link button next to a connection. The system disconnects, reconnects, and reports the result:
- **Success**: A toast reports "{{count}} tools available" (or "Connection succeeded" when the server does not report a count). A connection that exposes **zero tools** is a success with an `empty_tools` warning, so an empty tool list is not mistaken for a healthy integration.
- **Failure**: A toast shows a localized classified hint for the error code (with a generic "Connection failed" fallback), never the raw server `result.error`; the sanitized error is also persisted to the row diagnostics. The test has a 10-second timeout.

### Reconnecting a Connection

The **Reconnect** action calls `POST /api/mcp-connections/:connectionId/reconnect`. It is offered only for enabled connections and for authorized or expiring OAuth rows (a disabled row or a non-authorized OAuth row is rejected with `409`). The server reconnects through the stored connection configuration, returns the same classified result as Test and invalidates the connection queries so the row reflects the fresh status and last error.

Automatic reconnects run on the existing pg-boss `reaper_mcp` five-minute cron — there is no separate timer. The reconnect sweep considers only **enabled** connections that are **authorized** and, for OAuth, refreshable (a provider with `refreshable: false` is skipped); it never retries disabled, pending or revoked rows, and reuses the existing per-connection coordination lock so it does not race an explicit refresh or connect.

### Understanding "Error POSTing to endpoint (HTTP ...)"

The MCP SDK's Streamable HTTP transport can surface a message such as `Error POSTing to endpoint (HTTP 401)`. This is a generic transport failure, not a diagnosis: it can mean a missing or wrong authentication header, a wrong path or transport type (for example `/sse` vs Streamable HTTP), or a server/network refusal. The raw upstream response body is never displayed or stored — the connection diagnostics show only the classified sanitized error (`http_401`, `http_404`, `http_5xx`, `tls`, `timeout`, …) and its localized hint, which points to the likely cause.

Testing is useful for verifying that a server is reachable and has the expected tools.

### Editing a Connection

Click the **Edit** text link button to open a form pre-populated with the current values. You can change the URL, name, or transport type. If the connection is currently enabled, editing it triggers an automatic disconnect and reconnect with the new configuration. On an OAuth connection the form also carries the write-only **OAuth client credentials** block described in [Per-Connection OAuth Client Credentials](#per-connection-oauth-client-credentials); changing the credentials, provider or URL invalidates the stored grant.

### Deleting a Connection

Click the **Delete** text link button and confirm in the dialog. This deletes the database record, closes the runtime connection, and unregisters all its skills. This action cannot be undone.

---

## Per-Chat Pinning

Pinning records which MCP connections a specific chat is meant to rely on. It is a per-chat preference marker, not a restrictive filter — pins never remove another connection's tools from the chat.

### Why Use Pinning

By default, all enabled MCP connections in your workspace make their tools available to every chat. When at least one connection is pinned, the chat's tool set is assembled as a strict union: the pinned (and enabled) connections' tools are included, and every other active, connected, in-scope workspace MCP tool is unioned in as well. Pins are useful for:
- Marking which connections a chat is meant to rely on.
- Keeping that per-chat preference across reloads, restarts, and browser sessions.
- Making the intended tool focus explicit for the people using the chat.

### Managing Pins

This build ships no pinning control in the web interface. Pins are stored per chat in the database and are managed through the server API: `GET /api/chats/:chatId/pins` lists them, `POST /api/chats/:chatId/pins` adds one, and `DELETE /api/chats/:chatId/pins/:pinId` removes one. Any member with access to the chat's workspace can manage pins.

### Chat-Side MCP List

The closest chat-side view is the Console panel's **Skills & MCP** tab, opened with the panel icon in the chat header. Its **MCP connections** section is visible only to administrators with `admin:settings`; it lists the connections of the current workspace and the current project, each with a status dot and its tool count. Global connections — those with neither a workspace nor a project — are not listed there. The section has no pin toggle.

The status dot uses literal Tailwind utilities rather than Badge variants: green for `connected` (`bg-brand` — the brand token, a green in both themes), a pulsing translucent green for `connecting` (`bg-brand/50`), gray for `disconnected` (`bg-muted-foreground/50`), and red for `error` (`bg-destructive`).

### Persistence

Pins survive page reloads, server restarts, and browser sessions. They are stored per-chat in the database and persist indefinitely until you change them. Pins are removed explicitly by `DELETE /api/chats/:chatId/pins/:pinId` (a single pin), by deleting the connection from the MCP connections page (`DELETE /api/mcp-connections/:connectionId`, which removes the pins before the hard delete), by the shared uninstall service (`services/mcpUninstallService.ts`, `uninstallMcpServer`), and by the tenant data purger when an organization is purged (`services/tenantDataPurger.ts`, the `chat_mcp_pins` step). Uninstalling the same server from the marketplace does not delete its pins. <!-- VERIFY: the marketplace uninstall route (POST /api/mcp-marketplace/:entryId/uninstall) inlines its own flow instead of calling uninstallMcpServer, hard-deletes the MCPConnection without deleting chat_mcp_pins, and chat_mcp_pins_connectionId_fkey is ON DELETE NO ACTION, so uninstalling a pinned connection can fail with P2003 instead of deleting its pins (suspect code defect, docs fact-check 2026-11-25) -->

### Empty State

When the workspace has no connection in scope, the Console section shows "No connections in scope"; the MCP connections page shows "No MCP connections yet."

---

## Troubleshooting

Below are common problems you may encounter and how to resolve them. Each entry follows a symptom, probable cause, and fix format.

| Symptom | Probable Cause | Fix |
|---------|---------------|-----|
| **"Connection failed" toast** -- The Test button shows a red toast with the server's error message, or "Connection failed" (toast copy `settings.mcp.testFailed`) when no message is returned. | The MCP server URL is incorrect, the server is not running, a network or firewall blocks the connection, or the server requires authentication headers that are not provided. | Verify the URL is correct (check for typos, missing `/sse` path). Ensure the MCP server is running and reachable from your Simmetric Chat server. If the server requires authentication headers, add them via the Edit form. Use the Test button to get the specific error message — the server test route returns error strings such as "Connection test timed out after 10 seconds". |
| **Server marked as "unknown", "stale" or "down"** -- A catalog entry shows an "unknown"/"not verified" badge (`variant="outline"`), a "stale" badge (`variant="outline"`), or a red-tinted "down" badge (`variant="destructive"`, light theme `bg-destructive` `oklch(0.577 0.245 27.325)`). | `unknown` is not a failure: nothing has probed the entry yet. `stale`/`down` mean the MCP server's public endpoint is temporarily unreachable, the server has been decommissioned, or there are network connectivity issues. | Run the catalog test endpoint (see [Testing an Entry Before Installing](#testing-an-entry-before-installing)); its result updates the badge. The **Test** button on the marketplace detail page also updates the catalog badge, while the Test button in MCP Connections verifies connection reachability but does NOT update the catalog health badge. Otherwise wait for the next health-check cycle (every 30 minutes) once the entry is installed. If the server stays "down" through multiple cycles, its URL may have changed or it may have been shut down. |
| **Install button is disabled** -- On the server detail page the Install button is grayed out and the text "No workspace selected: installs are unavailable until you pick one." appears beside it; on catalog cards no Install button is rendered. | No workspace is currently selected in the workspace switcher. | Use the workspace switcher in the sidebar to select an active workspace. If you do not have a workspace, create one from the **Workspaces** page (`/workspaces`) using the **New workspace** button. The marketplace requires a workspace context to install connections. |
| **Tools not appearing in chat** -- You installed an MCP connection and it shows as connected, but the AI does not use or suggest its tools when you send a message. | The connection's tools may be disabled in settings, the connection may be connected but discovered zero tools, the AI model may not need tools for your specific query, or the connection may be installed in a different workspace. | Check the MCP connections page: verify the connection is enabled and has a tool count greater than zero. Per-chat pins do not filter tools — a pinned or unpinned state never excludes an active, connected connection's tools, so pins are not the cause. Use the Test button to confirm tool discovery. Ensure you are in the correct workspace. Try asking a question that would explicitly require those tools. |

---

## Further Help

For technical documentation, see [DEVELOPMENT.md](DEVELOPMENT.md) and [ARCHITECTURE.md](ARCHITECTURE.md). For API-level details, visit the interactive Swagger documentation at `/api-docs` when the server is running or browse [API.md](API.md). The first-party Google Drive / M365 Graph connector tools are builtin skills, not marketplace entries: they become available to a chat only when the workspace has an authorized OAuth connection for the `google` or `microsoft` provider (install an OAuth catalog entry, then start authorization with `POST /api/mcp-connections/:connectionId/oauth/start`, which requires the `mcp:oauth:manage` permission). The **Connectors** sub-section of **Settings > Advanced** has no enable control — in this build it only shows the notice that connectors are configured through the admin API. Their endpoint overrides are documented in [CONFIGURATION.md](CONFIGURATION.md).

Return to the [documentation index](INDEX.md) or the [main README](../README.md) for an overview of all Simmetric Chat features.
