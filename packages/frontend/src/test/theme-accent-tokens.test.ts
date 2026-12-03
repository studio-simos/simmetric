// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Read from disk rather than importing: the stylesheet is not a JS module the
// bundler can hand over, and a plain string keeps the assertions honest about
// what actually ships.
const stylesheet = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");

const BLOCKS = [":root", ".dark", ".theme-hacker"] as const;

// The eight accent roles the branding colour must drive in every theme block.
// Foreground roles take the branded foreground so text on an accent fill stays
// readable; the rest take the accent itself.
const ACCENT_ROLES = [
  ["--primary", "var(--brand)"],
  ["--primary-foreground", "var(--brand-foreground)"],
  ["--ring", "var(--brand)"],
  ["--sidebar-primary", "var(--brand)"],
  ["--sidebar-primary-foreground", "var(--brand-foreground)"],
  ["--sidebar-ring", "var(--brand)"],
  ["--accent-foreground", "var(--brand)"],
  ["--sidebar-accent-foreground", "var(--brand)"],
] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Extracts the brace body of a theme block. Anchoring at the line start keeps
// `.dark` from matching the indented `html.dark {` inside `@layer base`.
// Throwing (rather than returning undefined) makes a renamed or removed block
// fail the suite instead of leaving it vacuously green.
function blockBody(selector: string): string {
  const match = new RegExp(`^${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`, "m").exec(stylesheet);
  const body = match?.[1];
  if (body === undefined) {
    throw new Error(`Theme block ${selector} not found in styles.css`);
  }
  return body;
}

// The trailing `:` keeps `--primary` from also matching `--primary-foreground`,
// and the leading anchor keeps `--ring` from matching `--sidebar-ring`.
function declaration(body: string, name: string): string | undefined {
  const match = new RegExp(`^\\s*${escapeRegExp(name)}:\\s*([^;]+);`, "m").exec(body);
  return match?.[1]?.trim();
}

describe("theme accent tokens", () => {
  describe.each(BLOCKS)("%s", (selector) => {
    const body = blockBody(selector);

    it.each(ACCENT_ROLES)("%s resolves to %s", (name, expected) => {
      expect(declaration(body, name)).toBe(expected);
    });
  });
});
