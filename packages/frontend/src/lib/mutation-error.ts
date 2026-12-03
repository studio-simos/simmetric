// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { i18n } from "@/i18n";

import { ApiError } from "@/lib/api";

/**
 * The fallback `errorFromBody` mints when the server sent no prose: the status
 * is the only thing left, so showing the raw English string helps nobody.
 */
const SYNTHETIC_UPLOAD_FAILED = /^Upload failed \(\d+\)$/;

/**
 * A mutation's user-facing failure text: the server's own prose when it
 * answered (`ApiError`), the localized message for codes the client itself
 * attaches otherwise. A network failure, an unparseable 2xx body, or a
 * client-synthesized code must never leak engine text or machine codes into a
 * toast — and a server `upload_failed` with genuine prose still wins.
 */
export function mutationErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") {
      return i18n.t("knowledge.uploadErrors.network_error");
    }
    if (error.code === "invalid_response") {
      return i18n.t("knowledge.uploadErrors.invalid_response");
    }
    if (error.code === "upload_failed" && SYNTHETIC_UPLOAD_FAILED.test(error.message)) {
      return i18n.t("knowledge.uploadErrors.upload_failed");
    }
    return error.message;
  }
  return i18n.t("common.error");
}
