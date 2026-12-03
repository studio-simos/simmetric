// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  HTML_MAX,
  NAME_MAX,
  type HtmlProblem,
  type HtmlSnippet,
  type NameProblem,
} from "./html-snippet-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asTimestamp(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  return Number.isNaN(Date.parse(text)) ? null : text;
}

export function normalizeHtmlSnippet(raw: unknown): HtmlSnippet | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  if (!id) return null;
  return {
    id,
    name: asString(record["name"]) ?? id,
    html: typeof record["html"] === "string" ? record["html"] : "",
    createdAt: asTimestamp(record["createdAt"]),
    updatedAt: asTimestamp(record["updatedAt"]),
  };
}

/** A row without an `id` cannot be edited or deleted, so it is not a row. */
export function normalizeHtmlSnippets(raw: unknown): HtmlSnippet[] {
  if (!Array.isArray(raw)) return [];
  const snippets: HtmlSnippet[] = [];
  for (const row of raw) {
    const snippet = normalizeHtmlSnippet(row);
    if (snippet) snippets.push(snippet);
  }
  return snippets;
}

/**
 * The name is what a person uses to find the snippet again: empty is refused,
 * and the limits are measured on the trimmed value, the same one that is sent.
 */
export function validateSnippetName(value: string): NameProblem | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "empty";
  if (trimmed.length > NAME_MAX) return "tooLong";
  return null;
}

/** An empty body is allowed — a snippet may start as a name and grow later. */
export function validateSnippetHtml(value: string): HtmlProblem | null {
  return value.length > HTML_MAX ? "tooLong" : null;
}
