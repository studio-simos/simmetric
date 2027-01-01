import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { DEFAULT_ORG_ID, DEFAULT_ROLE_MENU_SECTIONS, PERMISSION_NAMES, PROVIDER_PRESETS } from "@simmetric-chat/shared";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { mkdir, mkdtemp, writeFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

/**
 * Phase 182 (SAAS-01a/D-01/Pitfall 4b) — default-org membership helper,
 * mirrored inline (seed.ts cannot import src/services per repo layering —
 * 182-RESEARCH Pattern 3 placement rationale). Same shape as
 * organizationService.ensureDefaultOrgMembership:
 *   findFirst live guard → tombstone-resurrect → P2002-tolerant create.
 *
 * NOT a composite-unique upsert: against the partial unique index
 * (WHERE deletedAt IS NULL) Postgres rejects ON CONFLICT arbitration with
 * 42P10 — the resurrect shape is the verified either-branch-safe form.
 */
type SeedPrismaClient = PrismaClient;
async function ensureDefaultOrgMembership(
  db: SeedPrismaClient,
  userId: string,
  roleInOrg: "owner" | "admin" | "member" = "member",
): Promise<void> {
  const live = await db.organizationMember.findFirst({
    where: { organizationId: DEFAULT_ORG_ID, userId, deletedAt: null },
  });
  if (live) return;

  const tombstone = await db.organizationMember.findFirst({
    where: { organizationId: DEFAULT_ORG_ID, userId, deletedAt: { not: null } },
  });
  if (tombstone) {
    try {
      await db.organizationMember.update({
        where: { id: tombstone.id },
        data: { deletedAt: null, roleInOrg }, // re-grant: resurrect honors the caller's role (WR-02/G-182-02)
      });
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err;
    }
    return;
  }

  try {
    await db.organizationMember.create({
      data: { organizationId: DEFAULT_ORG_ID, userId, roleInOrg },
    });
  } catch (err) {
    // P2002 = a concurrent seed/boot raced past its own guard and created or
    // resurrected the row first — the membership exists either way, so a lost
    // race is tolerated, never rethrown (boot seeding runs inside a
    // process.exit(1) try/catch; a rethrow here would crash-loop).
    if ((err as { code?: string }).code !== "P2002") throw err;
    const winner = await db.organizationMember.findFirst({
      where: { organizationId: DEFAULT_ORG_ID, userId, deletedAt: null },
    });
    if (!winner) throw err;
  }
}

/**
 * Verify-only default-org check (Phase 182, SAAS-01a single-ownership):
 * migration M1 owns the organizations row — the seed NEVER inserts it.
 * A missing row means migrations did not run; log the exact remediation as a
 * warning (seed failure is tolerated at boot — docker/entrypoint-server.sh
 * `|| echo WARNING`) but do NOT throw and do NOT upsert.
 */
async function verifyDefaultOrgExists(): Promise<void> {
  const org = await prisma.organization.findUnique({ where: { id: DEFAULT_ORG_ID } });
  if (!org) {
    console.warn(
      `[seed] Default organization row (${DEFAULT_ORG_ID}) NOT found — migrations M1-M4 must run before seeding (prisma migrate deploy). The seed verifies but does NOT create the org (M1 owns the row).`,
    );
  } else {
    console.log("[seed] Default organization verified (M1-owned row present)");
  }
}

// KEEP IN SYNC with PERMISSION_NAMES in @simmetric-chat/shared
// The seed_rbac() SQL procedure is idempotent (ON CONFLICT DO NOTHING on all
// INSERTs). Re-running prisma db seed produces no duplicate permissions or
// role-permission links. The admin role is linked to all 46 PERMISSION_NAMES
// (Phase 190 grew it to 35 with the skill-permission surface; Phase 192 added
// the 36th, dlp:unmask — admin-only by DEFAULT_USER_ROLE exclusion; Phase 195
// added the 37th, mcp:oauth:manage — admin-only by DEFAULT_USER_ROLE
// exclusion; Phase 198 added the 38th/39th, connector:manage + connector:view
// — admin-only by DEFAULT_USER_ROLE exclusion; Phase 202 added the 40th,
// plugins:manage — admin-only by DEFAULT_USER_ROLE exclusion; Phase 206 added
// the 41st, agency:users:manage — non-delegable via DELEGATION_DENYLIST;
// Phase 209 added the 42nd, user:costs:manage — delegable to a Web Agency for
// its own sub-users); the user role is linked to the 16 DEFAULT_USER_ROLE
// permissions (11 base + 4 skill grants — WR-04: skill:delete rides the user
// role too, owner-or-admin still enforced server-side — + the Quick
// 261005-scn widget:manage own-widget grant, quota-gated fail-closed).
// Phase 206 fix: the seed ALSO creates the two remaining DEFAULT_ROLES
// (Utente Cloud = least-privilege cloud landing set; Web Agency = delegation-
// capable set incl. agency:users:manage) — the constants' contract line
// ("seeded on first boot via prisma/seed.ts") was unfulfilled for both,
// leaving a fresh install without a Web Agency role to assign.
export async function seedRbac(): Promise<void> {
  // Build the permission values list from PERMISSION_NAMES (runtime-derived,
  // not hardcoded). Each entry is ('<name>', '<description>').
  const allPermissions = [
    { name: "workspace:read", description: "View workspaces and their contents" },
    { name: "workspace:write", description: "Create and modify workspaces" },
    { name: "workspace:delete", description: "Delete workspaces" },
    { name: "project:read", description: "View projects" },
    { name: "project:write", description: "Create and modify projects" },
    { name: "project:delete", description: "Delete projects" },
    { name: "chat:read", description: "View chats" },
    { name: "chat:write", description: "Send messages in chats" },
    { name: "chat:delete", description: "Delete chats" },
    { name: "document:read", description: "View documents" },
    { name: "document:write", description: "Upload and modify documents" },
    { name: "document:delete", description: "Delete documents" },
    { name: "admin:users", description: "Manage users and their access" },
    { name: "admin:settings", description: "Manage system settings" },
    { name: "admin:roles", description: "Manage roles and permissions" },
    { name: "project:create", description: "Create new projects" },
    { name: "workspace:create", description: "Create new workspaces" },
    { name: "provider:read", description: "View LLM providers" },
    { name: "provider:write", description: "Manage LLM providers" },
    { name: "archive:read", description: "View knowledge archives" },
    { name: "archive:write", description: "Create and modify knowledge archives" },
    { name: "archive:delete", description: "Delete knowledge archives" },
    { name: "backup:destination:read", description: "View backup destinations" },
    { name: "backup:destination:write", description: "Create, modify, and delete backup destinations" },
    { name: "backup:job:read", description: "View backup scheduled jobs" },
    { name: "backup:job:write", description: "Create, modify, toggle, run, and delete backup jobs" },
    { name: "backup:log:read", description: "View backup execution logs and download backup archives" },
    { name: "backup:restore:write", description: "Dry-run and execute restore from a backup log" },
    { name: "memory:read", description: "View per-user per-workspace memories" },
    { name: "memory:write", description: "Create and modify per-user per-workspace memories" },
    { name: "filters:manage", description: "Manage filter plugins (enable/disable)" },
    // Phase 190 (SKIL-01 D-07): skill CRUD permission surface — 32nd–35th.
    // Index-ordered: MUST match PERMISSION_NAMES order (the assert below is
    // index-ordered) and stay at the END of this array.
    { name: "skill:create", description: "Create custom prompt skills" },
    { name: "skill:read", description: "View skills" },
    { name: "skill:write", description: "Create and modify custom skills" },
    { name: "skill:delete", description: "Delete custom skills" },
    // Phase 192 (DLP-04 D-10): document-PII unmask — 36th. Elevated
    // capability: NOT in DEFAULT_USER_ROLE (admin role spreads
    // [...PERMISSION_NAMES] and auto-gains it).
    {
      name: "dlp:unmask",
      description: "Unmask PII placeholders in document previews (elevated)",
    },
    // Phase 195 (MCPO-01 D-15): MCP OAuth management — 37th. Elevated
    // capability: NOT in DEFAULT_USER_ROLE (admin role spreads
    // [...PERMISSION_NAMES] and auto-gains it).
    {
      name: "mcp:oauth:manage",
      description: "Authorize and revoke MCP OAuth connections",
    },
    // Phase 198 (ECCO-01 D-04): external chat-connector CRUD + reads —
    // 38th/39th. Elevated capabilities: NOT in DEFAULT_USER_ROLE (admin role
    // spreads [...PERMISSION_NAMES] and auto-gains both). Index-ordered:
    // MUST match PERMISSION_NAMES order (the assert below is index-ordered).
    {
      name: "connector:manage",
      description: "Manage external chat connectors (CRUD, token, webhook)",
    },
    {
      name: "connector:view",
      description: "View external chat connectors and their status",
    },
    // Phase 202 (PLGM-05 D-08) — 40th: plugin management (install/uninstall/
    // enable/license/restart). Admin-only by DEFAULT_USER_ROLE exclusion —
    // installing server-side plugins executes their code in-process (D6
    // trust model), an elevated admin capability by construction.
    {
      name: "plugins:manage",
      description: "Manage server plugins (install, enable, license, restart)",
    },
    // Phase 206 (AGENCY-03 D-07) — 41st: web-agency sub-user management.
    // Non-delegable (DELEGATION_DENYLIST) — an agency holding it must not
    // re-grant it (2-level hierarchy). Seeded for all roles that spread
    // [...PERMISSION_NAMES]; DEFAULT_USER_ROLE and Utente Cloud exclude it.
    {
      name: "agency:users:manage",
      description: "Create and manage own web-agency sub-users",
    },
    // Phase 209 (COSTS-02/03, D-09) — 42nd: per-user model-pricing config.
    // Regression-gate fix (Phase 211): the dev→main merge bumped PERMISSION_NAMES
    // to 42 (d5451de7) without this twin entry — seed.ts was out of sync.
    // Seeded for roles that spread [...PERMISSION_NAMES]; DEFAULT_USER_ROLE
    // excludes it (delegable to a Web Agency for its own sub-users).
    {
      name: "user:costs:manage",
      description: "Configure per-user cloud-model pricing",
    },
    // Phase 213 (VIS-01/03, D-01) — 43rd: event-log read access. Twin-entry
    // sync fix (Phase 211 precedent, repeated — 215-07 gap-closure runtime
    // precondition): PERMISSION_NAMES bumped to 43 in 213 without this twin —
    // seedRbac threw on the invariant and the e2e runtime could not seed.
    {
      name: "eventlog:read",
      description: "Read the immutable event log (audit surface)",
    },
    // Phase 214 (VIS-04/05, D-01) — 44th: analytics read access. Same
    // twin-entry sync fix as eventlog:read (PERMISSION_NAMES bumped in 214).
    {
      name: "analytics:read",
      description: "Read the analytics dashboard (self and own sub-users)",
    },
    // Quick 261005-scn (WOWN-01, D-02) — 45th: widget-ownership management.
    // Twin-entry sync with PERMISSION_NAMES. The USER role links it
    // (own-widget lifecycle is quota-gated fail-closed, D-03).
    {
      name: "widget:manage",
      description: "Manage owned widgets (create within the assigned ceiling, edit their settings, grant their users)",
    },
    // Phase 221 (PRIVLOG-03/04, D-02) — 46th: privacy-ledger read. Twin-entry
    // sync with PERMISSION_NAMES (missed by 221, surfaced by the v0.29 UAT +
    // map refresh: seed.test 6/6 red on the invariant — the drift made every
    // `npx prisma db seed` runtime (Docker entrypoint, e2e globalSetup) throw
    // mid-seed and skip the steps after seedRbac). Description mirrors the
    // seedService PERMISSION_DESCRIPTIONS entry verbatim.
    {
      name: "privacy:ledger:read",
      description: "View the privacy ledger (what left the system online vs local)",
    },
    // Phase 2 (CORE-04) — 47th and 48th: Web Studio RBAC surface. Twin-entry
    // sync with PERMISSION_NAMES (both invariants below — length AND exact
    // order — enforce it); descriptions mirror the seedService
    // PERMISSION_DESCRIPTIONS entries verbatim.
    {
      name: "webstudio:read",
      description: "View Web Studio projects and the IDE shell",
    },
    {
      name: "webstudio:write",
      description: "Create and modify Web Studio projects",
    },
    // Phase 263 (IMG-01, D-12) — 49th: image generation. Twin-entry sync with
    // PERMISSION_NAMES (index-ordered; the length AND order invariants below
    // enforce it). Description mirrors the seedService PERMISSION_DESCRIPTIONS
    // entry verbatim. Granted to the user + Web Agency roles, never to the
    // least-privilege Utente Cloud.
    {
      name: "image:generate",
      description: "Generate images with configured image providers",
    },
  ];
  // Sanity check: the static list MUST match PERMISSION_NAMES from shared.
  if (allPermissions.length !== PERMISSION_NAMES.length) {
    throw new Error(
      `[seed] seedRbac permission list mismatch: seed.ts has ${allPermissions.length}, PERMISSION_NAMES has ${PERMISSION_NAMES.length}. KEEP IN SYNC with @simmetric-chat/shared.`,
    );
  }
  for (let i = 0; i < PERMISSION_NAMES.length; i++) {
    if (allPermissions[i]!.name !== PERMISSION_NAMES[i]) {
      throw new Error(
        `[seed] seedRbac permission mismatch at index ${i}: seed.ts has "${allPermissions[i]!.name}", PERMISSION_NAMES has "${PERMISSION_NAMES[i]!}". KEEP IN SYNC with @simmetric-chat/shared.`,
      );
    }
  }

  // Build the VALUES list for the INSERT INTO "permissions" statement.
  const permValues = allPermissions
    .map((p) => `('${p.name.replace(/'/g, "''")}', '${p.description.replace(/'/g, "''")}')`)
    .join(", ");

  // The user role permissions (DEFAULT_USER_ROLE.permissions — 11 base entries
  // + the Phase 190 skill grants + the Quick 261005-scn widget:manage grant +
  // the Phase 2 webstudio:read/webstudio:write grants + the Phase 263
  // image:generate grant = 19; mirrors the shared constant, Pitfall 8).
  const userPerms = [
    "workspace:read", "chat:read", "chat:write", "document:read",
    "document:write", "archive:read", "provider:read", "project:create",
    "workspace:create", "memory:read", "memory:write",
    // Phase 190 (SKIL-01 D-07): users manage their own personal skills
    // (create/read/write/delete — WR-04: owner-or-admin is still enforced
    // server-side by the DELETE route; self-service deletion keeps max_skills
    // escapable without admin intervention).
    "skill:create", "skill:read", "skill:write", "skill:delete",
    // Quick 261005-scn (WOWN-01 D-02): own-widget lifecycle (POST within the
    // admin-assigned ceiling — NULL = fail-closed 0; PUT settings; grant
    // per-widget users).
    "widget:manage",
    // Phase 2 (CORE-04): Web Studio — the default user edits their own site.
    "webstudio:read", "webstudio:write",
    // Phase 263 (IMG-01, D-12): image generation — mirrors
    // DEFAULT_USER_ROLE.permissions (drift fails seed.test Test 7).
    "image:generate",
  ];
  const userPermList = userPerms.map((p) => `'${p}'`).join(", ");

  // Phase 206 (CLOUD-01 D-18 / AGENCY-01..03 D-19): the two remaining
  // DEFAULT_ROLES — the constants' contract line says "These are seeded on
  // first boot via prisma/seed.ts", but seed_rbac() created only admin + user:
  // a fresh install had NO "Web Agency" role, so the delegation lattice
  // (validateGrantSet ⊆ sponsor-effective ∖ DELEGATION_DENYLIST) was unreachable
  // without a manual role build via the Roles CRUD. Mirrored inline (same
  // layering rule as userPerms — seed.ts cannot import DEFAULT_ROLES bodies
  // beyond the name/description/isDefault keys it may reference).
  const cloudPerms = [
    "workspace:read", "chat:read", "chat:write", "document:read",
    "document:write", "archive:read", "provider:read", "memory:read",
    "memory:write", "skill:read",
  ];
  const cloudPermList = cloudPerms.map((p) => `'${p}'`).join(", ");
  const webAgencyPerms = [
    "workspace:read", "workspace:write", "chat:read", "chat:write",
    "document:read", "document:write", "archive:read", "archive:write",
    "provider:read", "project:create", "workspace:create", "memory:read",
    "memory:write", "skill:create", "skill:read", "skill:write",
    "skill:delete", "agency:users:manage", "eventlog:read", "analytics:read",
    // Phase 2 (CORE-04): building and editing client sites IS the agency use
    // case — both grants ride the role (delegable, not denylisted).
    "webstudio:read", "webstudio:write",
    // Phase 263 (IMG-01, D-12): agencies build client sites, so they generate
    // their images. Mirrors DEFAULT_WEB_AGENCY_ROLE.permissions.
    "image:generate",
  ];
  const webAgencyPermList = webAgencyPerms.map((p) => `'${p}'`).join(", ");

  const procedureSql = `
CREATE OR REPLACE FUNCTION seed_rbac() RETURNS void AS $$
DECLARE
  admin_role_id TEXT;
  user_role_id TEXT;
  cloud_role_id TEXT;
  web_agency_role_id TEXT;
BEGIN
  -- Idempotent permission inserts (ON CONFLICT DO NOTHING).
  INSERT INTO "permissions" ("name", "description") VALUES
    ${permValues}
  ON CONFLICT ("name") DO NOTHING;

  -- Idempotent role inserts. gen_random_uuid() generates fresh IDs; existing
  -- roles (matched by name) are skipped via ON CONFLICT DO NOTHING.
  INSERT INTO "roles" ("id", "name", "description", "isDefault", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), 'admin', 'Full access to all features and settings', true, now(), now())
  ON CONFLICT ("name") DO NOTHING;
  INSERT INTO "roles" ("id", "name", "description", "isDefault", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), 'user', 'Standard user with limited access', true, now(), now())
  ON CONFLICT ("name") DO NOTHING;
  -- Phase 206 (CLOUD-01 D-18): least-privilege cloud landing role (mirrors
  -- DEFAULT_CLOUD_USER_ROLE verbatim — isDefault true is the registration
  -- landing semantics, NOT uniqueness: both user/cloud carry it).
  INSERT INTO "roles" ("id", "name", "description", "isDefault", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), 'Utente Cloud', 'Cloud user — widget, knowledge/RAG and own memories (least privilege)', true, now(), now())
  ON CONFLICT ("name") DO NOTHING;
  -- Phase 206 (AGENCY-01..03 D-19): delegation-capable agency role (mirrors
  -- DEFAULT_WEB_AGENCY_ROLE — non-admin by construction, agency:users:manage
  -- possessed but NON-delegable via DELEGATION_DENYLIST).
  INSERT INTO "roles" ("id", "name", "description", "isDefault", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), 'Web Agency', 'Web agency — manages its own sub-users within its permission subset', false, now(), now())
  ON CONFLICT ("name") DO NOTHING;

  -- Resolve the role IDs (the rows may pre-exist from a prior seed).
  SELECT "id" INTO admin_role_id FROM "roles" WHERE "name" = 'admin';
  SELECT "id" INTO user_role_id FROM "roles" WHERE "name" = 'user';
  SELECT "id" INTO cloud_role_id FROM "roles" WHERE "name" = 'Utente Cloud';
  SELECT "id" INTO web_agency_role_id FROM "roles" WHERE "name" = 'Web Agency';

  -- Link admin to ALL permissions (idempotent).
  INSERT INTO "role_permissions" ("roleId", "permissionName")
    SELECT admin_role_id, "name" FROM "permissions"
  ON CONFLICT ("roleId", "permissionName") DO NOTHING;

  -- Link user to the DEFAULT_USER_ROLE.permissions subset (idempotent).
  INSERT INTO "role_permissions" ("roleId", "permissionName")
    SELECT user_role_id, "name" FROM "permissions"
    WHERE "name" IN (${userPermList})
  ON CONFLICT ("roleId", "permissionName") DO NOTHING;

  -- Link the cloud landing role to DEFAULT_CLOUD_USER_ROLE.permissions (idempotent).
  INSERT INTO "role_permissions" ("roleId", "permissionName")
    SELECT cloud_role_id, "name" FROM "permissions"
    WHERE "name" IN (${cloudPermList})
  ON CONFLICT ("roleId", "permissionName") DO NOTHING;

  -- Link the web-agency role to DEFAULT_WEB_AGENCY_ROLE.permissions (idempotent).
  -- The delegation lattice stays server-side: grants for sub-users are
  -- validated ⊆ (role defaults ∪ overrides) ∖ DELEGATION_DENYLIST by
  -- validateGrantSet — the seeded list is the agency's OWN effective set,
  -- never a permission the role could delegate beyond it.
  INSERT INTO "role_permissions" ("roleId", "permissionName")
    SELECT web_agency_role_id, "name" FROM "permissions"
    WHERE "name" IN (${webAgencyPermList})
  ON CONFLICT ("roleId", "permissionName") DO NOTHING;
END;
$$ LANGUAGE plpgsql;`;

  await prisma.$executeRawUnsafe(procedureSql);
  await prisma.$executeRaw`SELECT seed_rbac()`;
  console.log(`[seed] Seeded RBAC via seed_rbac() procedure (${allPermissions.length} permissions, admin=all, user=${userPerms.length}, cloud=${cloudPerms.length}, web-agency=${webAgencyPerms.length})`);
}

async function seedMenuSections() {
  for (const [roleName, sections] of Object.entries(DEFAULT_ROLE_MENU_SECTIONS)) {
    const role = await prisma.role.findUnique({ where: { name: roleName } });
    if (!role) {
      console.warn(`[seed] Role "${roleName}" not found, skipping menu sections`);
      continue;
    }

    for (const section of sections) {
      await prisma.roleMenuSection.upsert({
        where: {
          roleId_menuSection: {
            roleId: role.id,
            menuSection: section,
          },
        },
        update: {},
        create: {
          roleId: role.id,
          menuSection: section,
        },
      });
    }

    console.log(`[seed] Seeded ${sections.length} menu sections for role "${roleName}"`);
  }
}

// D-15 approved curated entries (MCP-06) — real URLs, mixed tiers.
//
// quick 261117-mcp-catalog (debug marketplace-dead-mcp-entries): the 12
// hand-written placeholder entries that D-16 AUGMENT had kept are GONE. They
// were never validated (11 hostnames DNS NXDOMAIN, mcp.postman.com/sse HTTP
// 404) and the marketplace presented them as installable/healthy. The
// corresponding rows are soft-deleted by migration
// 20261117120100_mcp_catalog_dead_placeholders_soft_delete.
//
// Runtime/admin-owned fields (installCount, healthStatus, consecutiveFailures,
// lastHealthCheck) are intentionally absent from this array — they are NOT
// seeded at bootstrap per D-03 (air-gap: no phone-home).
//
// quick 261117-s7p: seven curated endpoints were re-verified on 2026-11-17
// (401 = reachable/auth required, 200 = live MCP) and moved from retired
// `/sse` to `/mcp` + streamable-http. Existing databases pick the change up
// through the upsert update arm below on the next `prisma db seed` — the
// Docker entrypoint runs it on every boot.
export const MCP_CATALOG_ENTRIES = [
    // ─── D-15 approved curated entries (MCP-06) — real URLs, mixed tiers ───
    // Phase 293 (MCP-03, D-12/D-15): categories use the canonical kebab-case
    // vocabulary (productivity, communication, software-development, design,
    // data-analytics, marketing, payments, project-management, storage-files,
    // observability, database, search, documentation, security, ai-models,
    // other) and every entry carries an explicit availabilityStatus.
    {
      id: "b1e3f4a2-0013-4000-8000-000000000013",
      name: "GitHub",
      url: "https://api.githubcopilot.com/mcp",
      transportType: "streamable-http",
      description: "Official GitHub MCP server for repository management, issues, pull requests, code search, and file operations via the GitHub Copilot endpoint.",
      category: "software-development",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "GitHub",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0014-4000-8000-000000000014",
      name: "Stripe",
      url: "https://mcp.stripe.com/",
      transportType: "streamable-http",
      description: "Official Stripe MCP server for payment operations, customer management, subscription handling, and transaction queries.",
      category: "payments",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Stripe",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0015-4000-8000-000000000015",
      name: "Cloudflare Workers",
      url: "https://bindings.mcp.cloudflare.com/mcp",
      transportType: "streamable-http",
      description: "Official Cloudflare MCP server for managing Workers, KV stores, R2 buckets, D1 databases, and edge deployments.",
      category: "software-development",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Cloudflare",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0016-4000-8000-000000000016",
      name: "Cloudflare Observability",
      url: "https://observability.mcp.cloudflare.com/mcp",
      transportType: "streamable-http",
      description: "Official Cloudflare observability MCP server for querying analytics, logs, traffic metrics, and security events across Cloudflare services.",
      category: "observability",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Cloudflare",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0017-4000-8000-000000000017",
      name: "Notion",
      url: "https://mcp.notion.com/sse",
      transportType: "sse",
      description: "Official Notion MCP server for searching, reading, creating, and updating pages, databases, and blocks within Notion workspaces.",
      category: "project-management",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Notion",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0018-4000-8000-000000000018",
      name: "Linear",
      url: "https://mcp.linear.app/mcp",
      transportType: "streamable-http",
      description: "Official Linear MCP server for managing issues, projects, cycles, and labels. Supports search, creation, and status updates for agile workflows.",
      category: "project-management",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Linear",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0019-4000-8000-000000000019",
      name: "Sentry",
      url: "https://mcp.sentry.dev/mcp",
      transportType: "streamable-http",
      description: "Official Sentry MCP server for retrieving error events, stack traces, release information, and performance metrics from Sentry projects.",
      category: "software-development",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Sentry",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0020-4000-8000-000000000020",
      name: "Supabase",
      url: "https://mcp.supabase.com/mcp",
      transportType: "streamable-http",
      description: "Official Supabase MCP server for managing PostgreSQL databases, auth providers, storage buckets, and edge functions on the Supabase platform.",
      category: "database",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Supabase",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0021-4000-8000-000000000021",
      name: "Google Maps",
      url: "https://mapstools.googleapis.com/mcp",
      transportType: "streamable-http",
      description: "Official Google Maps MCP server for geocoding, reverse geocoding, directions, places search, and distance matrix queries.",
      category: "search",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0022-4000-8000-000000000022",
      name: "Google BigQuery",
      url: "https://bigquery.googleapis.com/mcp",
      transportType: "streamable-http",
      description: "Official Google BigQuery MCP server for running SQL queries, exploring datasets, managing tables, and analyzing large-scale data warehouses.",
      category: "data-analytics",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0023-4000-8000-000000000023",
      name: "Hugging Face",
      url: "https://hf.co/mcp",
      transportType: "streamable-http",
      description: "Verified community MCP server for browsing Hugging Face models, datasets, and Spaces. Supports model search, metadata retrieval, and inference endpoints.",
      category: "ai-models",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Hugging Face",
      authType: "none",
      oauthProvider: null,
      verificationTier: "verified_community",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0024-4000-8000-000000000024",
      name: "Exa Search",
      url: "https://mcp.exa.ai/mcp",
      transportType: "streamable-http",
      description: "Verified community MCP server for Exa AI-powered web search. Provides real-time search results, content extraction, and similarity-based queries.",
      category: "search",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Exa",
      authType: "none",
      oauthProvider: null,
      verificationTier: "verified_community",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0025-4000-8000-000000000025",
      name: "DeepWiki",
      url: "https://mcp.deepwiki.com/mcp",
      transportType: "streamable-http",
      description: "Verified community MCP server for DeepWiki documentation RAG. Queries wiki-style documentation across open-source repositories with semantic search.",
      category: "documentation",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Cognition Labs",
      authType: "none",
      oauthProvider: null,
      verificationTier: "verified_community",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0026-4000-8000-000000000026",
      name: "Cloudflare Docs",
      url: "https://docs.mcp.cloudflare.com/mcp",
      transportType: "streamable-http",
      description: "Verified community MCP server for Cloudflare documentation. Provides searchable access to Cloudflare product docs, API references, and integration guides.",
      category: "documentation",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Cloudflare",
      authType: "none",
      oauthProvider: null,
      verificationTier: "verified_community",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0027-4000-8000-000000000027",
      name: "Semgrep",
      url: "https://mcp.semgrep.ai/mcp",
      transportType: "streamable-http",
      description: "Verified community MCP server for Semgrep static analysis (SAST). Scans code for security vulnerabilities, code quality issues, and compliance violations.",
      category: "security",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Semgrep",
      authType: "none",
      oauthProvider: null,
      verificationTier: "verified_community",
      lastCommitDate: new Date("2026-07-01T00:00:00.000Z"),
      headers: "{}",
    },
    // ─── Wave 1 usable providers (Phase 293 MCP-03, D-12) — IDs 0028..0039 ───
    // Official MCP endpoints verified live on 2027-01-01 (Google Workspace
    // guide; protected-resource metadata for Canva, Slack, Zoom, Higgsfield,
    // Lovable; Dropbox endpoint). Every entry is authType "oauth" so the
    // install copies oauthProvider and skips the anonymous auto-connect.
    {
      id: "b1e3f4a2-0028-4000-8000-000000000028",
      name: "Gmail",
      url: "https://gmailmcp.googleapis.com/mcp/v1",
      transportType: "streamable-http",
      description: "Official Google Workspace MCP server for Gmail: search, read, and manage mailbox messages and threads.",
      category: "communication",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "oauth",
      oauthProvider: "google",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0029-4000-8000-000000000029",
      name: "Google Drive",
      url: "https://drivemcp.googleapis.com/mcp/v1",
      transportType: "streamable-http",
      description: "Official Google Workspace MCP server for Google Drive: search, list, read, and manage files and folders.",
      category: "storage-files",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "oauth",
      oauthProvider: "google",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0030-4000-8000-000000000030",
      name: "Google Docs",
      url: "https://docsmcp.googleapis.com/mcp/v1",
      transportType: "streamable-http",
      description: "Official Google Workspace MCP server for Google Docs: read and work with document content.",
      category: "documentation",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "oauth",
      oauthProvider: "google",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0031-4000-8000-000000000031",
      name: "Google Sheets",
      url: "https://sheetsmcp.googleapis.com/mcp/v1",
      transportType: "streamable-http",
      description: "Official Google Workspace MCP server for Google Sheets: read and work with spreadsheet data.",
      category: "productivity",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "oauth",
      oauthProvider: "google",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0032-4000-8000-000000000032",
      name: "Google Slides",
      url: "https://slidesmcp.googleapis.com/mcp/v1",
      transportType: "streamable-http",
      description: "Official Google Workspace MCP server for Google Slides: read and work with presentation content.",
      category: "productivity",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "oauth",
      oauthProvider: "google",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0033-4000-8000-000000000033",
      name: "Google Calendar",
      url: "https://calendarmcp.googleapis.com/mcp/v1",
      transportType: "streamable-http",
      description: "Official Google Workspace MCP server for Google Calendar: find, read, and manage calendar events.",
      category: "productivity",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Google",
      authType: "oauth",
      oauthProvider: "google",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0034-4000-8000-000000000034",
      name: "Dropbox",
      url: "https://mcp.dropbox.com/mcp",
      transportType: "streamable-http",
      description: "Official Dropbox MCP server for searching, reading, and managing files and folders in Dropbox.",
      category: "storage-files",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Dropbox",
      authType: "oauth",
      oauthProvider: "dropbox",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0035-4000-8000-000000000035",
      name: "Canva",
      url: "https://api.canva.com/connect/v1/mcp",
      transportType: "streamable-http",
      description: "Official Canva MCP server for searching, reading, and working with Canva designs, folders, assets, and brand templates.",
      category: "design",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Canva",
      authType: "oauth",
      oauthProvider: "canva",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0036-4000-8000-000000000036",
      name: "Slack MCP",
      url: "https://mcp.slack.com/mcp",
      transportType: "streamable-http",
      description: "Official Slack MCP server for searching and reading messages, channels, files, and users across a Slack workspace.",
      category: "communication",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Slack",
      authType: "oauth",
      oauthProvider: "slack_mcp",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0037-4000-8000-000000000037",
      name: "Zoom",
      url: "https://mcp.zoom.us/mcp/zoom/streamable",
      transportType: "streamable-http",
      description: "Official Zoom MCP server for searching and managing meetings, recordings, documents, and workflows.",
      category: "communication",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Zoom",
      authType: "oauth",
      oauthProvider: "zoom",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0038-4000-8000-000000000038",
      name: "Higgsfield",
      url: "https://mcp.higgsfield.ai/mcp",
      transportType: "streamable-http",
      description: "Official Higgsfield MCP server for AI image and video generation workflows.",
      category: "ai-models",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Higgsfield",
      authType: "oauth",
      oauthProvider: "higgsfield",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0039-4000-8000-000000000039",
      name: "Lovable",
      url: "https://mcp.lovable.dev",
      transportType: "streamable-http",
      description: "Official Lovable MCP server for creating and managing Lovable projects and workspaces.",
      category: "software-development",
      availabilityStatus: "available",
      availabilityNote: null,
      version: "1.0.0",
      author: "Lovable",
      authType: "oauth",
      oauthProvider: "lovable",
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    // ─── Wave 2 not ready (Phase 293 MCP-03, D-12) — IDs 0040..0049 ───
    // Honest availabilityStatus + English explanation; url is the official
    // documentation page, NEVER an installable partner MCP endpoint.
    {
      id: "b1e3f4a2-0040-4000-8000-000000000040",
      name: "Booking.com",
      url: "https://developers.booking.com/mcp-server/docs/about",
      transportType: "streamable-http",
      description: "Booking.com travel partner MCP server for accommodation search and booking operations.",
      category: "other",
      availabilityStatus: "partner_gated",
      availabilityNote: "Booking.com's MCP server is available only to approved Demand API partners under a commercial agreement. Partner credentials and allowlisting are required before this endpoint can be used.",
      version: "1.0.0",
      author: "Booking.com",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0041-4000-8000-000000000041",
      name: "Google Analytics",
      url: "https://developers.google.com/analytics/devguides/MCP",
      transportType: "streamable-http",
      description: "Google Analytics MCP server for querying reports and exploring analytics data.",
      category: "data-analytics",
      availabilityStatus: "self_hosted",
      availabilityNote: "Google does not publish a hosted Google Analytics MCP server. Use Google's self-hosted reference server, which you run with your own Google Cloud project and OAuth client credentials.",
      version: "1.0.0",
      author: "Google",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0042-4000-8000-000000000042",
      name: "iCloud Calendar",
      url: "https://support.apple.com/guide/icloud/welcome/icloud",
      transportType: "streamable-http",
      description: "iCloud Calendar MCP integration for reading and managing calendars hosted on iCloud.",
      category: "productivity",
      availabilityStatus: "self_hosted",
      availabilityNote: "Apple provides no hosted MCP server for iCloud Calendar. A community or self-hosted bridge using an Apple ID app-specific password over CalDAV is required.",
      version: "1.0.0",
      author: "Apple",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0043-4000-8000-000000000043",
      name: "iCloud Mail",
      url: "https://support.apple.com/guide/icloud/welcome/icloud",
      transportType: "streamable-http",
      description: "iCloud Mail MCP integration for searching and managing mail hosted on iCloud.",
      category: "communication",
      availabilityStatus: "self_hosted",
      availabilityNote: "Apple provides no hosted MCP server for iCloud Mail. A self-hosted bridge using an Apple ID app-specific password over IMAP and SMTP is required.",
      version: "1.0.0",
      author: "Apple",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0044-4000-8000-000000000044",
      name: "Figma",
      url: "https://developers.figma.com/docs/figma-mcp-server/",
      transportType: "streamable-http",
      description: "Figma MCP server for reading design files, components, variables, and code context from Figma.",
      category: "design",
      availabilityStatus: "partner_gated",
      availabilityNote: "Figma's remote MCP server is gated behind the Dev Mode MCP server and partner allowlist. Access requires an eligible Figma plan and client approval.",
      version: "1.0.0",
      author: "Figma",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0045-4000-8000-000000000045",
      name: "Skyscanner",
      url: "https://developers.skyscanner.net/docs/mcp-server",
      transportType: "streamable-http",
      description: "Skyscanner MCP server for travel partner flight and accommodation search.",
      category: "other",
      availabilityStatus: "partner_gated",
      availabilityNote: "Skyscanner's MCP server is limited to approved travel partners with API credentials. Partner onboarding is required before use.",
      version: "1.0.0",
      author: "Skyscanner",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0046-4000-8000-000000000046",
      name: "LinkedIn",
      url: "https://learn.microsoft.com/en-us/linkedin/shared/authentication/getting-access",
      transportType: "streamable-http",
      description: "LinkedIn MCP integration for reading profile and organization content through LinkedIn APIs.",
      category: "communication",
      availabilityStatus: "partner_gated",
      availabilityNote: "LinkedIn does not offer a public MCP server; API access is restricted to partners approved through LinkedIn's partner program.",
      version: "1.0.0",
      author: "LinkedIn",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0047-4000-8000-000000000047",
      name: "Etsy",
      url: "https://developers.etsy.com/documentation/",
      transportType: "streamable-http",
      description: "Etsy MCP integration for managing shop listings and orders through the Etsy Open API.",
      category: "other",
      availabilityStatus: "unavailable",
      availabilityNote: "Etsy does not publish an MCP server for its API. No hosted endpoint is available; a custom integration against the Etsy Open API v3 would be required.",
      version: "1.0.0",
      author: "Etsy",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0048-4000-8000-000000000048",
      name: "Spotify",
      url: "https://developer.spotify.com/documentation/web-api",
      transportType: "streamable-http",
      description: "Spotify MCP integration for searching and controlling playback of music content.",
      category: "other",
      availabilityStatus: "partner_gated",
      availabilityNote: "Spotify's MCP integration is a limited pilot available to selected partners and clients only. General developer access is not offered.",
      version: "1.0.0",
      author: "Spotify",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
    {
      id: "b1e3f4a2-0049-4000-8000-000000000049",
      name: "Trip.com",
      url: "https://developer.trip.com/",
      transportType: "streamable-http",
      description: "Trip.com MCP integration for travel search and booking operations.",
      category: "other",
      availabilityStatus: "unavailable",
      availabilityNote: "Trip.com's MCP endpoint is currently anonymous (no OAuth) under a temporary service notice and exposes no OAuth authorization server, so it cannot be installed as an OAuth provider yet.",
      version: "1.0.0",
      author: "Trip.com",
      authType: "none",
      oauthProvider: null,
      verificationTier: "official",
      lastCommitDate: new Date("2027-01-01T00:00:00.000Z"),
      headers: "{}",
    },
  ];

// D-04 / D-13: the upsert update branch MUST NOT include deletedAt,
// installCount, healthStatus, lastHealthCheck, lastHealthError or
// consecutiveFailures — deletedAt is the admin soft-delete tombstone and the
// rest are admin/runtime-owned fields. Re-seeding must not clobber them.
export async function seedCatalogEntries(
  prismaClient?: { mcpCatalogEntry: { upsert: (args: unknown) => Promise<unknown> } },
) {
  const client = prismaClient || prisma;
  for (const entry of MCP_CATALOG_ENTRIES) {
    await client.mcpCatalogEntry.upsert({
      where: { id: entry.id },
      update: {
        name: entry.name,
        url: entry.url,
        transportType: entry.transportType,
        description: entry.description,
        category: entry.category,
        availabilityStatus: entry.availabilityStatus,
        availabilityNote: entry.availabilityNote,
        version: entry.version,
        author: entry.author,
        authType: entry.authType,
        oauthProvider: entry.oauthProvider,
        verificationTier: entry.verificationTier,
        lastCommitDate: entry.lastCommitDate,
        headers: entry.headers,
      },
      create: {
        id: entry.id,
        name: entry.name,
        url: entry.url,
        transportType: entry.transportType,
        description: entry.description,
        category: entry.category,
        availabilityStatus: entry.availabilityStatus,
        availabilityNote: entry.availabilityNote,
        version: entry.version,
        author: entry.author,
        authType: entry.authType,
        oauthProvider: entry.oauthProvider,
        verificationTier: entry.verificationTier,
        lastCommitDate: entry.lastCommitDate,
        headers: entry.headers,
      },
    });
  }

  console.log(`[seed] Seeded ${MCP_CATALOG_ENTRIES.length} MCP catalog entries`);
}

// Provider preset catalog (quick task 260723-ps2). Idempotent upsert by slug.
// The update branch intentionally excludes no fields — preset constants are
// author-controlled and re-seeding should refresh name/baseUrl/defaultModel/
// docsUrl/description when the constants file changes. There are no
// admin/runtime-owned fields on ProviderPreset (unlike McpCatalogEntry which
// has installCount/healthStatus).
export async function seedProviderPresets(
  prismaClient?: { providerPreset: { upsert: (args: unknown) => Promise<unknown> } },
) {
  const client = prismaClient || prisma;
  for (const preset of PROVIDER_PRESETS) {
    await client.providerPreset.upsert({
      where: { slug: preset.id },
      update: {
        name: preset.name,
        type: preset.type,
        baseUrl: preset.baseUrl,
        defaultModel: preset.defaultModel,
        authMethod: preset.authMethod,
        docsUrl: preset.docsUrl,
        requiresOAuth: preset.requiresOAuth,
        category: preset.category,
        description: preset.description,
      },
      create: {
        slug: preset.id,
        name: preset.name,
        type: preset.type,
        baseUrl: preset.baseUrl,
        defaultModel: preset.defaultModel,
        authMethod: preset.authMethod,
        docsUrl: preset.docsUrl,
        requiresOAuth: preset.requiresOAuth,
        category: preset.category,
        description: preset.description,
      },
    });
  }

  console.log(`[seed] Seeded ${PROVIDER_PRESETS.length} provider presets`);
}

async function seedSystemConfig() {
  const defaults: Record<string, string> = {
    LLM_PROVIDER: "ollama",
    LLM_MODEL: "gemma4:latest",
    LLM_TEMPERATURE: "0.7",
    LLM_MAX_TOKENS: "4096",
    EMBEDDING_PROVIDER: "local",
    EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
    VECTOR_DB_PROVIDER: "lancedb",
    // Phase 184 (SAAS-03) — storage provider defaults (D-01). Same 6 keys as
    // CONFIG_DEFAULTS; the inline find-first-then-write loop below handles
    // idempotency. Do NOT import src/services here (seed runs standalone via
    // tsx — the 183-02 layering doctrine).
    STORAGE_PROVIDER: "localfs",
    S3_ENDPOINT: "",
    S3_BUCKET: "",
    S3_REGION: "",
    S3_ACCESS_KEY_ID: "",
    S3_SECRET_ACCESS_KEY: "",
    SERVER_PORT: "3000",
    COLLECTOR_PORT: "3210",
    SESSION_EXPIRY: "86400000",
    // Phase 288 (D-02): matches CONFIG_DEFAULTS.ALLOW_REGISTRATION ("false").
    ALLOW_REGISTRATION: "false",
    DISABLE_TELEMETRY: "true",
    BRANDING_APP_NAME: "Simmetric Chat",
    BRANDING_PRIMARY_COLOR: "#973C00",
  };

  for (const [key, value] of Object.entries(defaults)) {
    // Phase 183 (SAAS-02): inline find-first-then-write (no settings-service
    // import — seed runs standalone via tsx and constructs its own
    // PrismaClient; the shape is the requirement, mirroring seedConfigDefaults'
    // create-only-if-missing semantics via the empty-update equivalent:
    // an existing row is left untouched). Global rows — explicit null-org
    // filter keeps the read composite-unique-safe (Plan-03 swap).
    const existing = await prisma.systemConfig.findFirst({
      where: { key, organizationId: null },
    });
    if (existing) continue; // Don't override user-set values
    try {
      await prisma.systemConfig.create({
        data: { key, value, organizationId: null },
      });
    } catch (err) {
      // P2002 tolerance (concurrent re-seed): another process won the create
      // race — the row exists, keep the user-set value.
      if ((err as { code?: string }).code !== "P2002") throw err;
    }
  }

  console.log(`[seed] Seeded ${Object.keys(defaults).length} default config entries`);
}

async function seedServiceAccount() {
  const existing = await prisma.user.findFirst({
    where: {
      OR: [
        { email: "widget@simmetric-chat.local" },
        { username: "widget-service" },
      ],
    },
  });
  if (existing) {
    // WR-01/G-182-01 self-heal: idempotent — repairs a crashed create→membership window.
    await ensureDefaultOrgMembership(prisma, existing.id, "member");
    console.log("[seed] Service account already exists, skipping");
    return;
  }

  const SALT_ROUNDS = 12;
  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  // The widget service account authenticates via API key, never via password
  // login — seed a crypto-random secret that is never logged or disclosed.
  const passwordHash = await bcrypt.hash(
    crypto.randomBytes(32).toString("hex"),
    salt,
  );

  const user = await prisma.user.create({
    data: {
      username: "widget-service",
      email: "widget@simmetric-chat.local",
      passwordHash,
      salt,
    },
  });

  // Phase 182 (Pitfall 4b): service account gets default-org membership at creation.
  await ensureDefaultOrgMembership(prisma, user.id, "member");

  console.log(`[seed] Created service account: ${user.email}`);
}

/**
 * Published bootstrap admin credential. Like the demo credential it must never
 * be a standing account: the admin is created for development convenience only,
 * and a production install must never keep the published literal.
 */
const ADMIN_DEFAULT_PASSWORD = "admin123";

export async function seedAdminUser(): Promise<void> {
  const isProduction = process.env.NODE_ENV === "production";
  const existing = await prisma.user.findFirst({
    where: {
      OR: [
        { email: "admin@simmetric-chat.local" },
        { username: "admin" },
      ],
    },
  });
  if (existing) {
    // WR-01/G-182-01 self-heal: idempotent — repairs a crashed create→membership
    // window. The handle match (email OR username) can also catch an unrelated
    // account, so never promote blindly: grant "admin" only when the user
    // actually holds the admin role (matches the create-path grant); any other
    // handle holder heals as a plain member — mirrors seedService.ts's
    // deliberately conservative handle-taken choice (182-REVIEW WR-01).
    const holdsAdminRole = await prisma.userRole.findFirst({
      where: { userId: existing.id, role: { name: "admin" } },
    });
    await ensureDefaultOrgMembership(prisma, existing.id, holdsAdminRole ? "admin" : "member");

    // A production install that still authenticates admin/admin123 is a
    // published-credential hole. Unlike the demo row this account may be the
    // operator's only way in, so it is NOT disabled: it is rotated to a random
    // one-time password (logged once) and flagged for rotation. The published
    // literal stops working immediately; the operator stays recoverable.
    const carriesPublishedPassword =
      Boolean(existing.passwordHash) &&
      (await bcrypt.compare(ADMIN_DEFAULT_PASSWORD, existing.passwordHash));
    // No role gate: a 7-character password cannot be set through the API (min
    // 8), so an admin123 hash can only have come from this seed. Rotating it
    // is always safe and closes the published credential even if the account
    // was later demoted.
    if (carriesPublishedPassword && isProduction) {
      const salt = await bcrypt.genSalt(SALT_ROUNDS);
      const newPassword = crypto.randomBytes(12).toString("base64url");
      const passwordHash = await bcrypt.hash(newPassword, salt);
      // The one-time password must not go to the log sink. Write it to a
      // 0600 file created O_EXCL inside a private 0700 directory (the app data
      // dir when SIM_BOOTSTRAP_DIR is set, else a fresh mkdtemp). If no private
      // location works, do NOT rotate — the entrypoint ignores a failed seed,
      // so aborting would not fail closed either, and an unrecoverable random
      // password would lock the operator out. The skip is loud and actionable.
      const passwordFile = await writeBootstrapPassword(newPassword);
      if (!passwordFile) {
        console.error(
          "[seed] Could not persist the one-time admin password to any location — refusing to rotate " +
            "(the account would be unrecoverable). Fix the directory permissions and restart.",
        );
        return;
      }
      const { count } = await prisma.user.updateMany({
        where: {
          id: existing.id,
          passwordHash: existing.passwordHash,
          disabledAt: existing.disabledAt ?? null,
        },
        data: { passwordHash, salt, mustChangePassword: true, tokensValidAfter: new Date() },
      });
      if (count === 0) {
        await unlink(passwordFile).catch(() => undefined);
        console.log("[seed] Admin user changed concurrently — left untouched");
        return;
      }
      await invalidateAuthCacheInSeed(existing.id);
      console.warn(
        `[seed] Production install — the admin account still used the published default password. ` +
          `It was rotated to a random one-time password written to ${passwordFile} (mode 0600). ` +
          `Read it, change it at first login (mustChangePassword=true), then delete the file. ` +
          `Any JWT issued under the published default password is now revoked (tokensValidAfter).`,
      );
      return;
    }

    console.log("[seed] Admin user already exists, skipping");
    return;
  }

  const adminRole = await prisma.role.findUnique({ where: { name: "admin" } });
  if (!adminRole) {
    console.warn("[seed] Admin role not found, cannot seed admin user");
    return;
  }

  // Production installs must be provisioned by the setup wizard or by
  // seedService's bootstrap admin (SEED_ADMIN_PASSWORD). Never create the
  // published literal on a production boot.
  if (isProduction) {
    console.log(
      '[seed] Production install — skipping the hardcoded admin seed (the setup wizard or SEED_ADMIN_PASSWORD owns admin creation)',
    );
    return;
  }

  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(ADMIN_DEFAULT_PASSWORD, salt);

  const user = await prisma.user.create({
    data: {
      username: "admin",
      email: "admin@simmetric-chat.local",
      passwordHash,
      salt,
      mustChangePassword: true,
    },
  });

  await prisma.userRole.create({
    data: {
      userId: user.id,
      roleId: adminRole.id,
    },
  });

  // Phase 182 (Pitfall 4b): admin gets default-org membership (role admin —
  // matches the seeded admin role; owner assignment is Phase 185 provisioning).
  await ensureDefaultOrgMembership(prisma, user.id, "admin");

  console.log(
    `[seed] Created admin user (username: "admin", password: "${ADMIN_DEFAULT_PASSWORD}") — mustChangePassword=true, rotation forced at first login`,
  );
}

/**
 * Published demo credential (development convenience). It must never become a
 * standing account: the demo user is created with mustChangePassword=true so
 * the first login forces a rotation, and it is never created on a production
 * install — docker/entrypoint-server.sh runs `npx prisma db seed` on every
 * boot, and a known password is reachable even when the rotation flag is set
 * (POST /api/auth/set-initial-password requires no current password).
 *
 * `mustChangePassword` is advisory: authMiddleware enforces `disabledAt`, not
 * the rotation flag. A pre-fix production row that still carries this literal
 * is therefore DISABLED and rehashed with a random secret, not merely flagged.
 */
const DEMO_USER_PASSWORD = "user123";
const SALT_ROUNDS = 12;

/**
 * Drop any cached auth context for a user. seed.ts is a standalone process that
 * cannot import src/services (repo layering), so this mirrors authService's
 * `auth:user:{id}` key directly. Without it a server that is already running
 * when `db:seed` executes would keep serving the pre-disable cached user for up
 * to SESSION_EXPIRY. Non-blocking: an unreachable Redis must not fail the seed.
 */
async function invalidateAuthCacheInSeed(userId: string): Promise<void> {
  if (!process.env.REDIS_URL) return;
  const { default: Redis } = await import("ioredis");
  const client = new Redis(process.env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  const key = `auth:user:${userId}`;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const delWithRetry = async (attempts: number): Promise<boolean> => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        await client.del(key);
        return true;
      } catch {
        await sleep(100 * 2 ** attempt);
      }
    }
    return false;
  };
  try {
    await client.connect();
    const cleared = await delWithRetry(3);
    if (!cleared) {
      // The DB row is already neutralized; only the cached auth context is
      // stale. Failing the seed here would block a container boot over a
      // cache that self-heals at SESSION_EXPIRY, so this is loud, not fatal.
      console.error(
        `[seed] Could not clear the auth cache entry ${key} after 3 attempts — ` +
          `a process already serving requests may accept the pre-neutralization user until the cache TTL expires.`,
      );
      return;
    }
    // Read-through repopulation window: a request that loaded the row BEFORE
    // the update can write it back after our first DEL. One delayed second
    // DEL closes that window (the row now carries the neutralized state).
    await sleep(150);
    await delWithRetry(1);
    console.log("[seed] Cleared the auth cache entry for the neutralized user");
  } catch (err: unknown) {
    console.error(
      "[seed] Auth cache invalidation failed (non-blocking):",
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    client.disconnect();
  }
}

/**
 * Persist a one-time password for the operator, never to the log sink.
 *
 * A credential must never land at a predictable path in a shared directory:
 * another local user could pre-create a symlink there and read it. Prefer the
 * app's 0700 data dir (the desktop passes `SIM_BOOTSTRAP_DIR`), otherwise a
 * fresh 0700 `mkdtemp` under the OS temp dir. The file is created with
 * O_EXCL (`flag: "wx"`) so an existing entry is never followed or overwritten.
 * Returns the path actually written, or null.
 */
async function writeBootstrapPassword(password: string): Promise<string | null> {
  const dirs: string[] = [];
  const configured = process.env.SIM_BOOTSTRAP_DIR;
  if (configured) dirs.push(configured);
  try {
    dirs.push(await mkdtemp(path.join(os.tmpdir(), "simmetric-bootstrap-")));
  } catch {
    // no private temp dir available — fall through to the error below
  }

  for (const dir of dirs) {
    try {
      if (dir === configured) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
      }
      const name = `admin-password-${crypto.randomBytes(8).toString("hex")}`;
      const file = path.join(dir, name);
      await writeFile(file, `${password}\n`, { mode: 0o600, flag: "wx" });
      return file;
    } catch {
      // try the next location
    }
  }
  return null;
}

export async function seedUserUser(): Promise<void> {
  const isProduction = process.env.NODE_ENV === "production";
  const existing = await prisma.user.findFirst({
    where: {
      OR: [
        { email: "user@simmetric-chat.local" },
        { username: "user" },
      ],
    },
  });
  if (existing) {
    // WR-01/G-182-01 self-heal: idempotent — repairs a crashed create→membership window.
    await ensureDefaultOrgMembership(prisma, existing.id, "member");
    // The stored hash still matches the published literal. An account whose
    // password changed belongs to a real user and is left untouched.
    const carriesPublishedPassword =
      Boolean(existing.passwordHash) &&
      (await bcrypt.compare(DEMO_USER_PASSWORD, existing.passwordHash));

    if (carriesPublishedPassword && isProduction) {
      // Neutralize — never merely flag. A rotated-but-unused flag would still
      // leave the published password authenticating over the API, so replace
      // the hash with a random secret. Rehash even when the row is already
      // disabled: a later re-enable must not restore the known literal.
      const salt = await bcrypt.genSalt(SALT_ROUNDS);
      const passwordHash = await bcrypt.hash(
        crypto.randomBytes(32).toString("hex"),
        salt,
      );
      // Compare-and-swap: rewrite only the row the compare actually saw. If a
      // concurrent password change moved the hash, count is 0 and the row is
      // left alone instead of clobbering a real user's credential.
      const { count } = await prisma.user.updateMany({
        where: {
          id: existing.id,
          passwordHash: existing.passwordHash,
          disabledAt: existing.disabledAt ?? null,
        },
        data: {
          passwordHash,
          salt,
          mustChangePassword: true,
          // Credential epoch stamped with the hash: any JWT minted under the
          // published default is dead even if the row is later re-enabled.
          tokensValidAfter: new Date(),
          ...(existing.disabledAt ? {} : { disabledAt: new Date() }),
        },
      });
      if (count === 0) {
        console.log("[seed] Demo user changed concurrently — left untouched");
        return;
      }
      await invalidateAuthCacheInSeed(existing.id);
      console.log(
        '[seed] Production install — neutralized the demo user (username: "user") whose password was still the published default',
      );
      return;
    }

    if (carriesPublishedPassword && !existing.mustChangePassword) {
      // Non-production self-heal for installs seeded before the rotation flag
      // existed: force the first-login rotation.
      await prisma.user.update({
        where: { id: existing.id },
        data: { mustChangePassword: true },
      });
      console.log(
        "[seed] Existing demo user still carries the published default password — mustChangePassword=true, rotation forced at first login",
      );
    } else {
      console.log("[seed] Demo user already exists, skipping");
    }
    return;
  }

  // Never create the published demo credential on a production install. The
  // production image sets NODE_ENV=production and its entrypoint seeds on
  // every container boot; any other value (development/test, or unset for a
  // local `pnpm db:seed`) keeps the demo account available.
  if (isProduction) {
    console.log('[seed] Production install — skipping demo user (username: "user") seed');
    return;
  }

  const userRole = await prisma.role.findUnique({ where: { name: "user" } });
  if (!userRole) {
    console.warn("[seed] User role not found, cannot seed demo user");
    return;
  }

  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(DEMO_USER_PASSWORD, salt);

  const user = await prisma.user.create({
    data: {
      username: "user",
      email: "user@simmetric-chat.local",
      passwordHash,
      salt,
      mustChangePassword: true,
    },
  });

  await prisma.userRole.create({
    data: {
      userId: user.id,
      roleId: userRole.id,
    },
  });

  // Phase 182 (Pitfall 4b): demo user gets default-org membership at creation.
  await ensureDefaultOrgMembership(prisma, user.id, "member");

  console.log(
    '[seed] Created demo user (username: "user", password: "user123") — mustChangePassword=true, rotation forced at first login',
  );
}

/**
 * Phase 192 (DLP twin discovery — fresh-install fail-open fix): seed the
 * 10 built-in DLP pattern rows. The flattened init migration is DDL-only and
 * NEITHER seed.ts nor the boot auto-seed touched this table, so every fresh
 * install booted with an EMPTY dlp_patterns → the scan's DB read returned []
 * (an empty set is NOT an error, so the built-in fallback in
 * dlpDocumentService never fired) → every document scan silently no-opped
 * and the DLP-06 backfill masked nothing.
 *
 * Mirrored inline (seed.ts cannot import src/services per repo layering —
 * 182-RESEARCH Pattern 3) from dlpFilter.DLP_PATTERNS: regex SOURCE strings +
 * 'gu' flags (single-flag 'g' rows keep their migration-era flags), the
 * '[REDACTED]' migration default replacement, and eu_phone seeded DISABLED
 * (high false-positive risk — admin review required). The boot auto-seed
 * (seedService.seedBuiltinDlpPatterns) mirrors this same set — keep the two
 * in sync. Upsert keyed (organizationId, name), EMPTY update arm: re-seeding
 * never rewrites an admin's isEnabled toggle, and non-builtin rows are never
 * touched (isBuiltIn forced true on create only).
 */
const BUILTIN_DLP_PATTERN_SEEDS: Array<{
  name: string;
  displayName: string;
  pattern: string;
  patternFlags: string;
  isEnabled: boolean;
}> = [
  {
    name: "email",
    displayName: "Email",
    pattern: "(?<![\\p{L}\\p{N}_])[\\p{L}\\p{N}._%+-]+@[\\p{L}\\p{N}.-]+\\.[\\p{L}]{2,}(?![\\p{L}\\p{N}_])",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "credit_card",
    displayName: "Credit Card",
    pattern: "(?<![\\p{L}\\p{N}_])(?:\\p{N}[ -]*?){13,16}(?![\\p{L}\\p{N}_])",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "api_key",
    displayName: "API Key",
    pattern: "\\b(sk-[a-zA-Z0-9]{32,})\\b",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "ssn",
    displayName: "SSN",
    pattern: "\\b\\d{3}-\\d{2}-\\d{4}\\b",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "aws_key",
    displayName: "AWS Key",
    pattern: "\\b(AKIA[0-9A-Z]{16})\\b",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "private_key",
    displayName: "Private Key",
    pattern: "-----BEGIN (RSA|EC|DSA|OPENSSH) PRIVATE KEY-----[\\s\\S]*?-----END (RSA|EC|DSA|OPENSSH) PRIVATE KEY-----",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "it_vat_iva",
    displayName: "Partita IVA (IT)",
    pattern: "\\b(?:P\\.\\s?IVA\\.?|Partita\\s+IVA)[:\\s]*(?:IT)?\\s?([0-9]{11})\\b",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "it_codice_fiscale",
    displayName: "Codice Fiscale (IT)",
    pattern: "\\b[A-Z]{6}\\d{2}[A-Z]\\d{2}[A-Z]\\d{3}[A-Z]\\b",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "iban",
    displayName: "IBAN",
    pattern: "\\b[A-Z]{2}\\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?)\\b",
    patternFlags: "gu",
    isEnabled: true,
  },
  {
    name: "eu_phone",
    displayName: "Phone (IT/EU) — high false positives",
    pattern: "\\b(?:\\+39|39)?[\\s.-]?\\d{3}[\\s.-]?\\d{3,4}[\\s.-]?\\d{4}\\b",
    patternFlags: "gu",
    isEnabled: false, // mirrors the 20260829215854_add_dlp_patterns_eu seed state
  },
];

export async function seedBuiltinDlpPatterns(): Promise<void> {
  for (const row of BUILTIN_DLP_PATTERN_SEEDS) {
    await prisma.dlpPattern.upsert({
      where: {
        organizationId_name: {
          organizationId: DEFAULT_ORG_ID,
          name: row.name,
        },
      },
      update: {}, // idempotent — an admin's isEnabled toggle is never reset
      create: {
        organizationId: DEFAULT_ORG_ID,
        name: row.name,
        displayName: row.displayName,
        pattern: row.pattern,
        patternFlags: row.patternFlags,
        replacement: "[REDACTED]",
        isEnabled: row.isEnabled,
        isBuiltIn: true,
      },
    });
  }
  console.log(`[seed] Seeded ${BUILTIN_DLP_PATTERN_SEEDS.length} builtin DLP pattern rows (isBuiltIn, org-pinned)`);
}

export async function main() {
  console.log("[seed] Starting database seed...");

  await seedRbac();
  // Phase 182 (SAAS-01a single-ownership): verify — never insert — the M1-owned org row.
  await verifyDefaultOrgExists();
  await seedMenuSections();
  await seedCatalogEntries();
  await seedProviderPresets();
  await seedSystemConfig();
  await seedServiceAccount();
  await seedAdminUser();
  await seedUserUser();
  // Phase 192 (DLP twin discovery): built-in DLP pattern rows — fresh
  // installs previously booted with an empty dlp_patterns (every document
  // scan silently no-opped; the DLP-06 backfill masked nothing).
  await seedBuiltinDlpPatterns();

  console.log("[seed] Seed completed successfully");
}

// Guard main() so the module is importable from unit tests without triggering
// the full seed pipeline. `prisma db seed` runs this file as the entry point
// (npx tsx prisma/seed.ts), so require.main === module is true in production.
if (require.main === module) {
  main()
    .catch((e) => {
      console.error("[seed] Seed failed:", e instanceof Error ? e.message : String(e));
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}