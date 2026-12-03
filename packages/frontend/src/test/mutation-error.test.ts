// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { i18n } from "@/i18n";
import { ApiError } from "@/lib/api";
import { mutationErrorMessage } from "@/lib/mutation-error";

describe("mutationErrorMessage", () => {
  it("prefers the server message for an ApiError", () => {
    expect(mutationErrorMessage(new ApiError(400, "forbidden", undefined, "forbidden"))).toBe(
      "forbidden",
    );
  });

  it("localizes a network error", () => {
    expect(mutationErrorMessage(new ApiError(0, "Network error", undefined, "network_error"))).toBe(
      i18n.t("knowledge.uploadErrors.network_error"),
    );
  });

  it("localizes a client-synthesized invalid_response code", () => {
    expect(
      mutationErrorMessage(new ApiError(200, "invalid_response", undefined, "invalid_response")),
    ).toBe(i18n.t("knowledge.uploadErrors.invalid_response"));
  });

  it("keeps server prose when the upload carried a message", () => {
    expect(
      mutationErrorMessage(new ApiError(413, "Quota superata", undefined, "upload_failed")),
    ).toBe("Quota superata");
  });

  it("localizes the synthetic upload_failed fallback", () => {
    expect(
      mutationErrorMessage(new ApiError(500, "Upload failed (500)", undefined, "upload_failed")),
    ).toBe(i18n.t("knowledge.uploadErrors.upload_failed"));
  });

  it("falls back to the localized generic message for anything else", () => {
    expect(mutationErrorMessage(new TypeError("Failed to fetch"))).toBe(i18n.t("common.error"));
    expect(mutationErrorMessage(new SyntaxError("Unexpected end of JSON input"))).toBe(
      i18n.t("common.error"),
    );
    expect(mutationErrorMessage("boom")).toBe(i18n.t("common.error"));
  });
});
