/**
 * Phase 73 — SC-1/SC-2 upload-consolidation removal-verification (D-73-01/03),
 * rewritten on the shipped TanStack Start DOM (Phase 243, wave 4).
 *
 * Browser-level DOM assertions that the F72 consolidation removed the
 * per-section upload affordances and that the surviving CTAs navigate to the
 * unified /uploads area.
 *
 * Tests:
 *  1. /documents has no dropzone AND the header CTA
 *     (`documents-upload-cta`, added 243-04) navigates to /uploads, where the
 *     unified dropzone input (`dropzone-input`) renders.
 *  2. /archives/<id> renders the shipped `Jobs` tab and no ingest upload
 *     affordance.
 *  3. /uploads: the destination chooser (`#upload-destination-kb`) plus the
 *     archive select (`#upload-destination-archive`) carry the journey — the
 *     legacy `/uploads?archiveId=` deep link is NOT consumed by the shipped
 *     page (243-05 disposition), so the archive is selected through the
 *     shipped chooser instead.
 *
 * Two legacy arms loud-skip with the 243-05 disposition:
 *  - `archives-upload-cta`: the shipped /archives page exposes only the
 *    create-archive dialog (`archives-page.tsx:43`), no /uploads link;
 *  - `archive-detail-upload-cta`: the shipped detail page opens the
 *    ArchiveIngestDialog, not an upload link (`archive-detail-page.tsx:150-158`).
 */

import { test, expect, type APIRequestContext, type Page } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";
import { notPortedReason } from "./lib/licenseGate";

/** Login as admin via API and return the JWT bearer token. */
async function adminLoginToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  expect(res.ok(), `admin login failed: ${res.status()}`).toBeTruthy();
  return (await res.json()).token;
}

/** Create an archive via the admin API and return its id. */
async function createArchive(request: APIRequestContext, token: string, name: string): Promise<string> {
  const res = await request.post(`${SERVER_ORIGIN}/api/archives`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { name },
    timeout: 10000,
  });
  expect(res.status(), `archive create must return 201, got ${res.status()}`).toBe(201);
  return (await res.json()).id;
}

/** The adminPage fixture already seeds `simmetric-language=en` before first paint;
 *  the explicit seed keeps the language contract local to the spec (243-UI-SPEC
 *  C-4) and is idempotent. */
async function seedEnglish(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
  });
}

const RUN_ID = Date.now().toString();

test.describe("upload consolidation removal verification", () => {
  test("/documents has no dropzone, CTA navigates to /uploads", async ({ adminPage: page }) => {
    await seedEnglish(page);
    await page.goto("/documents");
    // The header CTA (data-testid="documents-upload-cta", added in 243-04) is
    // always present in the page header, so it is the readiness signal.
    const cta = page.getByTestId("documents-upload-cta");
    await expect(cta).toBeVisible({ timeout: 15000 });

    // Negative (D-73-03): no file-input dropzone — DocumentUploader was deleted
    // in F72, so /documents is a RAG view/browse/query/manage surface only.
    await expect(page.locator('input[type="file"]')).toHaveCount(0);

    // Positive: the header CTA navigates to the unified upload area, whose
    // shipped dropzone input carries `dropzone-input` (243-04).
    await cta.click();
    await expect(page).toHaveURL(/\/uploads/);
    await expect(page.getByTestId("dropzone-input")).toBeAttached({ timeout: 15000 });
  });

  test("/archives detail renders the Jobs tab and no ingest upload affordances", async ({ adminPage: page, request }) => {
    await seedEnglish(page);
    const token = await adminLoginToken(request);
    const archiveName = `e2e-removal-${RUN_ID}`;
    const archiveId = await createArchive(request, token, archiveName);

    try {
      // The shipped detail page renders the "Jobs" tab (knowledge.wiki.tabs.jobs)
      // and no file input: the legacy ingest panels were deleted in F72.
      await page.goto(`/archives/${archiveId}`);
      await expect(page.getByRole("tab", { name: "Jobs" })).toBeVisible({ timeout: 15000 });
      await expect(page.locator('input[type="file"]')).toHaveCount(0);
    } finally {
      // Idempotent soft-delete cleanup (analog create-project-sidebar.spec.ts).
      await request
        .delete(`${SERVER_ORIGIN}/api/archives/${archiveId}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        .catch(() => {});
    }
  });

  // 243-05 disposition: the shipped /archives page exposes only the
  // create-archive dialog; there is no /uploads link, so no node can carry the
  // legacy `archives-upload-cta` id.
  test("archives list header CTA uploads to /uploads", async () => {
    test.skip(
      true,
      notPortedReason(
        "archives-list upload CTA",
        "the shipped /archives page exposes only the create-archive dialog",
      ),
    );
  });

  // 243-05 disposition: the shipped archive detail opens ArchiveIngestDialog,
  // not an upload link — the legacy `/uploads?archiveId=` journey is not shipped.
  test("archive detail header CTA deep-links to /uploads", async () => {
    test.skip(
      true,
      notPortedReason(
        "archive-detail upload CTA",
        "the shipped detail page opens the ArchiveIngestDialog, not an upload link",
      ),
    );
  });

  test("/uploads destination chooser selects the knowledge-base archive", async ({ adminPage: page, request }) => {
    await seedEnglish(page);
    const token = await adminLoginToken(request);
    const archiveName = `e2e-deeplink-${RUN_ID}`;
    const archiveId = await createArchive(request, token, archiveName);

    try {
      // The legacy deep link is not consumed; the journey starts on /uploads
      // and goes through the shipped destination chooser.
      await page.goto("/uploads");
      const kbRadio = page.locator("#upload-destination-kb");
      await expect(kbRadio).toBeVisible({ timeout: 15000 });

      await kbRadio.click();
      // Radix RadioGroupItem exposes data-state="checked".
      await expect(kbRadio).toHaveAttribute("data-state", "checked");

      // The chooser then renders the archive select (`upload-destination-archive`).
      const archiveSelect = page.locator("#upload-destination-archive");
      await expect(archiveSelect).toBeVisible({ timeout: 10000 });
      await archiveSelect.click();
      await page.getByRole("option", { name: archiveName }).click();

      // The selection is carried by the shipped control (a silent destination
      // change would fail here rather than pass on a query parameter).
      await expect(archiveSelect).toContainText(archiveName);
    } finally {
      await request
        .delete(`${SERVER_ORIGIN}/api/archives/${archiveId}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        .catch(() => {});
    }
  });
});
