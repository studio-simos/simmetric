// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE, NOTICE and LICENSE-COMMERCIAL.md at the repository root for full terms.

import { z } from "zod";

// ===== Phase 280 (DLP-01, D-01/D-14) — Selectable DLP analysis model =====

/**
 * Body / stored setting for the global `DLP_MODEL` key (D-01, D-14).
 *
 * The wire shape is a strict object:
 *  - the automatic sentinel `{ providerId: "", model: "", allowCloud: false }`
 *    means "automatic — local Ollama" (persisted as the empty string "");
 *  - an explicit selection carries both identifiers (`providerId` and `model`)
 *    plus the admin's cloud opt-in flag.
 *
 * `strictObject` rejects unknown keys (including `organizationId`) instead of
 * silently stripping them, so the dedicated admin route answers 400.
 */
export const dlpModelSettingSchema = z
  .strictObject({
    providerId: z.string(),
    model: z.string(),
    allowCloud: z.boolean(),
  })
  .superRefine((value, ctx) => {
    const isAuto = value.providerId === "" && value.model === "";
    if (isAuto) {
      if (value.allowCloud) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["allowCloud"],
          message: "allowCloud must be false for the automatic DLP model",
        });
      }
      return;
    }
    if (value.providerId.length === 0 || value.model.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [value.providerId.length === 0 ? "providerId" : "model"],
        message: "providerId and model must both be set or both be empty",
      });
    }
  });

export type DlpModelSetting = z.infer<typeof dlpModelSettingSchema>;

export const dlpModelTargetSchema = z.strictObject({
  providerId: z.string().min(1),
  model: z.string().min(1),
  cloud: z.boolean(),
});

export type DlpModelTarget = z.infer<typeof dlpModelTargetSchema>;

export const dlpModelOptionSchema = z.strictObject({
  providerId: z.string().min(1),
  providerName: z.string(),
  providerType: z.string(),
  model: z.string().min(1),
  displayName: z.string().nullable(),
  cloud: z.boolean(),
});

export type DlpModelOption = z.infer<typeof dlpModelOptionSchema>;

export const dlpModelEchoSchema = z.strictObject({
  setting: dlpModelSettingSchema,
  resolved: dlpModelTargetSchema.nullable(),
  egressBlocked: z.boolean(),
});

export type DlpModelEcho = z.infer<typeof dlpModelEchoSchema>;

export const dlpModelStateSchema = z.strictObject({
  setting: dlpModelSettingSchema,
  resolved: dlpModelTargetSchema.nullable(),
  egressBlocked: z.boolean(),
  models: z.array(dlpModelOptionSchema),
});

export type DlpModelState = z.infer<typeof dlpModelStateSchema>;
