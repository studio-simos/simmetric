<!-- generated-by: gsd-doc-writer -->

# @simmetric-chat/widget

Embeddable chat widget for the Simmetric Chat platform. Provides an Express service that serves a Preact-based chat widget as an IIFE bundle, along with API routes for anonymous sessions, widget configuration, SSE chat streaming, and lead capture.

## Overview

The widget package lets external websites embed a white-label AI chat assistant powered by the Simmetric Chat backend. It consists of two layers:

- **Express API** (`src/index.ts`) — handles widget sessions, proxies SSE chat streams to the main server, serves the Preact bundle, and manages iframe loaders.
- **Preact UI** (`src/widget/`) — a lightweight, sandboxed iframe chat interface rendered via a Vite IIFE bundle, with client-side i18n (`src/widget/i18n/`) covering 8 locales (en/de/es/fr/it/ru/zh/pt) via i18next, bundled statically into the IIFE for air-gapped operation.

The package compiles to CommonJS (`"type": "commonjs"` in `package.json`, `module: commonjs` in `tsconfig.json`), unlike the ESM frontend.

All communication with the main Simmetric Chat server goes through the internal widget API (`/api/internal/widget`), authenticated with an API key. The widget runtime is **license-gated**: the server's internal widget router applies `requireFeature("widget_enabled")`, and Community tier sets `widget_enabled: false`. The session and config routes translate an upstream `402` into a graceful `503 { error: "Widget disabled" }`; the SSE proxy emits an `error` event on the already-open stream, and the lead route returns a generic `500`. The widget is **not** a React app — it uses Preact for a smaller bundle footprint inside the sandboxed iframe, and the loader is served at `/widget/:widgetId.js` for drop-in embedding on external sites.

**Privacy verdicts are boolean-only:** the widget shows the online/air-gapped badge with verdict and card copy derived from the `done.privacy` aggregate (`{ online: boolean; counted: number }`), but it never receives the ledger payload — the server withholds it from the widget path. Visitors see **what** the data-flow verdict was, never **what** was transmitted.

The iframe is sandboxed with `allow-scripts allow-forms` and **no** `allow-same-origin` (opaque origin). Because an opaque-origin iframe cannot reliably use its own storage, the widget persists session tokens and message history on the **parent page** via a `postMessage` storage handshake (`simmetric:storage-get` / `simmetric:storage-set` / `simmetric:storage-data`) using namespaced keys `sc-widget-${widgetId}-session` and `sc-widget-${widgetId}-messages`, with `event.source` validation on both sides. Chat requests are authenticated with a session JWT (`X-Session-Token` header) validated server-side on every request.

Two per-widget policies shape an embed at load time. The **origin allowlist** (`allowedOrigins`) is enforced server-side: the loader derives the embedder origin from the browser-set `Referer` (falling back to a non-null `Origin`) on the iframe document GET, injects it as `embedOrigin` into the config block, and the client echoes it as `X-Widget-Origin` on session, chat, and lead calls. A denied iframe load answers `403` with an empty body, and the session route mirrors an upstream `403` as `403 { error: "Origin not allowed" }`. The same allowlist scopes the browser-facing headers: `src/cors.ts` reflects an `Access-Control-Allow-Origin` only for an origin listed verbatim (no wildcard), and `src/csp.ts` gives the iframe document a CSP whose `frame-ancestors` mirrors the allowlist. The **chat-memory window** (`chatMemoryMode` / `chatMemoryValue`) decides how long a reload restores the conversation — `never`, `hours`, `days`, or `session` (the parent page's `sessionStorage`, so it ends with the tab).

The widget service optionally integrates with **Redis** (via `REDIS_URL`) for a shared widget-config cache (`widget:config:{widgetId}`) and a distributed rate-limit store (`rate-limit-redis`), with graceful degradation to in-memory fallbacks when Redis is unavailable.

Part of the [Simmetric Chat](../../README.md) monorepo.

> For the full integration guide and the `simmetric:*` postMessage protocol reference, see [docs/WIDGET.md](../../docs/WIDGET.md). That doc is the single source of truth for the protocol table; this README stays the package-internal readme.

## Installation

This package is private and intended for use within the monorepo only. It is not published to npm.

```bash
pnpm install
```

## Usage

### Embedding the widget on an external site

Add a container element and a single `<script>` tag to any page. The script tag's `data-target` names the container; the loader reads the customization `data-*` attributes from that container, not from the script tag:

```html
<div id="simmetric-widget"
     data-widget-id="YOUR_WIDGET_ID"
     data-primary-color="#4c6ef5"
     data-position="bottom-right"
     data-locale="en">
</div>
<script src="http://localhost:3211/widget/YOUR_WIDGET_ID.js"
        data-target="simmetric-widget">
</script>
```

The loader script creates a sandboxed iframe (`sandbox="allow-scripts allow-forms"`, no `allow-same-origin`, `allow="clipboard-write"`), reads the container's `data-*` attributes for customization (`data-widget-id`, `data-primary-color`, `data-position`, `data-locale`, `data-locale-source`, `data-bot-name`; settings-generated snippets may still carry `data-logo-url` for backward compatibility, but the loader no longer reads it — the logo comes from the server config), and injects a responsive sizing rule so pre-existing fixed-size embeds adapt to mobile viewports. `data-locale-source` selects where the language comes from: `auto` (default — `data-locale`, otherwise the page's `<html lang>`), `explicit` (`data-locale` only), `browser` (`Accept-Language` detection), or `page` (`<html lang>` only). It patches `history.pushState`/`replaceState` for SPA URL-change detection, listens for `popstate`/`hashchange`, and detects exit intent via `mouseleave` (cursor `clientY <= 10`). URL changes and exit-intent events are relayed to the iframe via `postMessage` (`simmetric:urlChange`, `simmetric:exitIntent`). The Preact UI handles anonymous session creation, SSE chat streaming, and optional lead capture automatically. Trigger overrides (`?autoOpenDelay`, `?autoOpenUrlPatterns`, `?exitIntentEnabled`) can be passed on the script's own `src` URL and are forwarded to the iframe (query > DB priority).

The open/close FAB lives on the **host page** (appended to the embed container, always `pointer-events: auto`) — on close the loader restores `pointer-events: none` on the container (legacy fixed-size snippets also inline it), so an iframe-internal FAB would be unclickable. When the embed loads via the loader (`&hostFab=1`), the iframe hides its own FAB; the host FAB toggles open/close via `simmetric:widgetOpen`/`simmetric:widgetClose` postMessages, repaints itself from the iframe's `simmetric:widgetConfig` color/bot-name report, and opens the credits or contact URL on `simmetric:creditsOpen` (the sandboxed iframe cannot `window.open` itself; `http`/`https` go through `window.open`, `mailto:` through a programmatic anchor click). All inbound loader listeners validate `event.source === iframe.contentWindow`.

### Setting the server API key

`WIDGET_API_KEY` is a shared secret that must be identical for the `server` and `widget` services. Choose any random value and put it in the root `.env`:

```bash
echo "WIDGET_API_KEY=$(openssl rand -hex 32)" >> .env
```

At server boot, `seedWidgetApiKey()` registers that value as an API key owned by the `widget-service` account (idempotent — the row is keyed by the HMAC-SHA256 digest). Because the key is hashed at boot with `API_KEY_HMAC_SECRET`, that secret (base64, exactly 32 bytes) is mandatory whenever `WIDGET_API_KEY` is set; the server refuses to start without it:

```bash
echo "API_KEY_HMAC_SECRET=$(openssl rand -base64 32)" >> .env
```

See the root `.env.example`, `[widget]` section. The widget runtime key is exactly this boot-seeded `WIDGET_API_KEY`; the separate `pnpm --filter server generate-apikey` CLI mints general user-scoped API keys and is not required for the widget.

### Running in development

```bash
pnpm --filter widget build:widget
pnpm --filter widget dev
```

The first command builds the Preact IIFE bundle into `dist-widget/`; the second starts the widget Express service on port 3211 (default) with auto-reload via `tsx watch`. Re-run `build:widget` after changing anything under `src/widget/`, otherwise the dev server keeps serving the stale bundle.

Both `dev` and `build` resolve `@simmetric-chat/shared` through its built entry point (`packages/shared/dist/index.js`), so rebuild shared (`pnpm --filter @simmetric-chat/shared build`) after editing `packages/shared/src/**`. The Jest suite is the exception — it maps shared to its TypeScript source.

## HTTP Endpoints

All routes are mounted by `createApp()` in `src/index.ts`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | None | Liveness probe (`{ status: "ok", timestamp }`) |
| `GET` | `/widget/:widgetId.js` | None | Static loader script (`max-age=3600`, `Cross-Origin-Resource-Policy: cross-origin`); reflects a CORS `Access-Control-Allow-Origin` only for an allowlisted origin |
| `GET` | `/widget/:widgetId` | None | Iframe HTML document with the `#widget-config` JSON block and `/widget/app.js`; sets a scoped CSP and reflects CORS only for an allowlisted origin; answers `403` with an empty body when the widget's `allowedOrigins` denies the request's embedder origin |
| `POST` | `/api/sessions` | None | Create an anonymous visitor session |
| `GET` | `/api/config/:widgetId` | None | Public widget appearance/trigger config (Redis → memory → server) |
| `POST` | `/api/config/:widgetId/cache-bust` | `X-Api-Key` | Purge the config cache and the widget's rate-limit counters |
| `POST` | `/api/chat/:widgetId/stream` | `X-Session-Token` | SSE chat proxy to the main server |
| `POST` | `/api/lead/:widgetId` | `X-Session-Token` | Lead capture submission (403 unless `leadCaptureEnabled`) |

Static assets are served from `dist-widget/` at `/widget/app.js` and from `public/` at `/widget/favicon.svg`. Unmatched routes return `404 { error: "Not found" }`; unhandled errors return `500 { error: "Internal server error" }`.

### Embed security headers

- **CSP** (`src/csp.ts`, emitted by `GET /widget/:widgetId`): every directive names the request's explicit public origin, derived from `req.protocol` + the `Host` header — never `'self'`, which matches nothing inside an opaque-origin frame. `script-src`/`style-src` allow `'unsafe-inline'` because the contact form's `srcdoc` frame inherits the policy, and `img-src` allows `data:` and `https:` for tenant-configured logos. `frame-ancestors` is the request origin plus the plain-origin entries of the widget's allowlist: an unconfigured (`null`) allowlist emits `*`, an empty or all-invalid list fails closed to `'none'`, and a `Host` header that is not a plain http(s) origin yields `default-src 'none'; frame-ancestors 'none'`.
- **CORS** (`src/cors.ts`, mounted in `createApp()` after helmet and before the JSON parser): a per-widget predicate that reflects an origin only when it appears verbatim in that widget's allowlist; with no allowlist (or an empty one) no CORS headers are emitted. The widget's own API family (`/api/sessions`, `/api/chat/*`, `/api/lead/*`) is called from the sandboxed iframe with the opaque `Origin: null`, so it reflects whatever the frame sends — the session token, not the browser Origin, authorizes those calls. Preflight is answered here, before any authenticating router, so an `OPTIONS` is never a 401. The preflight advertises `Content-Type`, `Authorization`, `X-Session-Token`, and `X-Widget-Origin` as allowed request headers — the last is the embedder-origin echo the client attaches to session creation and the chat stream, without which the browser blocks those POSTs before the service ever sees them.

## API Summary

The package entry point (`src/index.ts`) exports **`createApp(): Express`** as both a named and a default export. It builds and configures the Express application (helmet, the per-widget CORS predicate, JSON body parsing with a 1 MB limit, `trust proxy` = 1) without binding a port; the module starts listening only when run directly. Tests use it to create isolated app instances.

Key internal modules (not part of the public entry point, but relevant for development):

| Module | Purpose |
|--------|---------|
| `src/config/env.ts` | Zod-validated environment variables (`getEnv()`, `envSchema`); root `.env` resolved from `__dirname` via `resolveRootEnvPath`, fail-loud diagnostics with the resolved path and missing keys |
| `src/cors.ts` | Per-widget CORS predicate: reflects an allowlisted origin only; the iframe's own API family stays readable under the opaque `Origin: null` |
| `src/csp.ts` | Scoped CSP for the iframe document (`buildWidgetCsp`, `widgetRequestOrigin`, `isPlainOrigin`): explicit request origin, allowlist-derived `frame-ancestors`, plain-origin validation, fail-closed on an unparseable Host |
| `src/middleware/session.ts` | Session JWT validation (`X-Session-Token`) via the server internal API; also warms both config-cache layers |
| `src/middleware/rateLimit.ts` | Rate limiters for chat (per-minute burst + per-day message cap), session, and lead endpoints (the chat limiters use a Redis-backed store when available) |
| `src/services/widgetApi.ts` | HTTP client for the server internal widget API |
| `src/services/widgetConfigCache.ts` | Shared config cache (`widget:config:{widgetId}`): Redis + node-local memory, upstream refresh on miss, negative cache, cache-bust + rate-counter purge |
| `src/services/redisService.ts` | Lazy Redis singleton (`getRedis()`), null when `REDIS_URL` is unset |
| `src/routes/chat.ts` | SSE chat proxy route (pre-RAG search + transparent SSE relay with `thinking`-event strip) |
| `src/routes/session.ts` | Anonymous session creation route |
| `src/routes/config.ts` | Widget appearance config route (`cache-bust` endpoint included) |
| `src/routes/loader.ts` | Widget loader JS and iframe HTML routes (incl. storage handshake and the iframe document's scoped CSP/CORS) |
| `src/routes/lead.ts` | Lead capture submission route |
| `src/utils/clientIp.ts` | Client IP resolution for rate-limit keying (`CF-Connecting-IP`, then `req.ip`) |
| `src/utils/visitorOrigin.ts` | Embedder-origin derivation for the internal API: `deriveVisitorOrigin` (browser-set `Referer`, then a non-null `Origin`; rejects the opaque `"null"` and the service's own origin) and `forwardedVisitorOrigin` (falls back to the client-echoed `X-Widget-Origin` for the iframe hop) |
| `src/utils/widgetId.ts` | UUID guard for widget ids (`isWidgetId`), applied by the CORS resolver and the internal-API client before an id reaches a URL or cache key |
| `src/widget/hooks/useWidgetChat.ts` | SSE streaming hook for the Preact client (token/chat/status/citations/done/error) + chat-memory restore/expiry + loader storage handshake; echoes `embedOrigin` as `X-Widget-Origin` on session and chat calls |
| `src/widget/hooks/useWidgetConfig.ts` | Config reading hook (parses the JSON `#widget-config` block's `textContent` — its only DOM input; shape mapping delegates to the shared `parseWidgetBlock`/resolvers) |
| `src/widget/hooks/useTriggers.ts` | Auto-open and exit-intent trigger hook (postMessage-driven) |
| `src/widget/hooks/chatMemory.ts` | Pure chat-memory decision layer: `isChatMemoryExpired` (sliding window from the `messages-at` timestamp) and `chatMemoryStorageScope` (`session` → parent `sessionStorage`, otherwise durable `localStorage`) |
| `src/widget/i18n/index.ts` | i18next init module (`initWidgetI18n(locale)`) — fresh instance per call, 8 statically imported locale resources, `t()` helper; locale is server-resolved and injected into the config block |

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start the widget service in development mode with auto-reload (`tsx watch src/index.ts`) |
| `pnpm build` | Compile TypeScript server code to `dist/` (`tsc`) |
| `pnpm build:widget` | Build the Preact IIFE bundle to `dist-widget/app.js` via Vite |
| `pnpm lint` | Run oxlint over `src/` |
| `pnpm test` | Run the Jest test suite |
| `pnpm i18n:check` | Verify all 8 locale files (`src/widget/i18n/`) are in flat-key parity with `en.json` and contain no empty-string values (runs the scanner's `--self-test` first, then the actual check) |
| `pnpm typecheck` | Run TypeScript type checking without emitting files |

## Directory Structure

```text
src/
├── cors.ts               # Per-widget CORS predicate (allowlist only)
├── csp.ts                # Scoped CSP for the iframe document
├── index.ts              # Express app factory and server entry point
├── config/
│   └── env.ts            # Zod-validated environment variables (root .env resolution)
├── routes/
│   ├── chat.ts           # SSE chat proxy endpoint (pre-RAG + transparent SSE relay)
│   ├── config.ts         # Widget appearance config endpoint + cache-bust
│   ├── lead.ts           # Lead capture submission endpoint
│   ├── loader.ts         # Widget loader JS and iframe HTML (incl. storage handshake)
│   └── session.ts        # Anonymous session creation endpoint
├── middleware/
│   ├── rateLimit.ts      # Express rate limiters (chat burst/daily, session, lead; Redis store)
│   └── session.ts        # Session JWT validation middleware
├── services/
│   ├── redisService.ts   # Lazy Redis singleton (graceful degradation)
│   ├── widgetApi.ts      # HTTP client for server internal widget API
│   └── widgetConfigCache.ts # Shared config cache + cache-bust + rate-counter purge
├── types/
│   └── css.d.ts          # CSS module type declarations
├── utils/
│   ├── chatPanelLogic.ts # Pure UI logic helpers (lead card, send gating)
│   ├── clientIp.ts       # Client IP resolution (CF-Connecting-IP → req.ip)
│   ├── globToRegex.ts    # Glob-to-RegExp utility for URL trigger patterns
│   ├── logger.ts         # Winston logger
│   ├── matchUrlPattern.ts# URL pattern matching for auto-open triggers
│   ├── visitorOrigin.ts  # Embedder-origin derivation for X-Widget-Origin forwarding
│   ├── widgetId.ts       # UUID guard for widget ids (URL / cache-key safety)
│   └── widgetStateBridge.ts # iframe→parent postMessage bridges (open state, config, credits)
├── widget/               # Preact UI source (NOT React)
│   ├── index.tsx         # UI entry point — mounts App into #widget-root
│   ├── App.tsx           # Root component, config reading, state coordination
│   ├── index.css         # Tailwind v4 @theme tokens + widget overrides
│   ├── i18n/             # i18next setup + 8 locale resources (en/de/es/fr/it/ru/zh/pt)
│   ├── components/       # Chat UI components (ChatPanel, ChatFab, InputBar, WelcomeScreen, WidgetPrivacyBadge, …)
│   └── hooks/            # Preact hooks (useWidgetChat, useWidgetConfig, useTriggers, chatMemory)
└── __tests__/            # Jest test files (HTTP routes, middleware, hooks, utils)
```

Also at the package root: `public/` (tracked static assets, e.g. `favicon.svg`), `scripts/i18n-check.cjs` (locale parity gate), `vite.widget.config.mts` (IIFE build config), and `postcss.config.js` (Tailwind v4 PostCSS pipeline).

## Build Output

The package produces two separate build artifacts:

1. **Server code** (`dist/`) — compiled by `tsc` from `src/index.ts` and supporting modules. Loaded by Node.js at runtime.
2. **Widget bundle** (`dist-widget/app.js`) — compiled by Vite as an IIFE bundle from `src/widget/index.tsx`. This self-executing script mounts the Preact chat UI when loaded inside the sandboxed iframe, and its CSS is injected by the JS bundle. Served by the Express static middleware at `/widget/app.js`.

The Vite build config (`vite.widget.config.mts`) uses `@preact/preset-vite`, `vite-plugin-css-injected-by-js`, targets `es2020`, and raises `assetsInlineLimit` so the vendored Inter font is inlined as a data URI (an opaque-origin iframe cannot fetch cross-origin assets, and air-gap posture forbids them).

## Dependencies

This package follows the monorepo's strict modularity rules. It is allowed to import from:

- `@simmetric-chat/shared` — shared types, Zod schemas, constants, and permission definitions

All other dependencies are third-party packages declared in this package's `package.json`. The widget never imports from `server`, `frontend`, or `collector`.

Key runtime dependencies:

- `express` — HTTP server framework (Express 5)
- `preact` — lightweight React alternative for the widget UI (the widget does **not** use React)
- `@microsoft/fetch-event-source` — SSE streaming on the client side
- `axios` — HTTP client for server-to-server API calls
- `cors`, `helmet` — security middleware. Helmet is iframe-relaxed (no CSP, no frameguard, no COOP/COEP/CORP, no origin-agent-cluster); the iframe document's CSP is set explicitly by the loader route, and CORS is the per-widget predicate from `src/cors.ts`
- `express-rate-limit`, `rate-limit-redis` — rate limiting with a Redis store
- `ioredis` — Redis client for the shared config cache and rate-limit store
- `i18next` — client-side widget translations (8 locales, statically bundled into the IIFE)
- `markdown-it`, `dompurify` — safe Markdown rendering in chat bubbles
- `@fontsource-variable/inter` — vendored, self-hosted font inlined into the IIFE
- `tw-animate-css` — CSS-only animation utilities
- `winston` — structured logging
- `zod` — environment variable and request validation

## How It Fits Into the Monorepo

```text
shared ← widget
shared ← server
shared ← collector
shared ← frontend
```

- The widget service imports **only** from `@simmetric-chat/shared` for shared types, Zod schemas, constants, and resolver helpers. The Preact IIFE also imports a few runtime helpers/constants from shared (`parseWidgetBlock`, `resolveChatMemoryValue`, `toWidgetClientPosition`, `WIDGET_LOCALES`), which Vite inlines into `app.js` through the package's built entry point — nothing is fetched at runtime. The widget never imports from `server`, `frontend`, or `collector`.
- The widget service communicates with the main **server** exclusively via HTTP over the internal widget API (`/api/internal/widget`), authenticated with `WIDGET_API_KEY` sent as the `X-Api-Key` header.
- The widget is served on its own port (`WIDGET_PORT`, default `3211`) and is designed to be embedded in external websites via a `<script>` tag and sandboxed iframe.

## Configuration

Configuration lives in the repo-root `.env` (the single runtime config for all packages — see the root `.env.example`, `[widget]` section). The file is resolved by walking up from `__dirname` to the repo-root marker (`pnpm-workspace.yaml`), independent of the operator's working directory. When no marker exists up-chain (packaged layouts such as the Tauri sidecar), the root merge is a graceful no-op and the diagnostic path falls back to `path.resolve(__dirname, "../../.env")`. Missing required keys produce an actionable diagnostic listing the resolved `.env` path and the missing key names before exit.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `WIDGET_API_KEY` | Yes | — | Shared secret for authenticating with the server's internal widget API (`X-Api-Key` header). Must match the value the server sees; the server auto-seeds the `api_keys` row at boot (`seedWidgetApiKey()`) and requires `API_KEY_HMAC_SECRET` when this is set. |
| `WIDGET_PORT` | No | `3211` | Port the widget Express service listens on |
| `SERVER_URL` | No | `http://localhost:3000` | Base URL of the main Simmetric Chat server |
| `REDIS_URL` | No | — | Redis connection string for the shared config cache and rate-limit store. When unset, the service operates in single-instance mode with in-memory/upstream-refresh fallbacks. |
| `LOG_LEVEL` | No | `info` | Winston log level. Declared in the Zod schema but also read raw by `src/utils/logger.ts` at module load (documented structural exception, pinned by `rawEnvReads.test.ts`). |
| `NODE_ENV` | No | `development` | Runtime environment (`production` applies the stricter rate-limit values) |

## Chat Flow and SSE Proxy

The widget chat route (`src/routes/chat.ts`) is a **transparent SSE proxy** — it relays raw bytes from the upstream server to the widget iframe via `responseType: "stream"` without parsing or transforming events, with one exception: `event: thinking` blocks are stripped from the byte stream (`stripThinkingEvent`, defense-in-depth — the widget never sets `include_thinking` upstream). SSE events follow the standard project format: `token`, `chat` (the server announces the `chatId` at stream start so the client can reuse the conversation row), `status`, `citations`, `done` (with `model`, `providerType`, `mcpSources`, `doneReason`, `pipeline`, `dlp_matches` when DLP is enabled and matches were found, and the `privacy` run aggregate — consumed as a boolean verdict only), and `error`.

Before proxying starts, the route performs a **pre-RAG search** against the widget's linked workspaces via `searchWidgetWorkspaces(message, widgetId)` — it sends only the `widgetId`, letting the server resolve workspace IDs from its `WidgetWorkspace` whitelist (IDOR prevention). The derived visitor origin rides every upstream call (pre-search, stream, counter increment) as `X-Widget-Origin`, so the server re-evaluates the widget's allowlist at each entry point. If the search fails or returns zero results, the route emits a `status: rag-degraded` event to the client and sets `disableRagSearch` on the upstream request (non-blocking: chat continues without context). The visitor locale is forwarded upstream when the client sends one so the server can localize the no-results sentence. Once the upstream connection succeeds (2xx), the route increments the session's `messageCount` via the server internal API; a failed connection or a pre-stream upstream error leaves the budget untouched. The cap is checked **before** any upstream work: session validation returns `hourlyRemaining`, and the route answers `429 { daily: true, dailyRemaining: 0 }` when it is exhausted; the server independently refuses the counter increment with 429 once the same cap is reached.

The upstream request body carries the `widgetChatRequestSchema` fields (`message`, optional `chatId`, `locale`) plus the two route-computed fields (`ragContext`, `disableRagSearch`), which the server accepts through a locally extended `widgetChatStreamBody` schema. The server's internal widget hop additionally strips `providerId`, `model`, `attachedDocumentId`/`attachedDocumentIds`, `attachedArchiveIds`, and `skillCall`, so model assignment, document attachments, and archive scope are resolved on the DB/JWT path and are never widget-controlled.

The Preact client (`useWidgetChat` hook) parses the SSE stream with `@microsoft/fetch-event-source` and deduplicates repeated `done` events by `chatId` + `messageId`. The `PIIWarningPrompt` modal is a **pre-send consent gate** — the visitor must accept the PII notice before the first message is sent (consent is persisted via the loader handshake under `sc-widget-<id>-consent`); PII scanning itself happens server-side in the agent's DLP filter (`dlp_matches` on the `done` event).

### Session persistence (loader handshake)

Chat history and the session token are stored on the loader/parent page (stable origin) via `postMessage` — the sandboxed iframe (opaque origin, no `allow-same-origin`) cannot reliably use its own storage. The loader keeps the bytes in `localStorage` (durable across tabs and page loads) and falls back to `sessionStorage` when storage is blocked; every access is wrapped in try/catch and degrades silently. The handshake works in both directions:

- **Iframe → loader**: `simmetric:storage-get` / `simmetric:storage-set` posted to `window.parent`. The iframe accepts `simmetric:storage-data` replies only when `event.source === window.parent` (origin comparison is impossible under an opaque origin — `window.location.origin` serializes to `"null"`). Each read carries a `requestId` that the loader echoes, so concurrent reads cannot misroute.
- **Loader → iframe**: the loader only serves storage requests when `event.source === iframeEl.contentWindow` — prevents token reads and session fixation via crafted messages from host-page scripts or sibling iframes.

Keys (defined by `sessionKey()`/`messagesKey()`/`chatKey()`/`messagesAtKey()`/`consentKey()`/`leadSubmittedKey()`/`contactBannerDismissedKey()` in `src/routes/loader.ts`):

- `sc-widget-<widgetId>-session` — cached session JWT (`{ token }`), reused on reload so a new session is **not** created (prevents blow-through of the session limit). Read before `POST /api/sessions`, with a 1500 ms timeout.
- `sc-widget-<widgetId>-messages` — chat message history, persisted only on `done`/`error`/unmount (never per-token, to avoid postMessage flooding on multi-hundred-token SSE responses) and restored on reload so the conversation survives a page navigation.
- `sc-widget-<widgetId>-messages-at` — `Date.now()` timestamp written in the same handshake write as `messages`, so the chat-memory window counts from the last persisted message. Cleared with the transcript when the window expires.
- `sc-widget-<widgetId>-chat` — the `{ token, chatId }` pair announced by the server's `chat` SSE event, so a reload inside the same session resumes the same conversation row. Restored only when the recorded token matches the restored session token; deleted when the widget creates or rotates a session or finds a mismatched pair.
- `sc-widget-<widgetId>-consent` — visitor consent flag, set when the user accepts the chat (`ChatPanel.tsx`)
- `sc-widget-<widgetId>-lead-submitted` — flag preventing duplicate lead submissions in the same session (`ChatPanel.tsx`)
- `sc-widget-<widgetId>-contact-banner-dismissed` — contact-banner dismiss flag (persisted via the same handshake)

A transcript's persistence scope follows the widget's chat-memory mode. `session` reads and writes only the parent page's `sessionStorage` (a session-scoped write also purges any durable copy), so the conversation ends with the tab; `never`, `hours`, and `days` keep the localStorage-first behavior. On restore, `isChatMemoryExpired` compares the `messages-at` timestamp plus the configured window against now — a stored transcript with no timestamp (a pre-feature conversation) is never treated as expired, while an expired window clears `messages`, `chat`, and `messages-at` but keeps the session token, so the visitor does not burn the session budget on every expiry. The reset is client-side only; the server keeps its chat rows.

A restored token can outlive the server-side session (24-hour TTL). The first send that receives a `401` rotates the session once — `useWidgetChat` creates a fresh session via `POST /api/sessions`, persists it through the same handshake, and retries the same message pair; a second `401` surfaces as an error.

A logical key missing from the loader's key map is silently dropped on **both** the read and the write (it resolves to `null` and both call sites skip it — no error, no warning), which is why every key the iframe sends must be listed there. A `simmetric:storage-set` carrying a `null` value is the delete form: the loader removes the key from both backing stores (`localStorage` and the `sessionStorage` fallback), so a fallback copy cannot resurrect it.

## Rate Limiting

Rate limiting is enforced at two layers — widget middleware and server-side (DB-tracked session counters):

| Limiter | Scope | Limit (prod / dev) | Window | Key |
|---------|-------|--------------------|--------|-----|
| `widgetDailyMessageLimiter` | Per visitor per widget | 5 / 50 (or per-widget `sessionLimitPerDay`: 0 = unlimited, positive int = custom limit) | 24 hours | `widget:{widgetId}:{clientIp}` composite |
| `widgetChatLimiter` | Per tenant (Widget) | 30 / 200 (or per-widget `rateLimitPerMinute`: 0 = unlimited, positive int = custom limit) | 1 minute | `widget:{widgetId}`, falling back to client IP, then `"unknown"` |
| `widgetSessionLimiter` | Per IP | 50 / 500 | 24 hours | Client IP |
| `widgetLeadLimiter` | Per IP | 3 / 30 | 1 hour | Client IP |
| Server session counter | Per session | `sessionLimitPerDay` when positive, otherwise 20 messages; unlimited when the widget sets either limit field to 0 | Session lifetime (session expires after 24h) | DB counters on `WidgetSession` (`hourlyRemaining` / `dailyRemaining` returned to the client; the server rejects with 429 when the cap is exhausted). The legacy 5/day conversation counter is inert — no live caller increments it. |
| Server quota gates | Per quota principal (the widget org — `resolveWidgetQuotaPrincipal`) | unset = unlimited | Rolling window | Token/storage quota gates return the `QuotaError` payload contract; the widget/connector handlers key on the `quota` field — see [docs/QUOTAS.md](../../docs/QUOTAS.md) |

Development (`NODE_ENV !== "production"`) raises middleware limits to the dev values in the table above.

Client IP resolution (`src/utils/clientIp.ts`) prefers `CF-Connecting-IP` (set by Cloudflare, not spoofable through it) and falls back to `req.ip`. This matters because the production proxy chain is deeper than Express's single trusted hop (`trust proxy` = 1), so `req.ip` alone collapses every visitor behind the ingress into one bucket.

When Redis is available, `widgetChatLimiter` and `widgetDailyMessageLimiter` use a **Redis-backed store** (`rate-limit-redis`, prefix `rl:`) and resolve their `max` per request from the shared config cache. The resolution chain in `src/services/widgetConfigCache.ts` is: Redis (`widget:config:{widgetId}`) → node-local memory (5-minute TTL) → a **fresh upstream fetch** on cache miss (so a cache-bust heals on the first request), with a 30-second negative cache when the upstream fetch fails → global defaults as the last resort. Per-widget overrides follow the tri-state convention: a **null/absent value means the global default**, a **positive int is the custom limit**, and **0 means unlimited** — the limiter is effectively bypassed by returning `WIDGET_UNLIMITED_MAX` (Int32 max) instead of 0, because express-rate-limit v7+ treats a computed `max` of 0 as blocking ALL requests. The limiters run **before** `sessionMiddleware`, so they resolve config through the cache module rather than `req.widgetConfig`. The session and lead limiters remain in-memory (`express-rate-limit` default store).

The config `cache-bust` endpoint drops the Redis config key, the negative marker, and the node-local entry, and also scans/deletes the widget's `rl:widget:{widgetId}:*` counters so a loosened limit does not leave already-throttled visitors pinned to the stale budget.

## Testing

Run tests for this package in isolation:

```bash
pnpm --filter widget test
```

The suite uses Jest 30 with `@swc/jest` transformation, `supertest` for HTTP routes, and a node test environment. The Jest config (`jest.config.js`) maps `@simmetric-chat/shared` to the monorepo shared package **source**, sets per-package cache/TMP dirs under the repo's `.jest-cache/`, and matches `src/**/__tests__/**/*.test.ts`. Shared env setup lives in `src/__tests__/helpers/setupEnv.ts`. No coverage threshold is configured.

Test files covering routes, middleware, services, hooks, and pure helpers: `chatIdReuse.test.ts`, `chatMemory.test.ts`, `chatMemoryRestore.seam.test.ts`, `chatPanelLogic.test.ts`, `chatPanel.seam.test.ts`, `chat.proxy.test.ts`, `clientIp.test.ts`, `cors.test.ts`, `csp.test.ts`, `envEditorParity.test.ts`, `envExampleParity.test.ts`, `globToRegex.test.ts`, `loader.test.ts`, `matchUrlPattern.test.ts`, `rateLimit.daily.test.ts`, `rateLimit.redis.test.ts`, `rateLimit.test.ts`, `rawEnvReads.test.ts`, `redisService.test.ts`, `session-route.test.ts`, `session.test.ts`, `sourceCitationSeam.test.ts`, `storageKeyRoundTrip.test.ts`, `useWidgetChat.dedup.test.ts`, `useWidgetConfig.test.ts`, `visitorOrigin.test.ts`, `welcomeScreen.seam.test.ts`, `widgetApi.test.ts`, `widgetApp.test.ts`, `widgetConfigCache.test.ts`, `widgetEmbedLayout.seam.test.ts`, `widgetI18n.test.ts`, `widgetImageExclusion.test.ts`, `widgetOpenState.test.ts`, `widgetPrivacyContract.test.ts`.

Locale parity is checked separately with `pnpm --filter widget i18n:check` (`scripts/i18n-check.cjs`), which runs the scanner's in-memory `--self-test` first and then fails on missing/extra keys versus `en.json` and on any empty-string value across the 8 locale files.

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for guidelines.

## License

Released under the [AGPL-3.0-or-later](../../LICENSE) license.
