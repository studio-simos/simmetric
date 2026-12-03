// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/** An organisation's HTML snippet, as the server stores it (already sanitised). */
export interface HtmlSnippet {
  id: string;
  name: string;
  html: string;
  createdAt: string | null;
  updatedAt: string | null;
}

/** Mirrors the server's `htmlSnippetCreateSchema`. */
export const NAME_MAX = 100;
export const HTML_MAX = 20000;

export type NameProblem = "empty" | "tooLong";
export type HtmlProblem = "tooLong";

export interface SnippetInput {
  name: string;
  html: string;
}
