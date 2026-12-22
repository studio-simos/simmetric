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

  it("renders DownloadChatMenuItem in ThreadItem with the chat", () => {
    const threadItem = threadItemBlock();

    expect(threadItem).toMatch(/<DownloadChatMenuItem\s+chat=\{chat\}\s*\/>/);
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

  it("keeps download logic out of app-sidebar", () => {
    expect(component).not.toContain("<Download ");
    expect(component).not.toContain("sidebar.thread.download");
    expect(component).not.toContain("downloadChatFile");
    expect(component).not.toContain("exportFilenameFor");
    expect(component).not.toContain("triggerDownload");
    expect(component).not.toContain("apiDownload");
    expect(component).not.toContain("toast.error");
  });
});
