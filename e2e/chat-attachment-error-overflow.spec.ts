// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * G-291-3 regression guard: at 320px an error attachment chip must stay inside
 * the composer chip row without widening the document, keeping retry and detach
 * visible and reachable inside the viewport.
 *
 * Diagnosis: .planning/debug/attachment-error-chip-320px-overflow.md — the chip
 * was a flex row with no min-w-0/max-w-full and a fixed max-w-48 name, so its
 * min-content width (~325px) overflowed the ~254px composer row and pushed the
 * detach button out of the viewport. The upload endpoint is route-stubbed with
 * a 500 so the chip renders in the error state with its retry/detach buttons;
 * no DB row is seeded or mutated.
 */

import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

const LONG_NAME = "manuale-di-verifica-320px-allegato-in-errore.pdf";

test("error attachment chip at 320px does not overflow and keeps retry/detach in the viewport", async ({
  chatWithRagPage: page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route(`${FRONTEND_ORIGIN}/api/documents/upload`, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "Upload failed" }),
    }),
  );

  await page.locator('input[type="file"]').setInputFiles({
    name: LONG_NAME,
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% e2e"),
  });

  const retry = page.getByRole("button", { name: "Retry attachment" });
  await expect(retry).toBeVisible({ timeout: 15000 });
  const remove = page.getByRole("button", { name: "Remove attachment" });
  await expect(remove).toBeVisible();
  await expect(page.getByText("Upload failed")).toBeVisible();

  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);

  for (const button of [retry, remove]) {
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    if (!box) continue;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }

  // exact: true — the composer's blocking explanation contains the same name
  // as a substring; a partial match would resolve to two nodes and fail the
  // strict-mode locator.
  const chip = page.getByText(LONG_NAME, { exact: true }).locator("..");
  const chipBox = await chip.boundingBox();
  expect(chipBox).not.toBeNull();
  if (!chipBox) return;
  expect(chipBox.x).toBeGreaterThanOrEqual(0);
  expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(320);
});
