// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, useMemo, type ReactNode } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";

import { createRequestI18n, i18n } from "@/i18n";
import geistCss from "@fontsource-variable/geist?url";
import geistMonoCss from "@fontsource-variable/geist-mono?url";
import appCss from "../styles.css?url";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { AuthGate } from "@/components/auth/auth-gate";
import { BrandingBootstrap } from "@/components/layout/branding-bootstrap";
import { NotFound } from "@/components/not-found";
import { PwaUpdateBanner } from "@/components/pwa/pwa-update-banner";
import { useResolvedTheme } from "@/hooks/use-appearance";
import { useToken } from "@/hooks/use-token";
import { exposeAppVersion } from "@/lib/app-version";
import { withBase } from "@/lib/base-path";
import { registerShellWorker } from "@/lib/shell-worker";
import { hydrateChatStore, useChatStore } from "@/lib/chat-store";
import { ensureManifestFetched, resetManifest } from "@/lib/plugin-manifest";
import {
  THEME_BOOT_SCRIPT,
  applyAccentColor,
  applyUiFontScale,
  readStoredAppearance,
} from "@/lib/appearance";
import { resolveUiLanguage } from "@/lib/ui-language";

/**
 * The route-level 404 keeps the `fullPage` markup: `notFoundComponent` is a
 * props-less component type, so `NotFound`'s optional `fullPage` prop is bound
 * here instead of relying on the root's call signature.
 */
function NotFoundComponent(): ReactNode {
  return <NotFound />;
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  // Production React does not rethrow boundary-caught errors to `window.onerror`,
  // so the console is the only place they reach: a boundary that swallows the
  // trace would leave nothing to debug with.
  useEffect(() => {
    console.error("[nova] error boundary:", error);
  }, [error]);

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold text-foreground">{t("common.error.title")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("common.error.description")}</p>
        <button
          onClick={() => {
            router.invalidate();
            reset();
          }}
          className="mt-6 inline-flex items-center justify-center rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
        >
          {t("common.retry")}
        </button>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
  i18nLanguage: string;
}>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
    ],
    links: [
      // Fonts ride with the bundle: Fontsource ships the woff2, Vite emits
      // same-origin hashed assets, so no request leaves the machine at runtime.
      { rel: "stylesheet", href: geistCss },
      { rel: "stylesheet", href: geistMonoCss },
      { rel: "stylesheet", href: appCss },
      // The icon set is the brand's: the tab, the installable app and the
      // in-app logo all read from these files.
      { rel: "icon", href: withBase(import.meta.env.BASE_URL, "/favicon.ico"), sizes: "48x48" },
      {
        rel: "icon",
        href: withBase(import.meta.env.BASE_URL, "/favicon.svg"),
        type: "image/svg+xml",
      },
      {
        rel: "icon",
        href: withBase(import.meta.env.BASE_URL, "/favicon-96x96.png"),
        type: "image/png",
        sizes: "96x96",
      },
      {
        rel: "apple-touch-icon",
        href: withBase(import.meta.env.BASE_URL, "/apple-touch-icon.png"),
        sizes: "180x180",
      },
      { rel: "manifest", href: withBase(import.meta.env.BASE_URL, "/manifest.webmanifest") },
    ],
    // Phase 256 (THEME-01, D-14): paint the stored theme before React runs.
    // `head().scripts` gets the request's CSP nonce from `HeadContent`, so the
    // inline script never violates `script-src 'nonce-…'`.
    scripts: [{ children: THEME_BOOT_SCRIPT }],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  const { i18nLanguage } = Route.useRouteContext();
  // Subscribes to the client singleton so an explicit language change updates
  // <html lang> without a reload. On the server the request language wins.
  const { i18n: activeI18n } = useTranslation();
  const lang =
    typeof window === "undefined"
      ? i18nLanguage
      : resolveUiLanguage(activeI18n.resolvedLanguage ?? activeI18n.language);

  // Phase 256 (D-02): the SSR tree renders through a per-request clone (shared
  // resource store, own language) so concurrent requests never see each other's
  // translations. The client uses the singleton, initialised from <html lang>.
  const instance = useMemo(
    () => (typeof window === "undefined" ? createRequestI18n(i18nLanguage) : i18n),
    [i18nLanguage],
  );

  return (
    <html lang={lang} className="dark" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <I18nextProvider i18n={instance}>{children}</I18nextProvider>
        <Scripts />
      </body>
    </html>
  );
}

/**
 * D-09 — start the optional manifest fetch only once a token exists.
 *
 * `getToken()` returns `null` during SSR and on the first client render, so the
 * request starts after hydration: the server HTML cannot differ between a
 * Community and an Enterprise installation. Logging out (token back to `null`)
 * returns the registry to `unknown`, dropping the fetched entries.
 *
 * No provider, no `Suspense`, no loading UI: absence is the only waiting state.
 */
export function usePluginManifestBootstrap(): void {
  const token = useToken();

  useEffect(() => {
    if (token === null) {
      resetManifest();
      return;
    }
    void ensureManifestFetched();
  }, [token]);
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const resolvedTheme = useResolvedTheme();
  const hydrated = useChatStore((s) => s.hydrated);
  const fontSize = useChatStore((s) => s.preferences.fontSize);

  // D-09: token-gated manifest bootstrap, beside the mount effects.
  usePluginManifestBootstrap();

  useEffect(() => {
    // Phase 256 (D-03): the language arrives from the server-rendered document
    // and the router context; the client no longer re-applies a stored choice
    // after mount (that was the Italian-first-paint mechanism this phase removes).
    void hydrateChatStore();
  }, []);

  // UI-03: the build-time constant becomes `window.__APP_VERSION__` on the
  // client. Deliberately not a rendered chip, badge or footer entry — this
  // phase exposes the global, it does not invent a version surface.
  useEffect(() => {
    exposeAppVersion();
  }, []);

  // PWA-01: register the generated shell worker under the app base. The module
  // refuses to register in `vite dev` — a dev-scoped worker outlives the dev
  // server and serves stale assets into the next session (RESEARCH Pitfall 6).
  useEffect(() => {
    void registerShellWorker(import.meta.env.BASE_URL);
  }, []);

  // The two app-wide knobs from Aspetto that are not React state: the chrome
  // scale and the accent colour are read once on mount and then written
  // straight onto the document by the controls themselves.
  useEffect(() => {
    const stored = readStoredAppearance();
    applyUiFontScale(stored.fontScale);
    if (stored.accent !== null) applyAccentColor(stored.accent);
  }, []);

  useEffect(() => {
    // Phase 256 (Pitfall 2): before `hydrateChatStore()` resolves, the store
    // still reports its `dark` default, so applying classes here would overwrite
    // what the inline boot script already painted (e.g. a stored `light` would
    // flash dark). Wait for rehydration, then converge with the store.
    if (!hydrated) return;
    const html = document.documentElement;
    // The hacker palette is a dark theme: `.dark` stays on, `.theme-hacker`
    // repoints the variables on top of it.
    html.classList.toggle("dark", resolvedTheme !== "light");
    html.classList.toggle("theme-hacker", resolvedTheme === "hacker");
  }, [resolvedTheme, hydrated]);

  useEffect(() => {
    document.documentElement.dataset["fontSize"] = fontSize;
  }, [fontSize]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrandingBootstrap />
      <TooltipProvider delayDuration={300}>
        {/* PWA-03: mounted once in the app shell so the update prompt is
            visible on every route; it renders only for a waiting worker.
            It participates in layout BEFORE the full-height chrome — a
            sibling after AuthGate would land below the 100dvh fold. */}
        <div className="flex h-dvh flex-col overflow-hidden">
          <PwaUpdateBanner />
          <AuthGate />
        </div>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
