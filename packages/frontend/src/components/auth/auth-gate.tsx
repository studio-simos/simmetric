// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { AppShell } from "@/components/layout/app-shell";
import { ForcePasswordChange } from "@/components/auth/force-password-change";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useMounted } from "@/hooks/use-mounted";
import { useToken, useTokenHydrated } from "@/hooks/use-token";
import { ApiError } from "@/lib/api";
import { resolveAuthPhase, routeFromPathname } from "@/lib/auth-state";
import { clearToken, hydrateToken } from "@/lib/auth-token";
import { useMe } from "@/queries/use-auth";
import { useSystemIsInitialized } from "@/queries/use-auth-lifecycle";

function AuthSkeleton({ label }: { label: string }) {
  return (
    <div
      className="flex min-h-full w-full items-center justify-center bg-background"
      aria-label={label}
      role="status"
    >
      <div className="flex flex-col items-center gap-3">
        <Skeleton className="h-8 w-48 rounded-md" />
        <Skeleton className="h-4 w-32 rounded-md" />
      </div>
    </div>
  );
}

/**
 * Public/auth phases share the constrained `h-dvh overflow-hidden` root with
 * the app shell: this wrapper is their scroll owner so a tall setup wizard or
 * auth error screen is reachable instead of clipped.
 */
function PublicScroll({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">{children}</div>;
}

/**
 * Client-side auth gate. The JWT lives in localStorage, so it is unknowable
 * during SSR: everything renders as a skeleton until `useMounted` flips.
 *
 * In the desktop shell the token also has an origin-independent keyring copy
 * (G-265-1). `hydrateToken()` restores it before the gate settles, and the gate
 * treats "mounted AND hydrated" as readiness so it never renders the login page
 * while a desktop restore is still in flight. Outside the shell `hydrated` is
 * immediately true, so the web build's first paint is unchanged.
 *
 * The SidebarProvider sits OUTSIDE the phase switch: route transitions (logout
 * included) must never leave a lingering `SidebarTrigger` without its context.
 */
export function AuthGate() {
  return (
    <SidebarProvider className="min-h-0 flex-1">
      <AuthGateContent />
    </SidebarProvider>
  );
}

function AuthGateContent() {
  const { t } = useTranslation();
  const mounted = useMounted();
  const hydrated = useTokenHydrated();
  const token = useToken();
  // Readiness: the client owns the render AND any desktop keyring restore has
  // resolved. A false `ready` keeps every downstream decision on "loading".
  const ready = mounted && hydrated;
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const meQuery = useMe(ready && token !== null);
  // Public: the wizard decision is server-derived and must be known before the
  // gate renders a terminal surface on /login or /setup.
  const setupQuery = useSystemIsInitialized(ready);

  // Desktop shell (G-265-1): restore the keyring-backed JWT before the gate can
  // settle on /login. On the web path this resolves immediately.
  useEffect(() => {
    void hydrateToken();
  }, []);

  const meStatus = meQuery.isLoading
    ? "pending"
    : meQuery.isError
      ? "error"
      : meQuery.isSuccess
        ? "success"
        : "pending";

  const phase = resolveAuthPhase({
    mounted: ready,
    hasToken: token !== null,
    route: routeFromPathname(pathname),
    setupWizardMode: setupQuery.data?.setupWizardMode,
    isInitializedError: setupQuery.isError,
    meStatus,
    meErrorStatus: meQuery.error instanceof ApiError ? meQuery.error.status : undefined,
  });

  useEffect(() => {
    if (phase === "setup" && pathname !== "/setup") {
      void navigate({ to: "/setup", replace: true });
    } else if (phase === "login" && pathname !== "/login") {
      void navigate({ to: "/login", replace: true });
    } else if (phase === "redirect-home") {
      void navigate({ to: "/", replace: true });
    } else if (phase === "expired") {
      // Drop the token AND the cached server state: otherwise the next user
      // in this tab could see the previous user's cached queries.
      clearToken();
      queryClient.clear();
      void navigate({ to: "/login", replace: true });
    }
  }, [phase, pathname, navigate, queryClient]);

  if (phase === "app" && meQuery.data?.mustChangePassword) {
    // The server rejects every other authenticated path until the rotation is
    // done (403 password_rotation_required), so the shell must not mount: its
    // queries would all fail. This screen is the only way forward.
    return (
      <PublicScroll>
        <ForcePasswordChange username={meQuery.data.username} />
      </PublicScroll>
    );
  }

  if (phase === "app") {
    return (
      <AppShell>
        <Outlet />
      </AppShell>
    );
  }

  // Both public lifecycle surfaces render their own page. They are never
  // redirected to /login: /register and /reset-password are token-less by
  // design, and /setup is reachable while the wizard is active.
  if (phase === "setup" || phase === "public") {
    return (
      <PublicScroll>
        <Outlet />
      </PublicScroll>
    );
  }

  if (phase === "login") {
    return (
      <PublicScroll>
        {pathname === "/login" ? <Outlet /> : <AuthSkeleton label={t("common.loading")} />}
      </PublicScroll>
    );
  }

  if (phase === "error") {
    return (
      <PublicScroll>
        <div className="flex min-h-full w-full flex-col items-center justify-center gap-4 bg-background px-4 text-center">
          <p className="text-sm text-muted-foreground">{t("auth.error")}</p>
          <Button onClick={() => void meQuery.refetch()}>{t("common.retry")}</Button>
        </div>
      </PublicScroll>
    );
  }

  return (
    <PublicScroll>
      <AuthSkeleton label={t("common.loading")} />
    </PublicScroll>
  );
}
