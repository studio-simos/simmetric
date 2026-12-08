// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { ImagesPage } from "@/components/images/images-page";
import { Skeleton } from "@/components/ui/skeleton";
import { pageMeta } from "@/lib/page-meta";
import { useMe } from "@/queries/use-auth";
import { useLicenseFeature } from "@/queries/use-license-feature";

export const Route = createFileRoute("/images")({
  head: () => pageMeta("image.gallery.title", "image.gallery.description"),
  component: ImagesRoute,
});

/**
 * Phase 264 (IMG-03, D-08/D-24) — the `/images` route gate.
 *
 * Redirect only on a POSITIVE answer: a known permission set without
 * `image:generate`, or a licence flag that is explicitly `false`. A loading or
 * failed read (`permissions` undefined, feature `null`) renders the page and
 * lets the server enforce its own gate — an unknown answer never bounces a
 * user whose session is fine.
 */
function ImagesRoute() {
  const { t } = useTranslation();
  const meQuery = useMe();
  const featureQuery = useLicenseFeature("image_generation");

  if (meQuery.isLoading || featureQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="p-6">
        <Skeleton className="h-8 w-40" />
      </div>
    );
  }

  const permissions = meQuery.data?.permissions;
  if (Array.isArray(permissions) && !permissions.includes("image:generate")) {
    return <Navigate to="/" replace />;
  }
  if (featureQuery.data === false) {
    return <Navigate to="/" replace />;
  }

  return <ImagesPage />;
}
