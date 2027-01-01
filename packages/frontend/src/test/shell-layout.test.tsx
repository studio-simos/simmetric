// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source-level contract for the single shell height budget (D-01, D-02): the
// chain is pure Tailwind classes with no runtime branch to mount, and this
// follows the readFileSync pattern of app-sidebar-footer.test.ts.
function source(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const root = source("../routes/__root.tsx");
const appShell = source("../components/layout/app-shell.tsx");
const pwaBanner = source("../components/pwa/pwa-update-banner.tsx");
const authGate = source("../components/auth/auth-gate.tsx");
const chatView = source("../components/chat/chat-view.tsx");
const settings = source("../routes/settings.tsx");
const formPage = source("../components/layout/form-page.tsx");

const authPages = {
  "login-form.tsx": source("../components/auth/login-form.tsx"),
  "register-form.tsx": source("../components/auth/register-form.tsx"),
  "reset-password-form.tsx": source("../components/auth/reset-password-form.tsx"),
  "setup-wizard.tsx": source("../components/auth/setup-wizard.tsx"),
  "force-password-change.tsx": source("../components/auth/force-password-change.tsx"),
} as const;

describe("shell height budget", () => {
  it("locks the root column to the viewport with the PWA banner first", () => {
    expect(root).toContain("flex h-dvh flex-col overflow-hidden");
    expect(root.indexOf("<PwaUpdateBanner")).toBeGreaterThan(-1);
    expect(root.indexOf("<PwaUpdateBanner")).toBeLessThan(root.indexOf("<AuthGate"));
  });

  it("overrides the SidebarProvider wrapper height from AuthGate", () => {
    expect(authGate).toContain('SidebarProvider className="min-h-0 flex-1"');
  });

  it("makes the AppShell row flex-1 and SidebarInset the authenticated scroll owner", () => {
    expect(appShell).toContain("flex min-h-0 w-full flex-1");
    expect(appShell).toContain("min-h-0 min-w-0 flex-1 overflow-y-auto");
  });

  it("keeps the PWA banner shrink-0 inside the viewport budget", () => {
    expect(pwaBanner).toContain("max-w-3xl shrink-0");
  });

  it("makes ChatView flex-1 with a min-h-0 scroll area and a pinned composer block", () => {
    expect(chatView).toContain("flex min-h-0 min-w-0 flex-1 flex-col bg-background");
    expect(chatView).toContain("relative flex min-h-0 flex-1 flex-col overflow-y-auto");
    expect(chatView).toContain("shrink-0 pb-[env(safe-area-inset-bottom)]");
    expect(chatView).not.toContain("h-dvh");
    expect(chatView).not.toContain("sticky bottom-0");
    expect(chatView).not.toContain("fixed");
  });

  it("makes settings a full-height internal-scroll layout", () => {
    expect(settings).toContain("flex min-h-0 flex-1 flex-col");
  });

  it("makes FormPage min-h-full and preserves the sticky footer", () => {
    expect(formPage).toContain("flex min-h-full flex-col");
    expect(formPage).toContain("sticky bottom-0");
  });
});

describe("public and auth surfaces under the constrained root", () => {
  it("wraps every non-app AuthGate branch in the scroll-capable wrapper", () => {
    expect(authGate).toContain("flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto");
    expect(authGate).not.toContain("min-h-dvh");
  });

  it("switches every public/auth page root to min-h-full", () => {
    for (const [name, file] of Object.entries(authPages)) {
      expect(file, `${name} must not use min-h-dvh`).not.toContain("min-h-dvh");
      expect(file, `${name} must use min-h-full`).toContain("min-h-full");
    }
  });
});
