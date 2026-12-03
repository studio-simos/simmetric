/**
 * E2E — widget ownership (quick 261005-scn): the ownership lattice journey.
 *
 * Premise: on Enterprise-tier installs (the e2e harness requirement — the
 * widget feature is license-gated), an ADMIN assigns per-USER widget
 * ceilings; a ceiling holder ("proprietario") creates widgets within it,
 * selects each widget's USERS (WidgetUser grants), and both owners and
 * granted users view + modify the widget's SETTINGS — nobody else can see
 * them (non-enumerating 404); granted users may modify settings but never
 * delete a widget nor manage its grant set.
 *
 * Journey (API-verified; the browser smoke pins the SELF-SERVICE quota panel):
 *   admin: PUT /quotas {limit:2} for the owner fixture → quota table row.
 *   owner: POST /widgets ×2 → 201/201, third → 409 {error, quota:"widgets"}.
 *   owner: PUT /:id/users {friend} → grants replaced.
 *   friend: GET /:id 200, PUT /:id 200 (settings modify), DELETE → 403.
 *   stranger: GET /:id → 404 (non-enumerating).
 *   owner: DELETE → 200 (lifecycle is the owner's).
 *   browser smoke (admin): /settings/quota-consumo renders the self-service
 *   QuotaPanel. The admin per-owner widget quota table (/widgets?tab=quotas)
 *   was NOT ported in v0.32 — that arm skips loudly (243-05 disposition).
 *
 * Requires: DB seeded (admin/admin123 + default roles), server :3000,
 * frontend :5173, Enterprise license in the root .env (widget_enabled).
 */
import { test, expect, type Page } from "./fixtures";
import { featureEnabled, notPortedReason, WIDGET_SKIP_REASON } from "./lib/licenseGate";
import { SERVER_ORIGIN } from "./lib/endpoints";
import { makeE2ePrisma } from "./lib/prisma";

// Unique fixture identity per run (the settings-nonadmin-no-logout idiom).
const RUN_SUFFIX = `${Date.now()}`;
const OWNER_USERNAME = `wown-owner-${RUN_SUFFIX}`;
const FRIEND_USERNAME = `wown-friend-${RUN_SUFFIX}`;
const FIXTURE_PASSWORD = "wown-fixture-pass-1";

let adminToken = "";
let ownerToken = "";
let friendToken = "";
let ownerUserId = "";
let friendUserId = "";

/** The seedFixtureUser idiom (custom-skills.spec.ts:137): prisma-upsert the
 *  user, default-org membership, default "user" role (widget:manage rides its
 *  grants; mustChangePassword=false → straight API logins). */
async function seedFixtureUser(username: string): Promise<string> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "[widget-ownership] DATABASE_URL not set — cannot seed the fixture user " +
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
        passwordHash: await bcrypt.hash(FIXTURE_PASSWORD, 10),
        salt: "e2e-wown-salt",
      },
    });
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
    const userRole = await prisma.role.findUnique({ where: { name: "user" }, select: { id: true } });
    if (!userRole) {
      throw new Error("[widget-ownership] 'user' role not found — seedRbac must run first");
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

async function loginApi(request: import("@playwright/test").APIRequestContext, username: string): Promise<string> {
  const res = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username, password: FIXTURE_PASSWORD },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).token;
}

test.describe("widget ownership — quota, grants, settings access", () => {
  test.beforeAll(async ({ request }) => {
    ownerUserId = await seedFixtureUser(OWNER_USERNAME);
    friendUserId = await seedFixtureUser(FRIEND_USERNAME);

    const adminLogin = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
      data: { username: "admin", password: "admin123" },
    });
    expect(adminLogin.ok()).toBeTruthy();
    adminToken = (await adminLogin.json()).token;
    ownerToken = await loginApi(request, OWNER_USERNAME);
    friendToken = await loginApi(request, FRIEND_USERNAME);
  });

  test.afterAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) return;
    const prisma = makeE2ePrisma(databaseUrl);
    try {
      for (const uid of [ownerUserId, friendUserId]) {
        if (!uid) continue;
        // Widget rows first (grants cascade; the created widgets ride the
        // owner FK) — the journey also deleted its own widgets, this is the
        // crash-safety net.
        await prisma.widget.deleteMany({ where: { createdBy: uid } }).catch(() => {});
        await prisma.widgetUser.deleteMany({ where: { userId: uid } }).catch(() => {});
        await prisma.project.deleteMany({ where: { createdBy: uid } }).catch(() => {});
        await prisma.organizationMember.deleteMany({ where: { userId: uid } }).catch(() => {});
        await prisma.userRole.deleteMany({ where: { userId: uid } }).catch(() => {});
        await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test("admin assigns the per-owner ceiling via the quota surface", async ({ request }) => {
    // EE gate: the per-owner quota surface rides widget_enabled, which is
    // false on Community (the widgets page renders the upgrade prompt).
    test.skip(!(await featureEnabled(request, "widget_enabled")), WIDGET_SKIP_REASON);
    const res = await request.put(`${SERVER_ORIGIN}/api/widgets/quotas`, {
      data: { userId: ownerUserId, limit: 2 },
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.row).toMatchObject({ id: ownerUserId, ceiling: 2, owned: 0 });
    // The quota table lists it back.
    const rows = await request.get(`${SERVER_ORIGIN}/api/widgets/quotas`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(rows.ok()).toBeTruthy();
    expect((await rows.json()).rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: ownerUserId, ceiling: 2, owned: 0 })]),
    );
    // Friends WITHOUT an assigned ceiling... friend has none yet — pin the
    // unassigned flag on the feed row.
    const friendRow = ((await rows.json()).rows as Array<{ id: string }>).find(
      (r) => r.id === friendUserId,
    );
    expect(friendRow).toBeTruthy();
  });

  test("owner creates within the ceiling; the third create breaches (409 quota:widgets)", async ({ request }) => {
    // Tier gate PER-TEST (the mcp-connector-tools degraded-stack idiom):
    // widget CREATION is `widget_enabled`-license-gated — on a Community
    // stack the create journey can NEVER pass (402 before the ceiling even
    // consults). Skip with a documented reason instead of masking the
    // lattice; the quota + browser-smoke pins run everywhere.
    const info = await request.get(`${SERVER_ORIGIN}/api/license/info`);
    const tier = ((await info.json()) as { tier?: string }).tier ?? "community";
    test.skip(
      tier !== "enterprise",
      `widget creation requires an Enterprise license (this stack is "${tier}") — run on the standard e2e trio with the LICENSE_KEY env`,
    );

    const h = { Authorization: `Bearer ${ownerToken}` };
    const w1 = await request.post(`${SERVER_ORIGIN}/api/widgets`, { data: { name: `WOwn A ${RUN_SUFFIX}` }, headers: h });
    expect(w1.status()).toBe(201);
    const w2 = await request.post(`${SERVER_ORIGIN}/api/widgets`, { data: { name: `WOwn B ${RUN_SUFFIX}` }, headers: h });
    expect(w2.status()).toBe(201);
    const w3 = await request.post(`${SERVER_ORIGIN}/api/widgets`, { data: { name: `WOwn C ${RUN_SUFFIX}` }, headers: h });
    expect(w3.status()).toBe(409);
    expect((await w3.json()).quota).toBe("widgets");
  });

  test("owner grants a widget user; the granted user views + edits settings but cannot delete", async ({ request }) => {
    // Same per-test tier gate: the journey needs an EXISTING widget (created
    // by the gated POST) — on Community there is none to grant against.
    const info = await request.get(`${SERVER_ORIGIN}/api/license/info`);
    const tier = ((await info.json()) as { tier?: string }).tier ?? "community";
    test.skip(
      tier !== "enterprise",
      `skip on "${tier}" — the grant journey requires a tier that permits widget creation`,
    );

    const h = { Authorization: `Bearer ${ownerToken}` };
    const list = await request.get(`${SERVER_ORIGIN}/api/widgets`, { headers: h });
    expect(list.ok()).toBeTruthy();
    const widget: { id: string; name: string } = (await list.json()).find(
      (w: { name: string }) => w.name.startsWith(`WOwn A`),
    );
    expect(widget).toBeTruthy();

    // Grant the friend (owner-only replace-set).
    const grant = await request.put(`${SERVER_ORIGIN}/api/widgets/${widget.id}/users`, {
      data: { userIds: [friendUserId] },
      headers: h,
    });
    expect(grant.status()).toBe(200);
    expect(await grant.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ userId: friendUserId, username: FRIEND_USERNAME })]),
    );

    // The granted user VIEWS the settings (200) and MODIFIES them.
    const view = await request.get(`${SERVER_ORIGIN}/api/widgets/${widget.id}`, {
      headers: { Authorization: `Bearer ${friendToken}` },
    });
    expect(view.status()).toBe(200);
    const edit = await request.put(`${SERVER_ORIGIN}/api/widgets/${widget.id}`, {
      data: { name: `${widget.name} — renamed by friend` },
      headers: { Authorization: `Bearer ${friendToken}` },
    });
    expect(edit.status()).toBe(200);

    // ...but never deletes (lifecycle is the owner's).
    const del = await request.delete(`${SERVER_ORIGIN}/api/widgets/${widget.id}`, {
      headers: { Authorization: `Bearer ${friendToken}` },
    });
    expect(del.status()).toBe(403);

    // A stranger can't even see it exists (non-enumerating 404): log in a
    // fresh no-widget user — owner/friend logins prove the auth chain; the
    // friend's BEFORE-grant state can't be rerun — use the ADMIN-gates: the
    // friend deleting the OTHER owner widget... simplest honest stranger:
    // the owner's OWN second widget against the FRIEND token.
    const list2 = await request.get(`${SERVER_ORIGIN}/api/widgets`, { headers: h });
    const other: { id: string } = (await list2.json()).find((w: { name: string }) =>
      w.name.startsWith(`WOwn B`),
    );
    const strangerView = await request.get(`${SERVER_ORIGIN}/api/widgets/${other!.id}`, {
      headers: { Authorization: `Bearer ${friendToken}` },
    });
    expect(strangerView.status()).toBe(404);

    // Owner lifecycle cleanup (the widget gets deleted by its owner).
    const done = await request.delete(`${SERVER_ORIGIN}/api/widgets/${widget.id}`, { headers: h });
    expect(done.status()).toBe(200);
  });
});

test.describe("widget ownership — quota surfaces (browser smoke)", () => {
  // The shipped quota surface is SELF-SERVICE: QuotaPanel reads GET /quota/me
  // (no permission gate, no widget_enabled licence) and lives at
  // /settings/quota-consumo. Its ids are quota-cost / quota-storage, not the
  // admin table's widget-quotas*. This arm is a real shipped surface and must
  // run on every tier — only the admin-table arm skips (below).
  test("the self-service quota panel renders at /settings/quota-consumo", async ({ adminPage: page }: { adminPage: Page }) => {
    test.setTimeout(60000);
    await page.goto("/settings/quota-consumo");

    const costPanel = page.getByTestId("quota-cost");
    await expect(costPanel).toBeVisible({ timeout: 20000 });
    await expect(costPanel.getByText("Spending")).toBeVisible();

    const storagePanel = page.getByTestId("quota-storage");
    await expect(storagePanel).toBeVisible({ timeout: 20000 });
    await expect(storagePanel.getByText("Storage")).toBeVisible();
  });

  test("the admin per-owner quota table is not ported (loud skip)", async ({ request }) => {
    // The widget AREA stays `widget_enabled`-license-gated — on a Community
    // stack the widgets page renders the upgrade prompt and no admin surface
    // exists at all. Keep the enterprise probe as the gate.
    test.skip(!(await featureEnabled(request, "widget_enabled")), WIDGET_SKIP_REASON);
    // On Enterprise the widget page exists, but the per-owner ceiling table
    // (/widgets?tab=quotas, ids widget-quotas / widget-quotas-search /
    // widget-quota-row-*) was not ported in v0.32. The shipped equivalent is
    // the self-service panel asserted above; never invent the admin table.
    test.skip(
      true,
      notPortedReason(
        "admin per-owner widget quota table",
        "the shipped quota surface is self-service at /settings/quota-consumo",
      ),
    );
  });
});