# AGENTS.md — @simmetric-chat/widget

Embeddable chat widget service (port 3211). **CJS** (unlike frontend). Two layers: an Express API (`src/index.ts`, `createApp()` factory) and a **Preact** UI (`src/widget/`) bundled as an IIFE via Vite. Not React — do not import React components/hooks here.

## Commands

```bash
pnpm --filter widget dev                # tsx watch src/index.ts
pnpm --filter widget build              # tsc → dist/ (server code only)
pnpm --filter widget build:widget       # vite build → dist-widget/app.js (Preact IIFE bundle; dist-widget/ is gitignored)
pnpm --filter widget test               # included in root `pnpm test`
pnpm --filter widget typecheck
```

- The Preact bundle is served from `dist-widget/` — run `build:widget` after changing `src/widget/` or the dev server serves a stale bundle.
- Widget tests map `@simmetric-chat/shared` to shared **source** (`../shared/src/index.ts`) — no shared build needed for tests, but `tsc` build does need `shared/dist`.

## Architecture

- `src/routes/` — `chat.ts` (SSE proxy: pre-RAG search + transparent relay with `thinking`-event strip), `session.ts` (anonymous sessions), `config.ts` (appearance config, Redis + 5-min in-memory cache, `cache-bust` endpoint), `loader.ts` (loader JS + iframe HTML), `lead.ts` (lead capture).
- `src/services/widgetApi.ts` — HTTP client for the server's internal widget API (`/api/internal/widget`), authenticated with `WIDGET_API_KEY` on the `X-Api-Key` header. Set the key in the root `.env` (`[widget]` section) and a matching `API_KEY_HMAC_SECRET`; the server mints the `api_keys` row at boot. The boot seeder owns the widget-key path; `pnpm --filter server generate-apikey` mints general user-scoped API keys (same HMAC digest, needs `API_KEY_HMAC_SECRET`) and is not the widget key.
- `src/middleware/session.ts` — session JWT validation (`X-Session-Token`), validated server-side on every request.
- The iframe is sandboxed `allow-scripts allow-forms` with **no** `allow-same-origin` (opaque origin) — so the widget persists session/messages/chat on the **parent page** via a `postMessage` storage handshake (`simmetric:storage-get`/`set`/`data`, keys `sc-widget-${widgetId}-session`/`-messages`/`-chat`, with `event.source` validation; a `null` value on `storage-set` is the delete form, clearing both backing stores). Don't switch to iframe-local storage.
- Optional Redis (`REDIS_URL`): shared config cache + distributed rate-limit store; degrades to in-memory when absent.

## Theme & Motion (v0.30 Phase 229/230 canone)

- **Token defaults are a SITE-derived fork** (`index.css` `@theme` = the Pearl-light values verbatim at UI_AUDIT pin `65314746519c`; the old indigo `primary-50..900` scale is gone — zero consumers). Tailwind v4 `@theme` generates the `bg-card`/`text-foreground`/`border-border` utilities the components consume.
- **Client branding override chain is PINNED**: `useWidgetConfig` sets `--widget-primary/--widget-bot-name/--widget-logo/--widget-avatar` INLINE on `documentElement` — inline style beats `:root`, so **client overrides always win** over the site-derived defaults (never rename those vars; never set competing defaults elsewhere). Other surface tokens (`--widget-border/-destructive/-warn/-cursor/-shadow-*`) are site-derived and NOT client-overridable (the override API is exactly the four vars above).
- **Motion is PURE CSS** (`framer-motion` is FORBIDDEN in the IIFE — FND-04): entrances via `tw-animate-css` classes (`animate-in … duration-200`, wired since 225), FAB `scFabIn` 0.25s ease-out, Welcome chips stagger via `sc-reveal-item` + `--sc-i` delay var — `prefers-reduced-motion` uses the site's `0.01ms + animation-delay: 0` block.
- **Fonts are vendored self-hosted** in the single-file IIFE: `@fontsource-variable/inter` (OFL, license-policy allowlisted) with `assetsInlineLimit` raised in `vite.widget.config.mts` so the woff2 inlines as data-URI (opaque-origin iframe — no cross-origin fetches; air-gap safe). `pnpm --filter widget build:widget` is the smoke gate (dist-widget must stay app.js + favicon only).
- SVG presentation attributes don't support `var()` — use `style={{ stroke: "var(--widget-…)" }}` (the BUG-03 pins follow).

## Gotchas

- The widget reads the repo-root `.env` (marker-walk via `loadRootEnv()`; cwd-adjacent fallback in packaged layouts — OPS-05 lineage). `WIDGET_API_KEY` is required (Zod-validated, min 1 char).
- helmet is deliberately loosened (CSP/frameguard/COOP/CORP off) so the widget can be embedded in iframes on external sites — don't "harden" it back.
- E2E (`pnpm test:e2e`) boots the widget with plain `tsx src/index.ts` (not `tsx watch` — it stalls on CI) and requires the Enterprise license JWT in the root `.env` plus a matching `api_keys` row (seeded by `e2e/globalSetup.ts`).
- `src/widget/` uses Preact hooks (`useWidgetChat`, `useWidgetConfig`, `useTriggers`) — same SSE event contract as the frontend (`token`/`status`/`citations`/`done`/`error`).
