<!-- GSD-DOC: type=custom mode=update generated=2026-04-21 -->
# Embeddable Chat Widget

Integration guide for the Simmetric Chat embeddable widget system. External websites can embed a chat widget powered by the platform's RAG pipeline and agent infrastructure.

---

## Overview

The widget system enables website visitors to chat with an AI assistant without accessing the main Simmetric Chat application. Widgets are workspace-scoped — each widget connects to one or more workspaces' knowledge bases.

**Architecture:** Two-step embedding pattern (loader JS + iframe HTML) eliminates XSS risks from string interpolation. The previous `embed.ts` route was removed entirely (commit 314bbe0b) — all four `/api/embed` endpoints previously returned `410 Gone`. Widget administration (CRUD, branding, CORS origins) lives in the main server at `/api/widgets`. Widget runtime (session management, config delivery) lives in the main server at `/api/internal/widget`; the chat proxy lives in the widget service (`packages/widget/src/routes/chat.ts`, `POST /:widgetId/stream`, proxying to `${SERVER_URL}/api/internal/widget/chat/stream`).

---

## Package Structure

The widget lives in `packages/widget/`:

```text
packages/widget/
├── src/
│ ├── routes/ # Express backend
│ │ ├── session.ts # Widget session creation
│ │ ├── config.ts # Widget configuration endpoint (cached)
│ │ ├── chat.ts # SSE chat proxy to main server
│ │ ├── lead.ts # Lead capture endpoint (mounted at /api/lead)
│ │ └── loader.ts # Two-step embedding: loader JS + iframe HTML
│ ├── middleware/
│ │ ├── session.ts # Session authentication for widget
│ │ └── rateLimit.ts # Rate limiting for widget endpoints
│ ├── services/
│ │ └── widgetApi.ts # Widget API service
│ ├── widget/ # Preact frontend (runs in iframe)
│ │ ├── components/
│ │ │ ├── ChatFab.tsx # Floating action button
│ │ │ ├── ChatPanel.tsx # Main chat panel container
│ │ │ ├── ChatHeader.tsx # Header with ARIA heading role
│ │ │ ├── MessageArea.tsx # Message list with streaming cursor
│ │ │ ├── MessageBubble.tsx # Individual message rendering
│ │ │ ├── InputBar.tsx # Text input with send button
│ │ │ ├── WelcomeScreen.tsx # Initial view with suggested questions
│ │ │ ├── ErrorBar.tsx # Auto-dismissing error display
│ │ │ ├── RateLimitNotice.tsx # Rate limit warning
│ │ │ ├── FallbackMessage.tsx # Fallback for non-chat views
│ │ │ ├── PIIWarningPrompt.tsx # PII consent gate
│ │ │ └── LeadCaptureCard.tsx # Lead capture form
│ │ └── hooks/
│ │ ├── useWidgetConfig.ts # Reads config from JSON script block
│ │ ├── useWidgetChat.ts # Full SSE chat lifecycle
│ │ └── useTriggers.ts # Trigger logic for widget events
│ ├── config/
│ │ └── env.ts # Zod-validated env vars
│ └── __tests__/ # 35 test files
├── vite.widget.config.mts # Vite config for IIFE bundle (CSS inlined)
└── postcss.config.js # PostCSS config
```

---

## Embedding a Widget

### Script tag embedding

Add the container element and the loader script to your website HTML:

```html
<div id="sc-widget" data-widget-id="WIDGET_ID" style="position: fixed; bottom: 0; right: 0; width: min(400px, calc(100% - 40px)); height: min(600px, calc(100% - 96px)); z-index: 9999; border: none; pointer-events: none;"></div>
<script src="https://your-simmetric-chat.com/widget/WIDGET_ID.js" data-target="sc-widget"></script>
```

The loader reads the id from the container's `data-widget-id` and mounts the iframe into the element named by the script's `data-target` attribute — both are required; a `?widgetId=` query string on `/widget/loader.js` is not a supported form and will not boot the widget. `data-widget-id` must be the widget's own ID (the value generated in the widget's Embed settings): the legacy workspace-keyed fallback was removed, so a snippet that still carries a workspace ID answers `404` and must be replaced with the widget's current snippet re-copied from Settings → Embed. The same snippet is produced by the in-app embed settings panel. The loader also applies the same desktop fixed-overlay rule (clamped 400×600 box, `z-index: 9999`) to `.simmetric-widget-embed` for bare containers such as the WordPress plugin's markup, keeps the mobile full-bleed rule below 480px, and places the container corner (left or right) according to the widget's configured position. The script is first-party (same deployment as the API), so the generated snippet carries no `integrity` hash — SRI is only meaningful if you re-host `WIDGET_ID.js` behind a CDN or proxy, in which case pin your own hash and keep `crossorigin="anonymous"`. For WordPress sites, the standalone plugin repository `../simmetric-wordpress` (GPL-2.0-or-later) packages the same embed as a Gutenberg block and a `[simmetric_chat]` shortcode.

### Two-step embedding flow

1. **Loader JS** (`/widget/{widgetId}.js`): Returns a JavaScript file that creates an iframe on the host page
2. **Iframe HTML** (`/widget/{widgetId}?primaryColor=...&position=...&locale=...`): Loads the Preact application inside the iframe

This pattern ensures the widget runs in an isolated iframe context, preventing XSS from string interpolation.

---

### Theme & branding contract (v0.30 Phase 229)

- The widget's THEME DEFAULTS are derived from the marketing site's design tokens (Pearl light, `65314746519c`) — the indigo legacy palette is gone. Client branding (`primaryColor`, logo, avatar, bot name) is applied INLINE by the runtime via `--widget-*` CSS custom properties (`useWidgetConfig`) and **ALWAYS WINS** over the site-derived defaults.
- `ProductMark` (attribution) is **not** favicon-matched: the shipped favicons (`packages/widget/public/favicon.svg`, `packages/frontend/public/favicon.svg`) are base64 PNGs of an orange sparkle mark, while `ProductMark` renders its own `#FDFAF4` card. The "S" glyph is `#973C00` only on the welcome screen, while `ChatHeader` follows the client primary via `color="var(--widget-primary)"`.
- Motion is pure CSS inside the sandboxed IIFE iframe (tw-animate entrances, `scFabIn` FAB fade-up, staggered Welcome chips via `--sc-i`), with `prefers-reduced-motion` honoring the site's `0.01ms` block. Font = vendored Inter (OFL) inlined in the bundle — nothing is fetched cross-origin.

## Widget API Routes

### Widget CRUD (`/api/widgets`) — JWT + per-widget access, not blanket admin

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/widgets` | List all widgets (excludes soft-deleted; stays open on Community — the read-only list) |
| POST | `/api/widgets` | Create widget (license-gated: `widget_enabled` + `max_widgets`) |
| GET | `/api/widgets/:id` | Get single widget |
| PUT | `/api/widgets/:id` | Update widget (name, messages, position, branding, CORS origins, active status; license-gated: `widget_enabled`) |
| DELETE | `/api/widgets/:id` | Soft-delete widget (license-gated: `widget_enabled`) |
| GET | `/api/widgets/:id/workspaces` | List linked workspaces |
| PUT | `/api/widgets/:id/workspaces` | Set workspace whitelist (replaces all links; license-gated: `widget_enabled`) |
| PUT | `/api/widgets/:id/users` | Set per-user grants, replace set (license-gated: `widget_enabled`) |
| PUT | `/api/widgets/quotas` | Set/clear one user's per-owner widget ceiling, admin (license-gated: `widget_enabled`) |

On Community tier (or after an Enterprise license expiry — the tier degrades
at request time) every non-GET route above returns `402 { error, feature:
"widget_enabled", tier }` while every GET stays open: the widgets survive as
a read-only list and are not served to websites (the whole
`/api/internal/widget` router is gated the same way).

### Internal API (`/api/internal/widget`) — API key auth, dynamic CORS

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/:id/config` | Get widget config (branding, workspace, messages) |
| POST | `/session` | Create anonymous session (256-bit hex token, 24h expiry) |
| GET | `/session/:token` | Validate session, return rate limit status |
| PATCH | `/session/:token/increment` | Increment message/conversation counter, enforce rate limits |

### Widget Client Routes (in `packages/widget/`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/widget/:widgetId.js` | Returns loader JavaScript |
| GET | `/widget/:widgetId` | Returns iframe HTML with Preact app |
| POST | `/api/sessions` | Create widget session |
| GET | `/api/config/:widgetId` | Get widget configuration (in-memory cached) |
| POST | `/api/chat/:widgetId/stream` | SSE chat proxy to main server agent endpoint |
| POST | `/api/lead/:widgetId` | Submit lead from widget visitor |

The widget client sends `X-Widget-Origin` (server-derived at the iframe document
GET, then client-echoed) on the session, chat and lead calls; the widget service
forwards it to `/api/internal/widget`.

---

## Preact UI Components

### ChatFab
Floating action button (FAB) positioned at bottom-right. Accessible with ARIA labels. Click toggles chat panel visibility.

### ChatPanel
Main chat container. Features:
- PII consent gate — user must accept before chatting
- Conditional views: welcome screen or message history
- Error auto-dismiss after timeout
- Rate limit notice display

### WelcomeScreen
Initial view shown before first message. Displays:
- Welcome message
- Suggested questions (clickable)
- AI disclosure subtitle
- PII notice text

### MessageArea
Message list with streaming cursor animation during response generation.

### InputBar
Text input with send button. Submits messages via `useWidgetChat` hook.

---

## Preact Hooks

### `useWidgetConfig`
Reads widget configuration from the `textContent` of the `<script type="application/json" id="widget-config">` JSON block inside the iframe's own document (injected by `loader.ts`; see `useWidgetConfig.ts:313` and `loader.ts:981`). Provides:
- Widget ID
- Primary color
- Position
- Welcome message
- Suggested questions

### `useWidgetChat`
Manages the full SSE chat lifecycle:
1. Creates session via `/api/sessions`
2. Sends messages via `/api/chat/:widgetId/stream` (SSE)
3. Streams token-by-token responses
4. Handles citations, status messages, and errors
5. Supports abort via AbortController

---

## Build Configuration

The widget Preact app is built as an IIFE bundle via `vite.widget.config.mts`:

- **Output format:** IIFE (immediately-invoked function expression)
- **Target:** Runs inside an iframe, no module system needed
- **CSS:** Tailwind CSS v4 with `@theme` in `index.css` (no separate config file)
- **Bundle:** Single JS file with CSS inlined for iframe consumption

Build command:
```bash
pnpm --filter @simmetric-chat/widget build:widget
```

---

## Security

- **Session auth:** Widget sessions are created server-side and validated on every request
- **Rate limiting:** Per-session message cap defaults to 20 for the lifetime of the session (the session row's 24h TTL is the window — counters have no hourly reset) and is replaced by the widget's configured `sessionLimitPerDay` when set; `0` disables the cap. The widget service also enforces a 24h daily message limit (5 per visitor per widget in production by default, 50 in dev) and a 30 requests/minute burst cap (200 in dev). Returns 429 with `retryAfter` when exceeded
- **Origin allowlist (`allowedOrigins`) — enforced end to end:** a widget's `allowedOrigins` is a JSON-encoded string array. `null`, a blank value or a well-formed empty array (`[]`) means "embeddable anywhere"; a non-empty array is an exact match after normalization (scheme and host lowercased, default port and trailing slash dropped, path/query ignored, non-http(s) entries skipped). The path: the browser sets `Referer` on the loader/iframe document GET → the widget service normalizes it and injects `embedOrigin` into the widget block → the app echoes `X-Widget-Origin` on session creation, the chat stream and the lead POST → the widget service forwards it → the server checks the widget row in `widgetTenantContext` and answers 403 before a session exists. The policy is deliberately asymmetric. On every session-creating and tenant-data route a restricted widget **denies** a request whose visitor origin cannot be determined — a suppressed referrer, the sandboxed iframe's opaque `Origin: null`, or a direct server-to-server call — because it must not mint a session from an unattributable request; a malformed allowlist blob (unparseable, not an array, or no usable entry) also denies there until an admin fixes it, instead of silently widening access. The iframe document still renders in those cases, so a suppressed referrer costs the conversation, not the page, and both the legitimate embedder with no referrer and the admin preview keep working. A denied iframe load answers 403 with an empty body. This is **not** an authentication boundary against a script that talks to the widget service directly: such a script can forge the `Referer` it sends to the loader, which is why the control is scoped to embeds that use the shipped loader and re-evaluated at every session creation (an HMAC-signed origin proof would add nothing — the ticket would be minted by the same unauthenticated loader GET). `widgetCors` remains defence-in-depth for direct browser calls to `/api/internal/widget`; the widget service's own `cors()` is not the enforcement layer because the sandboxed iframe has no usable origin
- **XSS prevention:** Two-step iframe embedding eliminates string interpolation risks
- **Removed routes:** The old `/api/embed` endpoints were removed (commit 314bbe0b); no `/api/embed` route exists in the codebase
- **PII consent:** Users must acknowledge PII handling before chatting
- **License gating:** all widget management writes (create, update, delete,
  workspace whitelist, user grants, per-user ceilings) require the
  `widget_enabled` feature flag — Community keeps a read-only list of
  existing widgets (402 on writes, serving surface fully gated); creation
  additionally respects the `max_widgets` numeric limit

### Deploy prerequisite — no edge-injected scripts on the widget document (Phase 260 / WIDGET-02)

The widget loader document served at `/widget/:widgetId` carries a strict `Content-Security-Policy` whose `script-src` is exactly the widget's own request origin plus `'unsafe-inline'` — the contact form renders in an `srcdoc` frame that inherits this policy and needs inline scripts. An **external** third-party script that an edge or CDN injects into that HTML is blocked by the policy and the browser logs a CSP violation; the widget itself keeps working, so the symptom is a console error on the embed, not an outage. Note that `'unsafe-inline'` means an *inline* injected script is not covered by this directive — the policy constrains external script sources, not markup injected into the document body.

The concrete prerequisite: **Cloudflare Web Analytics must be off for the hostname/origin that serves `/widget/:widgetId`** — turn the zone's Web Analytics toggle off, or add a hostname exclusion for that origin. The beacon it injects, `static.cloudflareinsights.com`, is exactly the script that trips the policy. Two ways to satisfy it:

- **Dashboard** (owner gesture): turn Web Analytics off for the zone, or exclude the widget hostname.
- **API** (automatable): `pnpm cf-analytics:off --host <bare-hostname> [--zone <zone_tag>] [--dry-run]` resolves the account's Web Analytics site for that hostname and disables it (`PUT /accounts/{account_id}/rum/site_info/{site_id}` with `enabled: false`). `--host` is matched by exact string equality against the site's `host`: pass the bare hostname (`aura.example.com`), never a URL, a path or a port — the script names the mistake at the argument instead of failing later as "no site found". It is idempotent — an already-off site, or one with `auto_install: false` (nothing injected), is a no-op — and refuses an ambiguous match. Credentials come from the environment and are never committed or printed: `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` — a token scoped to that one account with the **Account Settings** permission group set to **Edit**. That is the permission the Web Analytics (`rum/site_info`) API itself accepts: reads need "Account Settings Read", the update needs "Account Settings Write", so Edit covers both. No zone permission is required, because the site is resolved by `host` from the account's site list. Because that permission group is broader than "Web Analytics", the least-privilege alternative remains the dashboard toggle. The script is not read by the application; only by this command.

**Two token kinds, two verify endpoints.** Cloudflare issues *user-owned* tokens (My Profile → API Tokens), verified at `GET /user/tokens/verify`, and *account-owned* tokens (the account's API Tokens page), verified at `GET /accounts/{account_id}/tokens/verify`. Asking the wrong endpoint returns `1000: Invalid API Token` for a perfectly valid token, so a `1000` from `/user/tokens/verify` on an account-owned token is not evidence that the value is wrong. The script refuses shapes that can never work locally, by name, before any API call: an empty variable (it never reads `.env`), a `Bearer ` prefix left in the value, embedded whitespace or a line break, a 37-hex Global API Key (which authenticates with `X-Auth-Key`, not Bearer), and a Token **ID** pasted instead of the Token **value** (too short). Only a token created with **Account Settings: Edit** and saved at creation time works; Cloudflare shows its value once.

**`1000` vs `10000`.** A `1000` means the value is not recognized *by that endpoint*. **`10000: Authentication error` on an account resource means the token is valid but not authorized for it** — the token needs the `Account Settings` permission group with **Edit**, and on a user-owned token its Account Resources must also include `CLOUDFLARE_ACCOUNT_ID`; a revoked/rotated token or a different account id produces the same answer. The script appends that list to the message. `pnpm cf-analytics:doctor` settles it in one run: it identifies the token kind, checks account visibility only where that is meaningful (a user-owned token — an account-owned one is bound to its account by construction), reads the Web Analytics list, and on success prints every host the account exposes, which is exactly the string `off --host` matches.

Verify a deployment in two steps:

1. `pnpm check:widget-beacon --url https://<widget-service-host>/widget/<widgetId>` — fails (`exit 1`) on any third-party `<script>` (naming the Cloudflare beacon specifically), on a `script-src` widened beyond the request origin plus `'unsafe-inline'`, and on a widget document with no CSP at all. `exit 2` means it could not look, and that includes the trap this check was built after: an embedding site routinely answers its own `/widget/<id>` route with its SPA shell (HTTP 200, its own title, no widget bundle), so the check requires the loader's `/widget/app.js` or `#widget-config` marker first and refuses to judge an unrecognised page. Always point `--url` at the **widget service origin**, not at the site that embeds the widget. No credentials, so it can run after every deploy.
2. Open an embed in a browser and confirm the developer console reports zero CSP violations.

Widening `script-src` is **not** an accepted remedy: a test pins the directive to the request origin plus `'unsafe-inline'`, so adding any host — including `static.cloudflareinsights.com` — turns that test red.

---

## Branding & Customization

Widgets support visual customization via branding fields:

| Field | Default | Description |
|-------|---------|-------------|
| `primaryColor` | `#4c6ef5` | Primary accent color (hex format) |
| `botName` | `AI Assistant` | Display name shown in chat header |
| `logoUrl` | `null` | Custom logo image URL (shown in the chat header; the closed FAB always shows the generic chat glyph) |
| `avatarUrl` | `null` | Custom assistant avatar image URL (shown in message bubbles) |
| `position` | `bottom-right` | Widget position: `bottom-right` or `bottom-left` |

**Community tier**: no branding writes — every non-GET `/api/widgets` route (including the branding update on `PUT /api/widgets/:id`) returns `402` (`widget_enabled`), so stored branding stays read-only and defaults are applied when values are empty/null.
**Enterprise tier**: Branding writes ride the same `widget_enabled` non-GET gate, not `white_label`; `white_label` is read only in `internalWidget.ts` to compute the config's `whiteLabel` boolean, which the widget client uses to hide the attribution links, and to compute `creditsVisible` (see below).

Branding is rendered via CSS custom properties in the Preact widget client (`--widget-primary`, `--widget-bot-name`). The `widgetConfigResponseSchema` in `@simmetric-chat/shared` defines the config shape delivered to the client.

### Product-baked fallback branding (Phase 188, WGTA-02)

When the admin has **not** set `logoUrl`/`avatarUrl`, the embed always carries the product identity:

- **Favicon** — the iframe HTML `<head>` links `/widget/favicon.svg` (tracked asset in `packages/widget/public/`, served by the widget service static layer). The shipped favicons (`packages/widget/public/favicon.svg`, `packages/frontend/public/favicon.svg`) are base64 PNGs of an orange sparkle mark — not the S-monogram; `ProductMark` is a product mark in its own right (`#FDFAF4` card, `#973C00` glyph) and does not match the favicon.
- **ProductMark fallback** — a self-contained Preact copy of the Monogram geometry (`packages/widget/src/widget/components/ProductMark.tsx`, warm off-white rounded square + "S" glyph, `aria-label="Simmetric Chat"`) renders in the ChatHeader logo slot and the WelcomeScreen avatar circle. The widget is Preact and cannot import the frontend's React `Monogram` — the geometry is copied, never imported across the IIFE boundary.
- **Icon set** — the existing inline-SVG surfaces (host FAB chat/close icons, header close) were visually unified in one restyle pass. Phase 131's non-regression contract still binds: 44px touch targets on all FAB/InputBar controls, SVG-only rule (zero text glyphs), footer 50/50 rhythm.

**Propagation note:** the embed's config (including the derived `whiteLabel` flag and branding fields) rides the widget service's 5-minute config cache (Redis + in-memory). After mutating widget config server-side, push `POST /api/config/:widgetId/cache-bust` (header `X-Api-Key: <WIDGET_API_KEY>`) to see the change immediately; otherwise wait out the TTL.

**Rebuild rule:** any change under `packages/widget/src/widget/` requires `pnpm --filter widget build:widget` — the served bundle is `dist-widget/app.js` (gitignored, built from disk).

### Attribution links (Phase 188, WGTA-03)

The widget footer renders two product attribution links above the credits row (`packages/widget/src/widget/components/ChatPanel.tsx`):

- `https://www.studiosimos.it` (label `studiosimos.it`, left)
- `https://www.simmetricchat.com` (label `Simmetric Chat`, right)

Both are **product constants baked into the component** — never admin-supplied (no XSS surface). Visibility is a single predicate, `shouldShowLinks(whiteLabel)` in `useWidgetConfig.ts`, mirroring the Phase 130 `shouldShowCredits` pattern: the **Community build shows the links; enterprise white-label (`isFeatureEnabled("white_label")`, server-derived at `internalWidget.ts`) removes them — no new flag, no Widget field** (D-12). The anchors keep `href` for semantics but open through the existing `simmetric:creditsOpen` postMessage relay (the sandboxed iframe cannot `window.open` itself — no `allow-popups`).

### Credits visibility (Phase 277, RBAC-06)

Credits footer visibility is a single **server-side** decision derived from the existing `white_label` license capability and the stored `credits` blob, via the pure resolver `resolveWidgetCreditsVisible({ whiteLabel, credits })` in `packages/server/src/services/widgetCreditsService.ts`. `internalWidget.ts` exposes the result as `creditsVisible` in the widget config alongside the server-derived `whiteLabel` flag.

- **Community** (`white_label=false`): credits are **always visible** (`creditsVisible: true`), regardless of `credits.enabled`.
- **Enterprise** (`white_label=true`): credits are hidden (`creditsVisible: false`) **only** when `credits.enabled === false`; null, absent or malformed credits stay visible.
- The widget loader (`packages/widget/src/routes/loader.ts`) and client (`useWidgetConfig.ts`, `ChatPanel.tsx`) consume `creditsVisible` verbatim — no client heuristic recomputes it, and the client never supplies it.
- Editing the `credits` blob stays gated by admin plus the `widget_credits_editing` license flag (the write gate in `packages/server/src/routes/widgets.ts`).
- **No new feature flag** is added to `FEATURE_FLAGS` or the license payload: the existing `white_label` (visibility) and `widget_credits_editing` (editing) flags are reused as documented.

---

## Widget workspace archive (Phase 188, WGTA-01)

Admin-facing **read-only** projection over the existing `WidgetWorkspace` whitelist join, grouped per project. Routes (main server, `packages/server/src/routes/widgets.ts`, all `requireAdmin`, registered BEFORE the `/:id` param routes):

| Endpoint | Description |
|----------|-------------|
| `GET /api/widgets/workspace-archive` | Rows grouped by project → widget → linked workspaces (M:N: a widget linked across projects appears under EACH group) |
| `GET /api/widgets/workspace-archive/flat` | Flat list — exactly one row per `widgetId × workspaceId` (composite PK) |
| `GET /api/widgets/workspace-archive/stats` | `{ totalWidgets, totalWorkspacesLinked, totalProjects, orphans }` |

Semantics:

- **Soft-delete aware**: rows filter `widget.deletedAt: null` and `workspace.deletedAt: null`; soft-deleted widgets never appear.
- **Effective orphans (D-02)**: a widget with 0 NON-deleted linked workspaces counts as an orphan — even when its `WidgetWorkspace` rows are non-empty (all targets soft-deleted). Orphans are counted in stats but never rendered as rows.
- **Read-only posture (D-03)**: the archive is a monitoring dashboard, not an editor. Whitelist editing stays at `PUT /api/widgets/:id/workspaces`, driven from the widget admin (`WidgetWorkspacesDialog` on the `/widgets` list page, `widgets-page.tsx:231`) and the widget form route `/widgets/$widgetId/edit` — there is no `/widgets/:id` route and no `WidgetWorkspaceSelector`. No bulk-assign endpoint (D-04 — deferred).
- **UI**: none — the archive is API-only. There is no `?tab=archive` view, grouped/flat toggle, CSV export or `["widgets","archive",…]` query key in `packages/frontend/src` (`query-keys.ts` `widgets.*` has list/analytics*/users/detail/workspaces only); the three routes above are consumed by API clients only.

---

## Configuration

Widget-specific environment variables (in the root `.env`, `[widget]` section — see the root `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `WIDGET_API_KEY` | — (required) | API key for authenticating to the main server's `/api/internal/widget` endpoints |
| `WIDGET_PORT` | `3211` | Widget service port |
| `SERVER_URL` | `http://localhost:3000` | Main server URL for chat proxy |

---

## `simmetric:*` postMessage Protocol

The widget iframe and the host page communicate via `postMessage` using the `simmetric:*` message-type namespace. This protocol is **stable public API**. Breaking changes (removing or renaming a message type, changing a payload shape) require a **major version bump** and a **migration note** in the changelog.

### Message Types

| Message | Direction | Payload | Purpose |
|---------|-----------|---------|---------|
| `simmetric:storage-get` | iframe → host | `{ type, widgetId, keys, requestId }` | Iframe requests cached `localStorage` values from the parent host page (opaque-origin iframe cannot read its own storage); the loader falls back to `sessionStorage` when `localStorage` is blocked. |
| `simmetric:storage-set` | iframe → host | `{ type, widgetId, key, value }` | Iframe writes a value to the parent's `localStorage` (falling back to `sessionStorage` when `localStorage` is blocked). **Persistence is batched** on `done`/`error`/iframe-unmount — never per-token — to avoid `postMessage` flooding. Do not expect real-time per-token persistence. |
| `simmetric:storage-data` | host → iframe | `{ type, data, requestId }` | Parent replies to a `simmetric:storage-get`. `requestId` correlates the reply to the originating request (G-131-18). |
| `simmetric:widgetOpen` | bidirectional (iframe → host AND host → iframe) | `{ type }` | iframe → host: iframe notifies the host that the panel opened (host lifts `pointer-events: none`). host → iframe: a FAB click tells the iframe to open. |
| `simmetric:widgetClose` | bidirectional | `{ type }` | iframe → host: panel closed (host restores `pointer-events: none`). host → iframe: a FAB click tells the iframe to close. |
| `simmetric:widgetConfig` | iframe → host | `{ type, primaryColor, botName?, position? }` (`primaryColor` is a hex `#rrggbb` string; `botName` is an optional non-empty string, max 200 chars, omitted when absent/empty/over-long; `position` is an optional `"left"` or `"right"` string, omitted when absent/invalid) | iframe notifies the host of the effective per-widget primary color so the host can repaint the FAB, of the effective bot name so the host can repaint the FAB `aria-label`, and of the effective position so the host places the embed container side and the FAB corner even when the markup omits `data-position` (the loader keeps its `data-bot-name`/default tiers when `botName` is not posted — backward compatible with older loaders that read `primaryColor` only). |
| `simmetric:creditsOpen` | iframe → host | `{ type, url }` (`http`/`https`/`mailto`) | iframe asks the host to open the credits link. The sandboxed iframe has no `allow-popups`, so the host re-validates the scheme and then either performs `window.open(url, "_blank", "noopener")` (http/https) or dispatches `mailto:` through a programmatic anchor click. |
| `simmetric:urlChange` | host → iframe | `{ type, url, pathname }` (`url` is the full `window.location.href`; `pathname` is `window.location.pathname`) | Host notifies the iframe of an SPA URL change (pushState/replaceState/popstate/hashchange) so auto-open URL triggers can evaluate. |
| `simmetric:exitIntent` | host → iframe | `{ type }` | Host notifies the iframe of a `mouseleave` exit-intent (cursor leaves the viewport near the top) so auto-open triggers can fire. |

### Security

- **Inbound (host-side) validation:** every host-received message is validated with `event.source === iframeEl.contentWindow` (the WR-01 guard) before acting. This prevents host-page scripts or sibling iframes from forging `simmetric:widgetOpen` / `widgetClose` / `widgetConfig` / `creditsOpen` / `storage-*` messages (e.g. session-fixation via a crafted `simmetric:storage-set`).
- **Outbound (iframe-side) target:** the iframe calls `window.parent.postMessage(msg, "*")`. `"*"` is safe because the sandboxed iframe has an opaque origin (no `allow-same-origin`), and `postMessage` on a specific `contentWindow` delivers only to that window — sibling iframes have their own `contentWindow` and never receive it. The real authentication is the inbound `event.source` check on both sides.
- **Storage key namespacing:** keys are `sc-widget-${widgetId}-session`, `sc-widget-${widgetId}-messages`, `sc-widget-${widgetId}-chat`, `sc-widget-${widgetId}-messages-at`, `sc-widget-${widgetId}-consent`, `sc-widget-${widgetId}-lead-submitted`, `sc-widget-${widgetId}-contact-banner-dismissed`. The `sc-widget-*` prefix is the legacy key namespace, kept for storage-handshake backwards compatibility. The `-chat` key holds the conversation row id paired with the session token (`{ token, chatId }`) and is dropped when the session is created or rotated or when the pair's token no longer matches the restored session; a `simmetric:storage-set` with a `null` value deletes the key from both backing stores.

### Versioning

This protocol was introduced as `simmetric:*` during the v1.0 rename. There is **no `simos:*` predecessor**. Breaking changes (removing/renaming a message type, changing a payload shape) require a major version bump and a changelog migration note.

---

## Testing

35 test files in `packages/widget/src/__tests__/` (key suites below):

| Test | Coverage |
|------|----------|
| `session.test.ts` | Session middleware |
| `session-route.test.ts` | Session creation endpoint |
| `rateLimit.test.ts` | Rate limiting |
| `rateLimit.redis.test.ts` | Rate limiting with Redis store |
| `loader.test.ts` | Loader route (JS + HTML) |
| `storageKeyRoundTrip.test.ts` | Storage-key map round-trip: every logical key discovered from the iframe sources resolves through the loader's `storageKey()` |
| `chat.proxy.test.ts` | SSE chat proxy |
| `chatPanelLogic.test.ts` | Chat panel logic |
| `widgetApi.test.ts` | Widget API service |
| `redisService.test.ts` | Redis service |
| `globToRegex.test.ts` | URL pattern matching |
| `matchUrlPattern.test.ts` | URL pattern matching |
| `sourceCitationSeam.test.ts` | Source citation seam |
| `useWidgetChat.dedup.test.ts` | useWidgetChat dedup logic |
| `useWidgetConfig.test.ts` | useWidgetConfig hook |
| `widgetI18n.test.ts` | Widget i18n |
| `widgetOpenState.test.ts` | Widget open state |

---

## See also

- [Documentation index](./INDEX.md)
- [API Reference](./API.md)
- [Architecture](./ARCHITECTURE.md)
- WordPress plugin: `../simmetric-wordpress` (GPL-2.0-or-later, separate repository)