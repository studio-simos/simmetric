// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 222 (PRIVIND D-10 — WIDGET VISITATORS BOOLEAN ONLY) — the privacy
 * contract pins (node-only widget test env — the seam-test idiom, no jsdom):
 *
 * - attachPrivacyVerdict: boolean+count rides BOTH turn messages; absent
 *   aggregate → nothing; the verdict NEVER opens a payload surface.
 * - WidgetPrivacyBadge.tsx: structural contract — ZERO fetch of the scoped
 *   ledger routes, ZERO payload rendering; only the boolean verdict copy
 *   (P5 extended from the 221 done contract to the panel).
 * - useWidgetChat done arm: the verdict attaches BEFORE the loader storage
 *   persist (the snapshot carries the verdict, never the payload).
 */
import * as fs from "fs";
import * as path from "path";

import {
  attachPrivacyVerdict,
  type WidgetMessage,
} from "../widget/hooks/useWidgetChat";

const badgePath = path.resolve(__dirname, "../widget/components/WidgetPrivacyBadge.tsx");
const hookPath = path.resolve(__dirname, "../widget/hooks/useWidgetChat.ts");
const badgeSource = fs.readFileSync(badgePath, "utf-8");
const hookSource = fs.readFileSync(hookPath, "utf-8");

const codeOnly = (src: string): string =>
  src
    .split("\n")
    .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

function msg(role: WidgetMessage["role"], id: string, content = ""): WidgetMessage {
  const m: WidgetMessage = { id, role, content };
  return m;
}

describe("attachPrivacyVerdict (D-10)", () => {
  it("attaches the verdict to BOTH messages of the turn", () => {
    const conv = [msg("assistant", "a1", "ciao"), msg("user", "u1", "domanda")];
    const out = attachPrivacyVerdict(conv, { online: true, counted: 3 });
    expect(out.find((m) => m.id === "u1")!.privacy).toEqual({ online: true, counted: 3 });
    expect(out.find((m) => m.id === "a1")!.privacy).toEqual({ online: true, counted: 3 });
  });

  it("first-writer-wins: no double-attach on a repeated done", () => {
    const conv = [msg("user", "u1"), msg("assistant", "a1")];
    const once = attachPrivacyVerdict(attachPrivacyVerdict(conv, { online: false, counted: 1 }), { online: true, counted: 2 });
    expect(once.find((m) => m.id === "a1")!.privacy).toEqual({ online: false, counted: 1 });
  });

  it("payload shape is boolean+count only — never a string body", () => {
    const conv = [msg("user", "u1"), msg("assistant", "a1")];
    const out = attachPrivacyVerdict(conv, { online: false, counted: 1 });
    for (const message of out) {
      if (message.privacy) {
        expect(Object.keys(message.privacy).sort()).toEqual(["counted", "online"]);
      }
    }
  });
});

describe("WidgetPrivacyBadge contract pins (P5/P6 — boolean only)", () => {
  it("the badge NEVER fetches the scoped ledger routes (no fetch of privacy-ledger)", () => {
    expect(codeOnly(badgeSource)).not.toContain("privacy-ledger");
    expect(codeOnly(badgeSource)).not.toContain("apiGet");
    expect(codeOnly(badgeSource)).not.toContain("fetch(");
  });

  it("the badge renders ONLY verdict copy — no payload surface (no dangerouslySetInnerHTML)", () => {
    expect(codeOnly(badgeSource)).not.toContain("dangerouslySetInnerHTML");
    expect(badgeSource).toContain("chatPrivacy.verdictNoDetails");
  });

  it("absent verdict renders nothing (structural: the early return precedes any markup)", () => {
    expect(badgeSource).toMatch(/if \(!msg\.privacy[^\n]*\) return null/);
  });

  it("the hook's done arm attaches the verdict BEFORE the loader persist", () => {
    // 260809-uxk T2 routed every persistence point through the shared
    // persistMessages helper, so the done arm no longer contains a raw
    // postStorageToLoader("messages") call. Compare against the helper call
    // that follows the attach inside the same arm.
    const attachIdx = hookSource.indexOf("attachPrivacyVerdict(messagesRef.current, verdict)");
    expect(attachIdx).toBeGreaterThan(-1);
    const donePersistIdx = hookSource.indexOf(
      "persistMessages(widgetId, messagesRef.current, storageScope);",
      attachIdx,
    );
    expect(donePersistIdx).toBeGreaterThan(attachIdx);
  });
});