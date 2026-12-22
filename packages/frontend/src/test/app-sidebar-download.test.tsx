// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source pin rather than a render: AppSidebar pulls the router, the query
// client and the auth stack, so this proves the placement and wiring without
// mocking half the app (same pattern as app-sidebar-footer.test.ts).
const component = readFileSync(
  fileURLToPath(new URL("../components/chat/app-sidebar.tsx", import.meta.url)),
  "utf8",
);
const menuItem = readFileSync(
  fileURLToPath(new URL("../components/chat/download-chat-menu-item.tsx", import.meta.url)),
  "utf8",
);

// Body of ThreadItem only: the alert dialogs reuse the delete copy further
// down the file and must not decide the ordering assertion.
function threadItemBlock(): string {
  const start = component.indexOf("function ThreadItem(");
  if (start === -1) throw new Error("ThreadItem not found");
  const end = component.indexOf("const SORT_OPTIONS", start);
  if (end === -1) throw new Error("End of ThreadItem not found");
  return component.slice(start, end);
}

describe("app sidebar single-chat download", () => {
  it("imports DownloadChatMenuItem from its own module", () => {
    expect(component).toMatch(
      /import\s*\{\s*DownloadChatMenuItem\s*\}\s*from\s*"\.\/download-chat-menu-item";/,
    );
  });

  it("renders DownloadChatMenuItem in ThreadItem with lifted state and handler", () => {
    const threadItem = threadItemBlock();

    expect(threadItem).toMatch(/<DownloadChatMenuItem[\s\S]*?\/>/);
    expect(threadItem).toContain("downloading={downloading}");
    expect(threadItem).toContain("onDownload={() => {");
    expect(threadItem).toContain("void downloadChat();");
  });

  it("owns the in-flight state and download handler in ThreadItem, not the menu item", () => {
    const threadItem = threadItemBlock();

    expect(threadItem).toContain("const [downloading, setDownloading] = useState(false);");
    expect(threadItem).toMatch(/if\s*\(downloading\)\s*return;/);
    expect(threadItem).toContain("await downloadChatFile(apiDownload, chat);");
    expect(threadItem).toContain('toast.error(t("sidebar.thread.downloadError"));');
    expect(threadItem).toContain("setDownloading(false);");
    expect(threadItem).toContain("void downloadChat();");

    // The presentational item must not keep its own lifecycle: Radix unmounts
    // menu content on select, which used to destroy component-local state.
    expect(menuItem).not.toContain("useState");
    expect(menuItem).not.toContain("apiDownload");
    expect(menuItem).not.toContain("downloadChatFile");
    expect(menuItem).not.toContain("toast.error");
    expect(menuItem).toContain("whitespace-nowrap");
    expect(menuItem).toContain('aria-hidden="true"');
  });

  it("places the download item after Remove from folder and before Delete", () => {
    const threadItem = threadItemBlock();
    const removeFromFolder = threadItem.indexOf('t("sidebar.thread.removeFromFolder")');
    const download = threadItem.indexOf("<DownloadChatMenuItem");
    const del = threadItem.indexOf('t("sidebar.thread.delete")');

    expect(removeFromFolder).toBeGreaterThan(-1);
    expect(download).toBeGreaterThan(removeFromFolder);
    expect(del).toBeGreaterThan(download);
  });
});
