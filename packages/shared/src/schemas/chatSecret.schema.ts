// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

/**
 * Phase 281 (DLP-02, D-04/D-06) — local-chat secret reveal contract.
 *
 * One definition point for the numbered chat-secret placeholder wire format
 * and the strict reveal request/response plus revealable-token contracts.
 * Chat-secret placeholders are `[SECRET_N]` with N starting at 1 and at most
 * five digits — deliberately distinct from the document `[CLASS_N]` tokens
 * (DLP_ENTITY_CLASSES) so the two vaults never share a namespace. Handlers
 * validate with safeParse (repo convention); never re-declare these in a
 * consuming package.
 */

/** Placeholder token source: `[SECRET_N]`, N = 1..99999 (no leading zero). */
export const CHAT_SECRET_PLACEHOLDER_SOURCE = "\\[SECRET_[1-9][0-9]{0,4}\\]";

/** Anchored matcher for a complete chat-secret placeholder token. */
export const CHAT_SECRET_PLACEHOLDER_PATTERN = new RegExp(
  "^" + CHAT_SECRET_PLACEHOLDER_SOURCE + "$",
);

/** A single chat-secret placeholder token, e.g. `[SECRET_1]`. */
export const chatSecretPlaceholderSchema = z
  .string()
  .min(3)
  .max(20)
  .regex(CHAT_SECRET_PLACEHOLDER_PATTERN);

/**
 * D-06 — POST reveal request body. Strict: the body accepts ONLY the
 * requested placeholders — never a destination, permission, chatId,
 * messageId or plaintext field. Duplicate placeholders are rejected so a
 * caller cannot amplify a single reveal into repeated substitutions.
 */
export const chatSecretRevealRequestSchema = z
  .object({
    placeholders: z.array(chatSecretPlaceholderSchema).min(1).max(50),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.placeholders.forEach((placeholder, index) => {
      if (seen.has(placeholder)) {
        ctx.addIssue({
          code: "custom",
          path: ["placeholders", index],
          message: "Duplicate placeholders are not allowed",
        });
      }
      seen.add(placeholder);
    });
  });

export type ChatSecretRevealRequest = z.infer<
  typeof chatSecretRevealRequestSchema
>;

/** D-06 — reveal response: only the requested placeholder/value pairs. */
export const chatSecretRevealResponseSchema = z
  .object({
    values: z
      .array(
        z
          .object({
            placeholder: chatSecretPlaceholderSchema,
            value: z.string(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

export type ChatSecretRevealResponse = z.infer<
  typeof chatSecretRevealResponseSchema
>;

/** D-10 — response-only revealable token (no value, no ciphertext). */
export const chatRevealableSecretSchema = z
  .object({
    placeholder: chatSecretPlaceholderSchema,
    patternType: z.string().min(1).max(64),
  })
  .strict();

export type ChatRevealableSecret = z.infer<typeof chatRevealableSecretSchema>;
