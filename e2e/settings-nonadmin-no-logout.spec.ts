/**
 * E2E — settings-panel auto-logout regression (the "user opens settings and
 * gets bounced to the login page" bug).
 *
 * THE BUG (pre-fix): a plain "user"-role account (NOT an admin:settings
 * holder) that opened the settings panel fired GET /api/system/settings →
 * the router-wide requireAdmin gate answered 403 → SettingsPage treated
 * 401/403 identically and force-logged the user out 3s later (token wiped,
 * query cache cleared) → App.tsx bounced to /login. A valid session died
 * because a permission gap was misread as session expiry.
 *
 * THE FIX (this spec pins it):
 *  1. SERVER — the settings GET is permission-aware: admins get the full
 *     console payload; every other authenticated user gets the
 *     NON_ADMIN_SETTINGS_READ_KEYS subset (non-sensitive keys only, readOnly
 *     forced). Writes stay requireAdmin.
 *  2. FRONTEND — only a 401 may destroy the session; a 403 renders the
 *     no-permission banner without logging out.
 *
 * Journey: seed a real "user"-role fixture account (seedFixtureUser idiom —
 * custom-skills.spec.ts) → browser login (the personal-workspace onboarding
 * wizard is NOT ported in v0.32, so the shell settles directly) → open Settings
 * through the shipped sidebar `/settings` link (app-sidebar.tsx; the pre-238
 * UserMenuDialog does not exist) → wait PAST the 3s logout window → assert the
 * session SURVIVES (rail still open, no redirect, token intact, /auth/me still
 * 200) → assert the settings payload the user's browser would fetch is the
 * whitelisted subset (no secrets).
 *
 * Requires: DB seeded (admin/admin123 + default roles), server :3000,
 * frontend :5173 (playwright.config.ts webServer stack).
 */
import { test, expect, type Page } from "./fixtures";
import { makeE2ePrisma } from "./lib/prisma";
import { SERVER_ORIGIN } from "./lib/endpoints";
const ADMIN_USERNAME = "admin";
const ADMIN_PASSWORD = "admin123";

// Unique fixture identity per run — repeated runs never collide and cleanup
// deletes the exact rows this run created (custom-skills.spec.ts idiom).
const RUN_SUFFIX = `${Date.now()}`;
const USER_USERNAME = `settings-e2e-${RUN_SUFFIX}`;
const USER_PASSWORD = "settings-e2e-pass-1";

/** Seed a plain "user"-role fixture — the seedFixtureUser idiom
 *  (custom-skills.spec.ts:137). Prisma-created users keep the schema default
 *  mustChangePassword=false, so the browser login lands straight in the app
 *  (no force-password-change arm to script). */
async function seedFixtureUser(username: string, password: string): Promise<string> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "[settings-logout] DATABASE_URL not set — cannot seed the fixture user " +
        "(playwright.config.ts injects it from the root .env)",
    );
  }
  const prisma = makeE2ePrisma(databaseUrl);
  try {
    const { createRequire } = await import("node:module");
    const requireFromServer = createRequire(
      new URL("../packages/server/package.json", import.meta.url),
    );
    const bcrypt = requireFromServer("bcryptjs") as typeof import("bcryptjs");
    const user = await prisma.user.upsert({
      where: { username },
      update: {},
      create: {
        username,
        email: `${username}@test.local`,
        passwordHash: await bcrypt.hash(password, 10),
        salt: "e2e-settings-logout-salt",
      },
    });
    // Default-org membership (tenantContextMiddleware fail-closed without it).
    const DEFAULT_ORG_ID = "00000000-0000-0000-0000-000000000000";
    const existingMembership = await prisma.organizationMember.findFirst({
      where: { organizationId: DEFAULT_ORG_ID, userId: user.id, deletedAt: null },
    });
    if (!existingMembership) {
      const tombstone = await prisma.organizationMember.findFirst({
        where: { organizationId: DEFAULT_ORG_ID, userId: user.id, deletedAt: { not: null } },
      });
      if (tombstone) {
        await prisma.organizationMember.update({
          where: { id: tombstone.id },
          data: { deletedAt: null, roleInOrg: "member" },
        });
      } else {
        await prisma.organizationMember.create({
          data: { organizationId: DEFAULT_ORG_ID, userId: user.id, roleInOrg: "member" },
        });
      }
    }
    // The default "user" role — provider:read rides its grants, which is what
    // makes the settings panel (llm tab + always-visible tabs) reachable.
    const userRole = await prisma.role.findUnique({
      where: { name: "user" },
      select: { id: true },
    });
    if (!userRole) {
      throw new Error(
        "[settings-logout] 'user' role not found — seedRbac must run first (never green-empty)",
      );
    }
    const existingUserRole = await prisma.userRole.findFirst({
      where: { userId: user.id, roleId: userRole.id },
    });
    if (!existingUserRole) {
      await prisma.userRole.create({ data: { userId: user.id, roleId: userRole.id } });
    }
    return user.id;
  } finally {
    await prisma.$disconnect();
  }
}

/** The whitelisted non-admin subset keys (mirror of
 *  NON_ADMIN_SETTINGS_READ_KEYS — pinned here so a silent whitelist drift
 *  fails this spec instead of leaking). */
const EXPECTED_NON_ADMIN_KEYS = expect.arrayContaining([
  "BRANDING_PRIMARY_COLOR",
  "BRANDING_APP_NAME",
  "BRANDING_APP_SUBTITLE",
  "BRANDING_APP_ICON_URL",
  "ALLOW_NON_ADMIN_UPLOAD",
]);
const FORBIDDEN_SECRET_KEYS = [
  "SMTP_PASS",
  "LLM_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "JWT_SECRET",
  "DATABASE_URL",
  "VECTOR_DB_API_KEY",
  "S3_SECRET_ACCESS_KEY",
  "SCIM_BEARER_TOKEN",
  "VAPID_PRIVATE_KEY",
  "INSTANCE_LICENSE",
];

test.describe("settings panel — non-admin session survival", () => {
  let fixtureUserId = "";

  test.beforeAll(async () => {
    // Self-seeding spec (custom-skills idiom): no dependence on globalSetup's
    // admin fixture — the fixture user + the default "user" role is the whole
    // premise. The payload assertions below pin the server arms; the journey
    // test pins the session survival.
    fixtureUserId = await seedFixtureUser(USER_USERNAME, USER_PASSWORD);
    expect(fixtureUserId).toBeTruthy();
  });

  test.afterAll(async () => {
    // FK-cascading cleanup — the custom-skills.spec.ts idiom. Any Project the
    // fixture user owns must go first (its creator FK is RESTRICT on User);
    // Workspace rows ride the project cascade;
    // WorkspaceAccess/ProjectAccess cascade on user.
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl || !fixtureUserId) return;
    const prisma = makeE2ePrisma(databaseUrl);
    try {
      await prisma.project.deleteMany({ where: { createdBy: fixtureUserId } }).catch(() => {});
      await prisma.organizationMember.deleteMany({ where: { userId: fixtureUserId } }).catch(() => {});
      await prisma.userRole.deleteMany({ where: { userId: fixtureUserId } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: fixtureUserId } }).catch(() => {});
    } finally {
      await prisma.$disconnect();
    }
  });

  async function loginAsFixtureUser(page: Page): Promise<void> {
    await page.addInitScript(() => {
      localStorage.setItem("simmetric-language", "en");
      const style = document.createElement("style");
      style.textContent = "* { animation: none !important; transition: none !important; }";
      (document.head || document.documentElement)?.appendChild(style);
    });
    await page.goto("/");
    // The shipped Input renders no `type="text"` attribute (243): the label's
    // htmlFor id is the stable, locale-independent handle.
    await page.waitForSelector("input#username", { timeout: 10000 });
    await page.locator("input#username").fill(USER_USERNAME);
    await page.locator("input#password").fill(USER_PASSWORD);
    await page.locator('button[type="submit"]').click();
    // Auth settlement is the app shell (<header>): the personal-workspace
    // onboarding wizard is not ported in v0.32 (243-05 disposition), and
    // workspace selection auto-resolves to the first visible workspace, so a
    // fresh prisma-seeded user lands on the shell directly.
    await page.waitForSelector("header", { timeout: 20000 });
  }

  test("a plain user opens the settings panel and STAYS logged in past the 3s logout window", async ({ page }) => {
    test.setTimeout(60000);
    await loginAsFixtureUser(page);

    // Open Settings through the shipped entry point: the sidebar user block
    // carries a `/settings` link (app-sidebar.tsx). The pre-238 UserMenuDialog
    // journey no longer exists.
    await page.getByRole("link", { name: "Settings" }).click();
    const rail = page.getByRole("navigation", { name: "Settings sections" });
    await expect(rail).toBeVisible({ timeout: 20000 });

    // THE regression window: pre-fix the rail's settings fetch 403'd for a
    // plain user and the page force-logged them out 3 seconds later.
    await page.waitForTimeout(3500);

    // 1. No redirect to the login page; the app shell still stands.
    expect(page.url()).not.toContain("/login");
    await expect(page.locator("header")).toBeVisible();
    // 2. The settings rail survived — the page is still open.
    await expect(rail).toBeVisible();
    // 3. No session-expired / no-permission banner is displayed (both strings
    //    exist in all eight locales: `auth.expired` and `common.forbidden`).
    await expect(page.getByText(/Session expired/i)).toHaveCount(0);
    await expect(page.getByText(/You do not have permission/i)).toHaveCount(0);
    // 4. The token is intact and /auth/me still recognizes it.
    const storedToken = await page.evaluate(() => localStorage.getItem("token"));
    expect(storedToken).toBeTruthy();
    const me = await page.request.get(`${SERVER_ORIGIN}/api/auth/me`, {
      headers: { Authorization: `Bearer ${storedToken}` },
    });
    expect(me.ok()).toBeTruthy();
    // 5. A hard reload keeps the session (the pre-fix bug was sticky: the
    //    token had been wiped, reload landed on /login).
    await page.reload();
    await page.waitForSelector("header", { timeout: 20000 });
    expect(page.url()).not.toContain("/login");
  });

  test("the settings payload served to a plain user is the whitelisted non-secret subset", async ({ request }) => {
    const login = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
      data: { username: USER_USERNAME, password: USER_PASSWORD },
    });
    expect(login.ok()).toBeTruthy();
    const token = (await login.json()).token;

    const res = await request.get(`${SERVER_ORIGIN}/api/system/settings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // THE permission-aware arm: 200 (not the pre-fix 403), whitelisted keys.
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { key: string; readOnly: boolean }[];
    const keys = body.map((s) => s.key);
    expect(keys).toEqual(EXPECTED_NON_ADMIN_KEYS);
    // Every subset entry is readOnly — no non-admin settings write-path.
    for (const entry of body) {
      expect(entry.readOnly).toBe(true);
    }
    // Secret discipline: none of the sensitive keys may ever appear.
    for (const forbidden of FORBIDDEN_SECRET_KEYS) {
      expect(keys).not.toContain(forbidden);
    }
  });
});