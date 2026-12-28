<!-- generated-by: gsd-doc-writer -->
# Frontend architecture overview

`@simmetric-chat/frontend` is the server-rendered React application in `packages/frontend`. It uses TanStack Start and Router for SSR and file-based routing, TanStack Query for server state, React hooks and context for ephemeral UI state, and two persisted Zustand stores for a limited set of browser-local preferences. The Express API, collector, and widget service remain separate packages.

This guide explains where to put new code and how the main modules depend on one another. For package conventions and commands, also read [`packages/frontend/AGENTS.md`](../../packages/frontend/AGENTS.md).

## Runtime at a glance

| Area | Implementation | Practical consequence |
| --- | --- | --- |
| UI | React 19, ESM, strict TypeScript | Use `@/*` imports and account for `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. |
| SSR and routing | TanStack Start, TanStack Router, `src/server.ts` | Every render can run on the server; browser-only reads must be deferred or given a stable server snapshot. |
| Server state | TanStack Query 5 | REST reads and writes belong in `src/queries/`, not in a persisted store. |
| Streaming | `@microsoft/fetch-event-source` | Chat generation is SSE, not a long-running query. A reducer and a query-cache bridge translate frames into UI state. |
| Styling | Tailwind CSS 4, Radix-based `src/components/ui/` primitives, Lucide icons | Reuse primitives and theme variables; `components.json` records the shadcn-style aliases. |
| Build | Vite 8, Rolldown, React Compiler, Nitro `node-server` | Production output is `.output/`, with the server at `.output/server/index.mjs` and browser assets under `.output/public/`. |
| Shared contracts | `@simmetric-chat/shared` source aliases | The frontend consumes shared TypeScript source directly; a shared build is not needed for the frontend dev server. |
| Client normalizers | Generated Rust/WASM core through `@wasm-core` | Chat and DLP-related normalizers have no TypeScript fallback; surface WASM load failures explicitly. |

The main request paths are:

```text
HTML request
  → src/server.ts
  → TanStack Start
  → src/router.tsx (new QueryClient for this router/request)
  → src/routeTree.gen.ts
  → src/routes/__root.tsx
  → AuthGate → AppShell → the matched route

Browser REST call
  → component
  → src/queries/use-*.ts
  → src/lib/api.ts
  → `${VITE_API_BASE ?? "/api"}`

Chat answer
  → ChatView
  → useSendChatMessage
  → useChatStream
  → fetchEventSource
  → reduceStreamEvent
  → TanStack Query message cache
```

## Dependency direction and module boundaries

The prevailing dependency direction is:

```text
routes ───────→ components ───────→ queries ───────→ lib/api
   │                │                  │                 │
   │                └──────→ hooks ────┴──────→ lib utilities/types/normalizers
   │                               │                 ↑
   └──────→ route metadata         └──────→ external-store adapters
                                                     │
src/lib/chat-store.ts and settings-store.ts ────────┘
        (browser-persisted local state, not the REST data layer)
```

This is a design boundary, not a blanket rule that every route must be a one-line wrapper. `__root.tsx`, the settings layout, and the plugin catch-all intentionally contain composition logic tied to the URL or application shell. Most feature routes, however, only declare metadata and render a domain page component.

Follow these placement rules:

- Put URL params, search validation, redirects, loaders, and route metadata in `src/routes/`.
- Put rendering and feature composition in the matching `src/components/<domain>/` directory.
- Put REST query/mutation definitions, cache updates, and invalidation in `src/queries/`.
- Put transport, normalization, pure state transitions, storage adapters, and shared types in `src/lib/`.
- Put reusable React lifecycle logic in `src/hooks/`; keep feature-specific hooks beside the feature when they have no broader consumer, as in `components/chat/use-chat-attachment.ts`.
- Do not import `server/**` or `server-only` from client code. Vite's import protection makes this a build error.
- Do not edit `src/routeTree.gen.ts`; the TanStack Router plugin generates it.

## Routes and application shell

TanStack Start uses file-based routes under `src/routes/`. The local [routing guide](../../packages/frontend/src/routes/README.md) covers the filename syntax. The important entries are:

| File or family | URL responsibility | Main collaborators |
| --- | --- | --- |
| `__root.tsx` | HTML shell, head assets, error/404 boundaries, providers, store hydration, plugin-manifest bootstrap | QueryClient, i18n, `AuthGate`, `BrandingBootstrap`, tooltip and toast providers |
| `index.tsx`, `chat.$threadId.tsx`, `chats.tsx` | New chat, existing thread, chat overview | `ChatView`, `ChatsOverviewPage`, chat queries |
| `model.tsx`, `model-compare.tsx` | Model selection and comparison | Chat/model components, model and provider queries |
| `workspaces*`, `documents*`, `uploads.tsx`, `knowledge-base.tsx` | Workspace, document, and ingestion surfaces | `components/knowledge/`, workspace/document/upload queries |
| `archives*`, `synthesis*` | Archives, pages, OCR, and synthesis runs | Knowledge components, archive/OCR/synthesis queries |
| `settings.tsx`, `settings.index.tsx`, `settings.$section.tsx` | Settings layout, static panels, and plugin-hosted panels | `settings-sections.ts`, `SettingsSectionBody`, plugin manifest |
| `strumenti.index.tsx`, `strumenti.$tool.tsx` | Tools catalog and redirects to implemented tools | `lib/tools.ts`, permissions, license tier, `admin.nav` plugin entries |
| `mcp-*`, `skills*`, `widgets*`, `plugin.tsx` | MCP, skills, widget administration, and managed-plugin administration | Their same-named component and query modules |
| `analytics.tsx` | Analytics surface | `components/analytics/`, analytics and widget-analytics queries |
| `login.tsx`, `register.tsx`, `reset-password.tsx`, `setup.tsx` | Public authentication and first-run lifecycle | `components/auth/`, auth and auth-lifecycle queries |
| `$.tsx` | Catch-all host for manifest-declared `app.route` plugin pages | `usePluginManifest`, `PluginFrontendEntry`, `NotFound` |
| `widget.tsx` | Backward-compatible redirect | Redirects `/widget` to `/widgets`; it is not the widget service |

### Authentication composition

`AuthGate` wraps the outlet rather than living in each route. It combines:

- the browser-local token exposed by `useToken()`;
- `useMe()` for the authenticated profile and permissions;
- `useSystemIsInitialized()` for first-run setup;
- the pure route/phase decisions in `lib/auth-state.ts`.

The token is unavailable during SSR, so the unauthenticated/unknown state renders a stable skeleton until mount. In the authenticated phase, `AppShell` supplies `AppSidebar` and `SidebarInset`, then renders the route's `<Outlet />`. Forced password rotation replaces the shell so unrelated authenticated queries do not fire against an API that would reject them.

A typical route-to-component composition is the existing chat overview:

```tsx
export const Route = createFileRoute("/chats")({
  head: () => pageMeta("routeMeta.chats.title", "routeMeta.chats.description"),
  component: ChatsRoute,
});

function ChatsRoute() {
  return <ChatsOverviewPage />;
}
```

Add feature behavior to `ChatsOverviewPage`-style domain components, not to the generated route tree.

## Components

`src/components/` is organized by product domain rather than by component kind:

| Directory | What belongs there |
| --- | --- |
| `ui/` | Reusable Radix/shadcn-style primitives and their local contexts: sidebar, forms, dialogs, tables, charts, inputs, and display primitives. Keep API-specific policy out of this layer. |
| `layout/` | Authenticated shell and shared page chrome: `AppShell`, breadcrumbs, page actions, form-page layout, branding bootstrap. |
| `auth/` | Login, registration, reset, setup, forced password change, and the root `AuthGate`. |
| `chat/` | Chat pages, composer, messages, markdown, model selection, citations, console panels, attachments, and `AppSidebar`. Despite its directory name, `app-sidebar.tsx` is the application-wide authenticated sidebar. |
| `knowledge/` | Workspaces, projects, documents, uploads, archives, OCR, and synthesis pages and dialogs. |
| `settings/` | The settings navigation, section dispatcher, and individual panels. `settings-section-body.tsx` maps static slugs to panels or plugin hosts. |
| `mcp/`, `marketplace/`, `skills/` | MCP connections, MCP marketplace, and custom-skill management. |
| `widgets/` | Widget list/forms, embed UI, tabs, and workspace assignment. |
| `analytics/`, `model-compare/` | Analytics tabs/charts and side-by-side model comparison. |
| `plugin/` | The runtime renderer for one manifest-declared frontend module. |
| `plugins/` | The managed-plugin administration page and license dialog. This is separate from `plugin/`; the similar names are intentional but not interchangeable. |

Prefer a page-level component that coordinates queries and a few focused child components over a route that accumulates panel, transport, and rendering logic. Pure transformations should move to `lib/` so they can be tested without a DOM.

## Server state: TanStack Query

### The standard REST path

A normal endpoint crosses these modules:

1. `src/lib/api.ts` adds the bearer token and JSON headers, performs the request, clears the token on a 401, and converts failures to `ApiError`.
2. A hook in `src/queries/` chooses a key from `src/lib/query-keys.ts`, declares `enabled`/staleness behavior, and calls the API helper.
3. A `src/lib/*-normalize.ts` module converts `unknown` wire data into the UI shape. Chat list/message reads instead use the generated WASM normalizers through `lib/wasm-normalizers.ts`.
4. Components consume the typed query result and render loading, error, empty, license, and permission states distinctly.
5. Mutations update or invalidate the corresponding keys. A successful write is not a replacement for invalidating affected reads.

`ApiError` exposes `status`, `code`, `details`, and `requestId`. The client accepts the canonical server error envelope and the remaining legacy prose error body. Preserve the distinction between an empty successful outcome, malformed data, and HTTP outcomes such as 402, 403, and 409.

### Query client lifetime and defaults

`createQueryClient()` is called by `getRouter()`, not stored in a module singleton. This prevents one SSR request from sharing cached user data with another. The root route obtains the client from router context and installs `QueryClientProvider`.

Defaults in `lib/query-client.ts` are:

- query `staleTime`: 30 seconds;
- refetch on window focus: enabled;
- one retry for transient query failures;
- no retry for 401, 403, 429, or `wasm-load-failed`;
- no mutation retries;
- on an `ApiError` 401 from either cache, clear the token and the entire query cache.

Individual hooks can narrow the policy. For example, `useMe()` uses a five-minute stale time, while chat and message lists use ten seconds.

### Query keys and normalization

`queryKeys` is the central cache registry. Add a key there before adding a query, include every scope input that changes the response (workspace, chat, pagination window, filter, and so on), and expose prefix keys when one invalidation must cover a family.

Normalization belongs at the query boundary. `useWorkspaces()` is a useful example: one cached raw response supports both the lightweight sidebar shape and the detailed administration shape through different `select` normalizers. This avoids duplicate requests and keeps unreadable data distinct from an empty list.

An existing composition in `ChatView` shows how scope flows between hooks:

```tsx
const workspacesQuery = useWorkspaces();
const { workspaceId } = useCurrentWorkspace(workspacesQuery.data);
const chatsQuery = useChats(workspaceId);
const messagesQuery = useChatMessages(
  workspaceId,
  chat && threadId ? threadId : null,
);
```

The query hooks own token gating. Do not replace `hasToken()` with an import-time `localStorage` read.

## Hooks and client-only state

Use the lightest state mechanism that matches the data's lifetime:

| State kind | Current mechanism | Examples |
| --- | --- | --- |
| Remote REST state | TanStack Query | Workspaces, chats, providers, settings, users, widgets |
| Active SSE run | `useChatStream` refs plus React state; pure reducer in `lib/chat-stream.ts` | Streamed content, thinking, plan, citations, terminal metadata |
| Shared browser-only scalar/registry | Framework-free external store plus `useSyncExternalStore` | `useToken`, `useCurrentWorkspace`, `usePluginManifest` |
| Persisted UI preference | Zustand `persist` store | Theme, font size, enter-to-send, chat sort order |
| Component/tree UI state | React state or colocated context | Console open/tab state, sidebar state, chat drag state, form field context |
| Pure derived value | Function in `lib/` | Stream event reduction, workspace resolution, settings/plugin merges |

`src/hooks/` contains cross-feature adapters and reusable behavior. Feature-owned hooks may remain beside components. In particular, `use-current-workspace.ts` does not own the workspace list: `useWorkspaces()` fetches it, while the external store in `workspace-selection.ts` stores only the selected id under `lastWorkspaceId` and resolves it against the available rows.

### The two Zustand stores

There is no `src/stores/` directory.

| Store | Storage key | Current role |
| --- | --- | --- |
| `src/lib/chat-store.ts` (`useChatStore`) | `simmetric-chat` | Persisted theme, profile/preferences, chat sort order, and older local thread/folder/message operations. Current server-backed chat reads and writes use `src/queries/`; do not add remote chat state here. |
| `src/lib/settings-store.ts` (`useSettingsStore`) | `simmetric-settings` | Legacy browser-persisted settings surface, rehydrated together with the chat store. Its defaults are not authoritative server configuration; server-managed settings belong in query hooks. |

Both stores use `skipHydration: true`. `hydrateChatStore()` rehydrates them after mount from the root component and then sets the chat store's `hydrated` flag. This avoids server/client markup divergence. The root also waits for rehydration before converging theme classes with the store, so a stored light theme is not overwritten by the default dark state.

For new UI state, prefer local React state/context or an SSR-safe external store. Do not introduce another persisted Zustand store merely to hold REST responses.

## Streaming chat architecture

Chat generation deliberately crosses the hook/query boundary instead of pretending SSE is a normal query:

1. `ChatView` resolves workspace, thread, model, skills, and attachments, then calls `useSendChatMessage()`.
2. `useSendChatMessage()` appends an optimistic user message for an existing chat and owns the bridge between the active stream and the TanStack message cache.
3. `useChatStream()` opens a POST to `${API_BASE}/workspaces/:workspaceId/chat/stream` with `fetchEventSource`, the JWT, JSON body, and an `AbortController`.
4. `buildStreamBody()` in `lib/chat-stream.ts` constructs the wire body. Optional and empty fields are different: an absent archive list leaves the server mirror unchanged, while `[]` explicitly detaches archives.
5. `reduceStreamEvent()` handles `token`, `chat`, `thinking`, `status`, `plan`, `citations`, `done`, and `error`. Unknown events and malformed frames leave the prior state unchanged.
6. Token and thinking frames update refs immediately but flush to React at most every 60 ms. Other events commit immediately. Errors are rethrown to stop the event-source library from retrying the POST.
7. `useSendChatMessage()` mirrors the stream into one assistant cache entry, replaces its temporary id with the server id on `done`, marks interrupted runs stopped, and invalidates the chat list after completion.
8. `ChatView` invalidates workspace token reads and the privacy-ledger prefix when streaming ends, whether the run completed, failed, or was stopped.

The message cache helpers in `lib/chat-messages-cache.ts` are part of this contract. Server pages arrive newest first; `flattenMessagePages()` presents them chronologically. Streaming writes collapse the loaded thread into one page while retaining the cursor for older unloaded history.

`stop()` aborts the browser stream first, then makes a best-effort POST to the server stop endpoint. Keep transport concerns in `useChatStream`, frame semantics in `lib/chat-stream`, and query-cache writes in `use-chat-messages.ts`; this separation is what makes each layer independently testable.

## Plugin frontend runtime

The frontend plugin system has two halves: a client manifest/registry and a build-time shared React runtime. Managed-plugin installation at `/plugin` is a separate administration surface; see [../PLUGINS.md](../PLUGINS.md) for that server lifecycle.

### Manifest and UI slots

The root route starts `ensureManifestFetched()` only when a token exists. The registry in `lib/plugin-manifest.ts` fetches `/enterprise/modules` through `apiGet`, validates the `frontend` block with the shared schema, and exposes one of three states:

- `unknown`: no token or the fetch is still pending;
- `absent`: no usable frontend manifest, including the expected Community response or a failed request/parse;
- `ready`: a validated manifest partitioned by slot.

`usePluginManifest()` subscribes with `useSyncExternalStore`. The server snapshot is always the same frozen `unknown` object, so Community and Enterprise produce identical SSR and first-client-render markup.

| Slot | Host |
| --- | --- |
| `app.route` | `routes/$.tsx` resolves the exact declared route path and renders the module. Static core routes outrank the catch-all and cannot be replaced by a manifest entry. |
| `settings.section` / `settings.subsection` | Settings routes and `SettingsSectionBody` resolve a plugin by `slotParent` or id and mount it in the existing settings shell. |
| `admin.nav` | `strumenti.index.tsx` merges plugin cards into the core-owned Sistema group. This is a navigation entry; it does not itself import a chunk. |

`PluginFrontendEntry` dynamically imports the manifest-provided same-origin `moduleUrl` with `@vite-ignore`, accepts a default or `Entry` component export, and caches the import and lazy component per URL. `Suspense` and an error boundary render nothing while loading or after failure. `markPluginEntryFailed()` removes the failed entry from every slot. Logout resets the manifest and clears failed module/component caches so a later session can retry.

The server filters the manifest by license and permissions. The manifest is a rendering hint, never the authorization boundary; plugin APIs must still enforce access on the server.

### Shared React facades

Plugin chunks must share the host's React instance. `vite/plugin-runtime.ts` emits exactly four stable, same-origin ESM facades from `src/plugin-runtime/`:

```text
/plugin-runtime/react.js
/plugin-runtime/jsx-runtime.js
/plugin-runtime/react-dom.js
/plugin-runtime/react-dom-client.js
```

The facades are chunks of the application's own Vite/Rolldown build and import its hashed React core. A plugin build externalizes React to these URLs rather than bundling a second reconciler. The React facade publishes the explicit public React 19 surface and `RUNTIME_VERSION`; the JSX, DOM, and DOM-client facades expose only their intended bindings.

In dev, Vite middleware rewrites those stable URLs to the TypeScript facade sources so dev and production both use the host's React graph. During build, the plugin demotes facade chunks from entry status before TanStack Start captures its manifest and asserts that exactly one React core and one JSX runtime core exist. The package build then runs `check-plugin-runtime.mjs` and `check-community-bundle.mjs`; the latter also verifies that the Community output does not contain moved plugin surfaces or hardcoded plugin-asset imports.

Do not replace this mechanism with independent Vite inputs or a second plugin bundle without preserving the single-React and build-order invariants.

## SSR, i18n, and styling constraints

These constraints affect nearly every frontend change:

- **No browser storage at import time.** `localStorage` does not exist on the server. Use an effect, an event handler, or an external store with a stable server snapshot.
- **Per-request QueryClient.** Never move `createQueryClient()` to a shared module-level client.
- **Request-scoped language.** `server.ts` resolves the effective language from the instance policy and `simmetric-language` cookie. The root route renders through a per-request i18n clone; the browser initializes from the already-rendered `<html lang>`. Do not mutate the shared i18n singleton during SSR.
- **Explicit language persistence only.** A deliberate header-menu selection writes the cookie and local storage. Policy realignment and `languageChanged` listeners must not manufacture a user choice.
- **CSP-safe boot.** `server.ts` creates a per-request nonce, and `router.tsx` passes it to Start. `lib/zod-jitless` must remain the first import in the router and server entries.
- **Base-path aware URLs.** `VITE_BASE_PATH` drives Vite `base` and `routerBasepath()`. Use `withBase()` for root-relative public assets instead of assuming deployment at `/`; the generated web manifest, the shell service worker and the static offline page are base-aware consumers too.
- **Strict locale parity.** Visible strings belong in all eight files under `src/i18n/locales/`. `i18n/resources.ts` is the bundled-language registry. Run the frontend i18n check after adding keys.
- **Reusable visual primitives.** Start with `components/ui/`, Tailwind theme variables, and the aliases in `components.json`. Do not introduce Prettier or Biome; the repo uses the root oxlint configuration (`.oxlintrc.json`).
- **Compiler does not relax hook rules.** Vite runs the React Compiler through Babel. Components still need valid hook dependencies and render behavior; compiler lint warnings are not a reason for unrelated cleanup.

## Configuration and local services

The frontend's real configuration lives in `packages/frontend/vite.config.ts`, `tsconfig.json`, `vitest.config.ts`, and `components.json`.

| Variable | Default | Used for |
| --- | --- | --- |
| `VITE_API_BASE` | `/api` | Browser API base and the CSP API-origin calculation. |
| `VITE_BACKEND_TARGET` | `http://localhost:3000` | Express target for dev/preview proxies. |
| `VITE_WIDGET_TARGET` | `http://localhost:3211` | Widget-service target for dev/preview proxies. |
| `VITE_BASE_PATH` | `/` | Vite asset base, router base path, generated web manifest, shell service worker and offline page; forwarded by both deploy composes as a build arg. |
| `VITE_SOURCE_CODE_URL` | Repository source URL in `vite.config.ts` | Build-time AGPL source-offer link for modified deployments. |

Dev and preview proxy more than `/api`: widget traffic, `/avatars`, `/branding`, and `/webstudio` have explicit targets. Widget-specific rules precede the generic `/api` rule so the SPA's `/widgets` administration routes stay on the app origin. During backend startup, only idempotent GET/HEAD connection refusals are retried, up to eight times at 500 ms intervals. Preview installs its proxy before Nitro because Nitro otherwise answers the request first.

Both dev and preview use port **5173** with `strictPort`. Nitro is enabled for build and preview, not `vite dev`. Production can be served either by `vite preview` or directly with `node .output/server/index.mjs`.

### WASM build dependency

`@wasm-core` resolves to generated `packages/wasm-core/pkg` glue, while `scripts/copy-wasm.mjs` copies only the `.wasm` binaries to `public/wasm/` for same-origin loading.

- `dev` uses `copy-wasm.mjs --if-present`, so the server can start without a WASM build; affected features report `wasm-load-failed`.
- `build` requires the binaries. Run `pnpm wasm:build` first when `packages/wasm-core/pkg` is absent or stale.
- The loader's result is cached for the page session and has no TypeScript fallback. Do not silently convert this into a successful empty result.

## Adding a server-backed feature

Use this sequence to keep the module boundaries intact:

1. **Define the wire contract.** Add shared Zod schemas/types in `packages/shared/src/schemas/` when the contract is shared. Do not redefine a shared schema locally.
2. **Add frontend types and normalization.** Create the domain's `lib/<feature>-types.ts` and `lib/<feature>-normalize.ts`, or extend the existing domain module. Accept `unknown` at the network boundary.
3. **Register cache keys.** Add scoped keys and invalidation prefixes to `lib/query-keys.ts`.
4. **Add query and mutation hooks.** Put them in `queries/use-<feature>.ts`; use `apiGet`/`apiPost`/`apiPut`/`apiPatch`/`apiDelete`, `hasToken()` gating, `ApiError`, and explicit invalidation. Use upload/download helpers where JSON is not the transport.
5. **Compose the UI.** Add a page or panel under the appropriate `components/<domain>/`; extract reusable lifecycle logic to a hook and pure transformations to `lib/`.
6. **Add or extend the route.** Use `createFileRoute`, typed params/search, and route metadata. Let the router regenerate `routeTree.gen.ts`.
7. **Handle real outcomes.** Render loading, empty, malformed/unreadable, permission, license, conflict, and generic error states according to the endpoint contract; do not collapse them into one empty state.
8. **Add all visible strings to all locales.** Include plural forms required by each locale.
9. **Test beside the source.** Add `*.test.ts` or `*.test.tsx` under `src/`. Prefer accessible role/name queries with Testing Library, and test normalizers/reducers as pure functions where possible.
10. **Run focused gates, then the repository checks.** At minimum run frontend typecheck, lint, unit tests, and i18n parity; run a production build when routing, SSR, aliases, WASM, or plugin runtime code changed.

## Commands and verification

Run these from the repository root:

| Goal | Command |
| --- | --- |
| Dev server on 5173 | `pnpm --filter @simmetric-chat/frontend dev` |
| Unit suite | `pnpm --filter @simmetric-chat/frontend test` |
| Watch mode | `pnpm --filter @simmetric-chat/frontend test:watch` |
| Type check | `pnpm --filter @simmetric-chat/frontend typecheck` |
| Lint | `pnpm --filter @simmetric-chat/frontend lint` |
| Locale parity | `pnpm --filter @simmetric-chat/frontend i18n:check` |
| Generate WASM when needed | `pnpm wasm:build` |
| Production build and bundle guards | `pnpm --filter @simmetric-chat/frontend build` |
| Serve the Nitro build directly | `pnpm --filter @simmetric-chat/frontend start` |

Vitest uses jsdom, globals, co-located `src/**/*.{test,spec}.{ts,tsx}` discovery, and `src/test/setup.ts` for jest-dom plus the Radix-required browser shims. It aliases shared source explicitly and inlines i18next/react-i18next so module reset tests can reinitialize their singletons.

For broader verification, see [../TESTING.md](../TESTING.md). For system-level package relationships, see [../ARCHITECTURE.md](../ARCHITECTURE.md); for the WASM contract, see [../WASM.md](../WASM.md).
