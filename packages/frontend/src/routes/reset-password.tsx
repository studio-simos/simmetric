// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";

import { ResetPasswordForm } from "@/components/auth/reset-password-form";

export const Route = createFileRoute("/reset-password")({
  // The reset link carries a single-use credential in `?token=`. Mount-time
  // scrubbing removes it from the address bar, but the document's initial
  // subresource requests are already in flight by then: `no-referrer` is what
  // keeps the token out of their Referer (nginx logs `$http_referer`).
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  validateSearch: (search: Record<string, unknown>): { token?: string | undefined } => ({
    token: typeof search["token"] === "string" ? search["token"] : undefined,
  }),
  component: ResetPasswordRoute,
});

function ResetPasswordRoute() {
  const { token } = Route.useSearch();
  return <ResetPasswordForm token={token} />;
}
