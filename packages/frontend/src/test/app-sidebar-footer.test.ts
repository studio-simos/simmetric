// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Read the component from disk rather than mounting it: AppSidebar pulls the
// router, the query client and the auth stack, so a render test would mock half
// the app just to assert node membership. The repo already pins structure this
// way (see theme-accent-tokens.test.ts).
const component = readFileSync(
  fileURLToPath(new URL("../components/chat/app-sidebar.tsx", import.meta.url)),
  "utf8",
);

const FOOTER_OPEN = "<SidebarFooter";
const FOOTER_CLOSE = "</SidebarFooter>";

type RowSlot = "sidebar-user" | "sidebar-user-actions";

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// Throws rather than returning an empty slice: a renamed or removed footer must
// fail the suite instead of leaving the row assertions vacuously green.
function footerBlock(): string {
  const start = component.indexOf(FOOTER_OPEN);
  if (start === -1) throw new Error("SidebarFooter opening tag not found");
  const end = component.indexOf(FOOTER_CLOSE, start);
  if (end === -1) throw new Error("SidebarFooter closing tag not found");
  return component.slice(start, end + FOOTER_CLOSE.length);
}

function slotMarker(slot: RowSlot): string {
  return `data-slot="${slot}"`;
}

function markerIndex(footer: string, slot: RowSlot): number {
  const index = footer.indexOf(slotMarker(slot));
  if (index === -1) throw new Error(`${slotMarker(slot)} not found in SidebarFooter`);
  return index;
}

// Body of one row: from its marker to the next row marker, or to the footer's
// end when it is the last row.
function rowBody(footer: string, slot: RowSlot): string {
  const start = markerIndex(footer, slot);
  const next = footer.indexOf('data-slot="', start + slotMarker(slot).length);
  return next === -1 ? footer.slice(start) : footer.slice(start, next);
}

// Index of the `<div` that opens the row, so siblingness is checked on the tag
// boundary rather than on the attribute.
function rowOpenIndex(footer: string, slot: RowSlot): number {
  const open = footer.lastIndexOf("<div", markerIndex(footer, slot));
  if (open === -1) throw new Error(`No <div> opening the ${slot} row`);
  return open;
}

describe("app sidebar footer layout", () => {
  it("keeps the p-3 footer and declares each row exactly once", () => {
    const footer = footerBlock();

    expect(footer.startsWith('<SidebarFooter className="p-3">')).toBe(true);
    expect(occurrences(footer, slotMarker("sidebar-user"))).toBe(1);
    expect(occurrences(footer, slotMarker("sidebar-user-actions"))).toBe(1);
  });

  it("puts the avatar, the truncating name block and the logout in the profile row", () => {
    const profile = rowBody(footerBlock(), "sidebar-user");

    expect(profile).toContain("{getInitials(profileName)}");
    expect(profile).toContain("min-w-0 flex-1");
    expect(profile).toMatch(/truncate text-sm font-medium"[^>]*>\s*\{profileName\}/);
    expect(profile).toMatch(/truncate text-xs text-muted-foreground"[^>]*>\s*\{me\?\.email \?\? ""\}/);
    expect(profile).toContain("<LogOut");
    expect(profile).toMatch(/aria-label=\{t\("sidebar\.logout"\)\}/);
    expect(profile).toMatch(/title=\{t\("sidebar\.logout"\)\}/);
    expect(occurrences(profile, 't("sidebar.logout")')).toBe(2);

    expect(profile).not.toContain("<Settings");
    expect(profile).not.toContain("<Code2");
    expect(profile).not.toContain("SourceCodeLink");
    expect(profile).not.toContain('t("sidebar.settings")');
  });

  it("puts only the settings link and the source offer in the actions row", () => {
    const actions = rowBody(footerBlock(), "sidebar-user-actions");

    expect(actions).toContain('t("sidebar.settings")');
    expect(actions).toContain("<Settings");
    expect(actions).toContain("SourceCodeLink");
    expect(actions).toContain('ariaLabel={t("common.sourceCode"');
    expect(actions).toContain("<Code2");

    expect(actions).not.toContain("profileName");
    expect(actions).not.toContain('t("sidebar.logout")');
  });

  it("compacts both action icons while keeping their hover behaviours", () => {
    const actions = rowBody(footerBlock(), "sidebar-user-actions");

    expect(occurrences(actions, "h-7 w-7")).toBe(2);
    expect(occurrences(actions, "p-1.5")).toBe(2);
    expect(occurrences(actions, "hover:bg-sidebar-accent")).toBe(2);
    expect(occurrences(actions, "hover:rotate-45")).toBe(1);
    expect(occurrences(actions, "transition-colors")).toBe(1);
  });

  it("closes the profile row before the actions row opens", () => {
    const footer = footerBlock();
    const profileOpen = rowOpenIndex(footer, "sidebar-user");
    const actionsOpen = rowOpenIndex(footer, "sidebar-user-actions");

    expect(profileOpen).toBeLessThan(actionsOpen);

    // The licence comment between the rows is prose, not markup: strip the JSX
    // comments with their braces so only the tag boundary decides whether the
    // profile row is a closed sibling.
    const between = footer
      .slice(profileOpen, actionsOpen)
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .trimEnd();
    expect(between.endsWith("</div>")).toBe(true);
  });
});
