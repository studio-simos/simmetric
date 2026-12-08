// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import crypto from "node:crypto";
import prisma from "../utils/prisma";
import { PERMISSION_NAMES, DEFAULT_ROLES, DEFAULT_ROLE_MENU_SECTIONS, DEFAULT_ORG_ID, PROVIDER_PRESETS } from "@simmetric-chat/shared";
import { logger } from "../utils/logger";
import { getEnv } from "../config/env";
import bcrypt from "bcryptjs";
import { getSetting } from "./systemConfigService";
import { hmacSha256 } from "./apiKeyService";
import { ensureDefaultOrgMembership } from "./organizationService";
import { getAllBuiltinSkills } from "../agent/skills";
// Phase 257 (PROV-02, D-02) — staleness of the dated preset verifications.
import { stalePresetIds } from "./providerPresetVerification";
// Side-effect import: registers the 7 builtin skills into the in-memory
// registry so getAllBuiltinSkills() returns them (routes/skills.ts idiom).
import "../agent/builtinSkills";

/**
 * Legacy hardcoded passwords that older deployments seeded onto the
 * widget-service account: "testpassword123" from this service's seeder,
 * "widget123" from prisma/seed.ts (`pnpm db:seed`). Referenced ONLY to
 * detect-and-rotate those known-weak hashes on existing installs — they are
 * never used to seed a new account.
 */
const KNOWN_WEAK_PASSWORDS = ["testpassword123", "widget123"];

const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  "workspace:read": "View workspaces and their contents",
  "workspace:write": "Create and modify workspaces",
  "workspace:delete": "Delete workspaces",
  "project:read": "View projects",
  "project:write": "Create and modify projects",
  "project:delete": "Delete projects",
  "chat:read": "View chats",
  "chat:write": "Send messages in chats",
  "chat:delete": "Delete chats",
  "document:read": "View documents",
  "document:write": "Upload and modify documents",
  "document:delete": "Delete documents",
  "admin:users": "Manage users and their access",
  "admin:settings": "Manage system settings",
  "admin:roles": "Manage roles and permissions",
  "project:create": "Create new projects",
  "workspace:create": "Create new workspaces",
  "provider:read": "View LLM providers",
  "provider:write": "Configure LLM providers",
  // Phase 97 (MEM-01 D-02): memory permissions — user manages their own per-user-per-workspace memories.
  "memory:read": "View own memories",
  "memory:write": "Create and modify own memories",
  // Phase 195 (MCPO-01 D-15): MCP OAuth management (37th permission).
  "mcp:oauth:manage": "Authorize and revoke MCP OAuth connections",
  // Phase 213 (VIS-01/03, D-01): event-log read access (43rd permission).
  "eventlog:read": "View the event log (own + sponsored sub-users' generated events)",
  // Phase 214 (VIS-04, D-01): analytics read access (44th permission).
  "analytics:read": "View usage analytics (own + sponsored sub-users' usage)",
  // Phase 221 (PRIVLOG-03/04): privacy ledger read — 46th permission.
  "privacy:ledger:read": "View the privacy ledger (what left the system online vs local)",
  // Phase 2 (CORE-04): Web Studio RBAC surface — 47th and 48th permissions.
  // Mirrored verbatim in prisma/seed.ts and prisma/seed_rbac()'s twin list.
  "webstudio:read": "View Web Studio projects and the IDE shell",
  "webstudio:write": "Create and modify Web Studio projects",
  // Phase 263 (IMG-01, D-12): image generation — 49th permission. Mirrored
  // verbatim in prisma/seed.ts.
  "image:generate": "Generate images with configured image providers",
};

/** Seed permissions into the database (idempotent; internal step of seedAll) */
async function seedPermissions(): Promise<void> {
  const allPermissions = PERMISSION_NAMES.map((name) => ({
    name,
    description: PERMISSION_DESCRIPTIONS[name] ?? name,
  }));

  for (const perm of allPermissions) {
    await prisma.permission.upsert({
      where: { name: perm.name },
      update: { description: perm.description },
      create: perm,
    });
  }

  logger.info(`[seed] Seeded ${allPermissions.length} permissions`);
}

/** Seed roles and role-permission associations (idempotent; internal step of seedAll) */
async function seedRoles(): Promise<void> {
  for (const roleDef of DEFAULT_ROLES) {
    const role = await prisma.role.upsert({
      where: { name: roleDef.name },
      update: {},
      create: {
        name: roleDef.name,
        description: roleDef.description,
        isDefault: roleDef.isDefault,
      },
    });

    for (const permName of roleDef.permissions) {
      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionName: {
            roleId: role.id,
            permissionName: permName,
          },
        },
        update: {},
        create: {
          roleId: role.id,
          permissionName: permName,
        },
      });
    }

    logger.info(`[seed] Seeded role "${roleDef.name}" with ${roleDef.permissions.length} permissions`);
  }
}

/** Seed menu sections per role (idempotent; internal step of seedAll) */
async function seedMenuSections(): Promise<void> {
  for (const [roleName, sections] of Object.entries(DEFAULT_ROLE_MENU_SECTIONS)) {
    const role = await prisma.role.findUnique({ where: { name: roleName } });
    if (!role) {
      logger.warn(`[seed] Role "${roleName}" not found, skipping menu sections`);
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

    logger.info(`[seed] Seeded ${sections.length} menu sections for role "${roleName}"`);
  }
}

/** Seed widget service account (idempotent) */
export async function seedServiceAccount(): Promise<void> {
  const SALT_ROUNDS = 12;

  // The widget service account authenticates exclusively via API key
  // (apiKeyMiddleware on /api/internal/widget; keys are minted by
  // scripts/generate-widget-apikey.js). Nobody ever logs in with this user's
  // password, so it only exists to satisfy the non-null passwordHash/salt
  // columns. We therefore generate it as a crypto-random secret that is never
  // logged or disclosed anywhere — there is intentionally no
  // WIDGET_SERVICE_PASSWORD env var.
  const generateRandomPassword = (): string => crypto.randomBytes(32).toString("hex");

  const existing = await prisma.user.findFirst({
    where: {
      OR: [
        { email: "widget-service@system" },
        { username: "widget-service" },
      ],
    },
  });

  if (existing) {
    // WR-01/G-182-01 self-heal: a previous boot may have committed the user
    // create but crashed before its membership insert (the two-await window).
    // The helper is idempotent (live-row fast path) — calling it here repairs
    // the orphan and is a no-op for healthy rows.
    await ensureDefaultOrgMembership(prisma, existing.id, "member");
    // Older deployments seeded this account with a hardcoded weak password.
    // Detect those exact legacy hashes and rotate to a fresh random secret so
    // existing installs don't carry the weak credential forever.
    let hasWeakPassword = false;
    if (existing.passwordHash) {
      for (const weak of KNOWN_WEAK_PASSWORDS) {
        if (await bcrypt.compare(weak, existing.passwordHash)) {
          hasWeakPassword = true;
          break;
        }
      }
    }

    if (hasWeakPassword) {
      const salt = await bcrypt.genSalt(SALT_ROUNDS);
      const passwordHash = await bcrypt.hash(generateRandomPassword(), salt);
      await prisma.user.update({
        where: { id: existing.id },
        data: { passwordHash, salt },
      });
      logger.warn(`[seed] Rotated weak password on existing service account: ${existing.email}`);
      return;
    }

    logger.info("[seed] Service account already exists, skipping");
    return;
  }

  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(generateRandomPassword(), salt);

  const user = await prisma.user.create({
    data: {
      username: "widget-service",
      email: "widget-service@system",
      passwordHash,
      salt,
    },
  });

  // Phase 182 (Pitfall 4b): service account gets default-org membership at
  // creation. The helper's internal P2002 tolerance keeps a double-boot from
  // crashing boot (matching the seedWidgetApiKey tolerance pattern).
  await ensureDefaultOrgMembership(prisma, user.id, "member");

  logger.info(`[seed] Created service account: ${user.email}`);
}

/**
 * Seed the widget API key row (idempotent) — 151-02 G-151-1a/1b follow-up.
 *
 * The widget service authenticates to the server's /api/internal/widget routes
 * with `X-Api-Key: <WIDGET_API_KEY>` (root .env / docker-compose
 * env). apiKeyMiddleware (middleware/auth.ts) delegates to validateApiKey,
 * which accepts a key ONLY if an HMAC-SHA256 digest match exists in the
 * api_keys table (Phase 163/SCALE-03 — key_hash column) — the env var alone
 * is not enough. Docker deployments pass WIDGET_API_KEY to both containers
 * but never minted the DB row, so every widget outbound call 401'd and the
 * widget iframe rendered with an empty config (no auto-open, session 500s).
 *
 * This seeder closes the gap: when the server-side WIDGET_API_KEY env is set,
 * it ensures an api_keys row whose HMAC digest matches that exact key exists,
 * owned by the widget-service account (seedServiceAccount). The lookup mirrors
 * validateApiKey exactly (findUnique({key_hash})), so a seeded row is
 * guaranteed to authenticate. Idempotent: on every boot the findUnique finds
 * the existing row and skips. If the env key rotates, a new row is
 * minted for the new key (old rows are left in place — same behavior as the
 * manual generate-widget-apikey.js script).
 *
 * No-op when WIDGET_API_KEY is unset (the server-side key is optional by
 * design — cache-bust push disabled) or when the widget-service account is
 * missing (seedServiceAccount must run first).
 *
 * Crash-loop safety (quick 260830-og8 D-01): the display prefix is derived
 * from the HMAC digest (keyHash.substring(0, 8)) — deterministic per
 * (WIDGET_API_KEY, API_KEY_HMAC_SECRET) pair, so rotation self-heals and a
 * stale row sharing only the raw-key prefix cannot collide. Even so, a P2002
 * unique-constraint failure (two boots racing the same create, or the
 * astronomically rare 8-hex digest-prefix collision) is TOLERATED, never
 * propagated: seeding runs at boot inside the process.exit(1) try/catch, so a
 * rethrow here would crash-loop the deployment on a conflict that is either
 * already resolved (another boot won the race — re-check finds the row) or
 * best-effort ignorable (display-only prefix, lookup is by key_hash). P2002
 * → re-check findUnique({key_hash}): found → info log, return (the winner's
 * row authenticates the same key by digest); null → warn log, return.
 * Non-P2002 errors still throw.
 */
export async function seedWidgetApiKey(): Promise<void> {
  const env = getEnv();
  if (!env.WIDGET_API_KEY) {
    logger.info("[seed] Widget API key seeding skipped — WIDGET_API_KEY not set");
    return;
  }

  const serviceAccount = await prisma.user.findFirst({
    where: {
      OR: [
        { email: "widget-service@system" },
        { username: "widget-service" },
      ],
    },
    select: { id: true },
  });
  if (!serviceAccount) {
    logger.warn("[seed] Widget API key seeding skipped — widget-service account not found (run seedServiceAccount first)");
    return;
  }

  const rawKey = env.WIDGET_API_KEY;
  const keyHash = hmacSha256(rawKey);
  // Prefix is display-only (Phase 163 D-03 — lookup is by key_hash). Deriving
  // it from the digest makes it idempotent per (key, secret) pair and exposes
  // zero raw-key material (T-OG8-02).
  const prefix = keyHash.substring(0, 8);

  // Idempotency: if a row with this key_hash already exists, the key is already
  // seeded (HMAC digest is deterministic — same raw key + same secret → same
  // digest). Replaces the old prefix findMany + bcrypt.compare loop.
  const existing = await prisma.apiKey.findUnique({ where: { key_hash: keyHash } });
  if (existing) {
    logger.info("[seed] Widget API key already seeded, skipping");
    return;
  }

  try {
    await prisma.apiKey.create({
      data: {
        name: "widget-service (auto-seeded)",
        prefix,
        key_hash: keyHash,
        createdBy: serviceAccount.id,
      },
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "P2002") {
      throw err;
    }
    // P2002 on api_keys.prefix — tolerated, never rethrown (T-OG8-01):
    // re-check by key_hash, the same lookup the idempotency check + validateApiKey
    // use. A found row = a concurrent boot won the race and minted the identical
    // digest; a null = the ~2^-32 digest-prefix collision. Either way boot
    // proceeds.
    const winner = await prisma.apiKey.findUnique({ where: { key_hash: keyHash } });
    if (winner) {
      logger.info("[seed] Widget API key already seeded — concurrent boot won the race");
      return;
    }
    logger.warn(
      "[seed] Widget API key seeded row conflicts on display prefix with different key_hash — skipping (best-effort seeding, never fatal at boot)",
    );
  }
  logger.info("[seed] Seeded widget API key row (HMAC digest, auto-seeded from WIDGET_API_KEY)");
}

/**
 * Seed a bootstrap admin user on first startup, so the system is usable
 * straight after `pnpm db:migrate` + `pnpm dev` without a manual
 * `POST /api/system/initialize` call.
 *
 * Credentials come from env (SEED_ADMIN_USERNAME / PASSWORD / EMAIL, defaults
 * admin / admin123 / admin@example.com). The account is created with
 * mustChangePassword=true, so the bootstrap password is single-use: the first
 * login forces a rotation via /api/auth/set-initial-password. This mirrors the
 * D-02 contract already used by POST /api/system/initialize.
 *
 * Idempotent: if any admin user already exists (any user linked to the admin
 * role), seeding is skipped — we never overwrite or reset an existing admin's
 * password. If the configured username/email is already taken by a non-admin
 * user, we skip with a warning rather than clobbering or stealing the handle.
 *
 * Gated by SEED_BOOTSTRAP_ADMIN (default true); set to false in deployments
 * that manage their first admin out-of-band.
 */
export async function seedBootstrapAdmin(): Promise<void> {
  const env = getEnv();
  if (!env.SEED_BOOTSTRAP_ADMIN) {
    logger.info("[seed] Bootstrap admin seeding disabled (SEED_BOOTSTRAP_ADMIN=false)");
    return;
  }

  // Phase 152 (WIZ-02, D-05): when the setup wizard is active (fresh install,
  // no admin), the wizard owns admin creation — skip the seed so no
  // admin/admin123 default credential is created. SEED_BOOTSTRAP_ADMIN stays
  // as the hard override that runs BEFORE this check (backward compat for
  // docker/CI deploys that explicitly opt in). The skip guard reads the
  // boot-derived setup_wizard_mode value, so ensureSetupWizardMode() MUST
  // have run before this point (boot-order pin in bootOrder.test.ts).
  const wizardMode = await getSetting("setup_wizard_mode");
  if (wizardMode.value === "active") {
    logger.info(
      "[seed] Setup wizard is active — skipping bootstrap admin (wizard owns admin creation)",
    );
    return;
  }

  const { SEED_ADMIN_USERNAME: username, SEED_ADMIN_PASSWORD: password, SEED_ADMIN_EMAIL: email } = env;

  const adminRole = await prisma.role.findFirst({ where: { name: "admin" } });
  if (!adminRole) {
    logger.warn("[seed] Admin role not found — skipping bootstrap admin (run seedRoles first)");
    return;
  }

  // Skip entirely once any admin user exists — never reset a real admin.
  const adminCount = await prisma.userRole.count({ where: { roleId: adminRole.id } });
  if (adminCount > 0) {
    // WR-01/G-182-01 self-heal: a prior boot may have committed the admin user
    // (+ role grant) but crashed before the membership insert. Re-run the
    // idempotent helper for every admin-role holder — no-op for healthy rows.
    const admins = await prisma.user.findMany({
      where: { roles: { some: { roleId: adminRole.id } } },
      select: { id: true },
    });
    for (const admin of admins) {
      await ensureDefaultOrgMembership(prisma, admin.id, "admin");
    }
    logger.info(`[seed] Admin user already exists (${adminCount}) — skipping bootstrap admin`);
    return;
  }

  // user_roles-wipe self-heal (WATCH from v0.24 UAT — wiped 3×: 2026-09-05,
  // 09-07, 09-08): when NO admin-role rows exist but the well-known admin
  // user does, the wipe has eaten the join row while the user survived
  // (createdBy-style FK cascades never touch user_roles, so this is an
  // external DELETE — cause still unknown). Re-grant the admin role to the
  // existing account instead of creating a duplicate bootstrap admin that
  // locks the operator out of their real account.
  const existingAdmin = await prisma.user.findFirst({
    where: { username: "admin" },
  });
  if (existingAdmin) {
    await prisma.userRole.create({
      data: { userId: existingAdmin.id, roleId: adminRole.id },
    });
    await ensureDefaultOrgMembership(prisma, existingAdmin.id, "admin");
    logger.warn(
      `[seed] user_roles was wiped while the 'admin' user survived — re-granted the admin role to the existing account. ` +
        `Investigate the DELETE source before deploying multi-tenant (see STATE.md Deferred Items).`,
    );
    return;
  }

  // Don't clobber an existing account that happens to hold the configured handle.
  const handleTaken = await prisma.user.findFirst({
    where: { OR: [{ username }, { email }] },
  });
  if (handleTaken) {
    // WR-01/G-182-01 self-heal (role-grant crash window): the handle holder may
    // be a half-created bootstrap admin from a crashed prior boot (user.create
    // committed, userRole.create did not). Heal its membership as a plain
    // member — the role grant is deliberately NOT re-attempted here (the skip
    // guard must never reset or promote an unrelated existing account).
    await ensureDefaultOrgMembership(prisma, handleTaken.id, "member");
    logger.warn(
      `[seed] Username "${username}" / email "${email}" already in use by a non-admin user — skipping bootstrap admin`,
    );
    return;
  }

  // Production hardening: never create the published bootstrap literal. A
  // production install must get its admin from the setup wizard or from an
  // explicitly configured SEED_ADMIN_PASSWORD; refusing here (and saying so)
  // is safer than creating admin/admin123, whose rotation flag is advisory.
  if (env.NODE_ENV === "production" && password === "admin123") {
    logger.error(
      "[seed] Refusing to create the bootstrap admin with the published default password in production. " +
        'Set SEED_ADMIN_PASSWORD to a non-default value, or let the setup wizard create the admin.',
    );
    return;
  }

  const SALT_ROUNDS = 12;
  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(password, salt);

  const user = await prisma.user.create({
    data: {
      username,
      email,
      passwordHash,
      salt,
      mustChangePassword: true,
    },
  });
  await prisma.userRole.create({
    data: { userId: user.id, roleId: adminRole.id },
  });

  // Phase 182 (Pitfall 4b): bootstrap admin gets default-org membership
  // (role admin — owner assignment is Phase 185 provisioning).
  await ensureDefaultOrgMembership(prisma, user.id, "admin");

  logger.warn(
    `[seed] Bootstrap admin created — username="${username}". ` +
      `It was seeded with the default password and MUST be changed at first login (mustChangePassword=true).`,
  );
}

/**
 * Phase 190 (SKIL-01 D-16): seed the 7 builtin skill catalog rows. The rows are
 * INERT for resolution — Plan 02 filters type "custom" out of the custom-skill
 * merge, so these rows never shadow the in-memory registry (their execute stays
 * in code). They exist so the PUT/DELETE builtin→400 arm has stable DB targets
 * and the management UI can render the builtin catalog. Upsert keyed by the
 * unique name, empty update arm (idempotent — values are code-owned constants).
 */
async function seedBuiltinSkills(): Promise<void> {
  const builtins = getAllBuiltinSkills();
  for (const skill of builtins) {
    await prisma.agentSkill.upsert({
      where: { name: skill.name },
      update: {},
      create: {
        name: skill.name,
        slug: skill.name,
        displayName: skill.displayName,
        description: skill.description,
        type: "builtin",
        skillMode: "prompt",
        isBuiltIn: true,
        organizationId: DEFAULT_ORG_ID,
      },
    });
  }
  logger.info(`[seed] Seeded ${builtins.length} builtin skill catalog rows`);
}

/** Run all seed steps (idempotent, safe to call on every startup) */
export async function seedDatabase(): Promise<void> {
  logger.info("[seed] Running auto-seed...");
  await seedPermissions();
  await seedRoles();
  await seedMenuSections();
  // Phase 190 (SKIL-01 D-16): builtin skill catalog rows (inert for resolution).
  await seedBuiltinSkills();
  // Phase 192 (DLP twin discovery): builtin DLP pattern rows. The flattened
  // init migration is DDL-only and prisma db seed never touched this table,
  // so every FRESH install booted with an EMPTY dlp_patterns — the scan read
  // returned [] (not an error, so the built-in fallback never fired) and the
  // whole document scan silently no-opped. Upsert keyed (organizationId,
  // name) — idempotent, never touches admin customs (isBuiltIn forced true
  // and existing non-builtin rows with the same name are left alone).
  await seedBuiltinDlpPatterns();
  // Provider preset catalog (quick 260930-l4p): seed at RUNTIME boot — this
  // was previously Docker-only. `docker/entrypoint-server.sh` runs
  // `npx prisma db seed` on every container boot, so the "Add from catalog"
  // list was populated there, but host-run dev (`pnpm dev`) only executes
  // prisma/db seed via an explicit `pnpm db:seed` — a fresh dev DB boots with
  // providerPreset = 0 rows and an empty catalog picker. Mirrors the
  // prisma/seed.ts upsert (slug-keyed, full-field update arm — preset
  // constants are author-controlled and re-seeding refreshes them).
  await seedProviderPresets();
  logger.info("[seed] Auto-seed completed");
}

/**
 * Provider preset catalog — idempotent upsert by slug from the shared
 * PROVIDER_PRESETS constant (quick task 260723-ps2; runtime twin of
 * prisma/seed.ts seedProviderPresets — the CLI seed runs only when explicitly
 * invoked, the runtime boot MUST guarantee the catalog is present so the
 * Settings → Providers → “Add from catalog” picker works in every
 * environment, not just Docker). Same field set / update arm as the CLI seed
 * so the two seeds stay behavior-identical (and `authMethod` is kept on the
 * update arm — preset constants are author-controlled).
 *
 * Phase 257 (PROV-02, D-02): after the loop the boot emits one warning naming
 * the presets whose dated verification has aged past the shared 90-day
 * threshold. Slugs only — never a preset object, an apiKey or a header
 * (D-03/T-257-11).
 *
 * @public — runtime seed twin, pinned by seedProviderPresets.test.ts; the tag
 * keeps knip from flagging the test-only consumer.
 */
export async function seedProviderPresets(
  prismaClient?: { providerPreset: { upsert: (args: unknown) => Promise<unknown> } },
): Promise<void> {
  const client = prismaClient ?? prisma;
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
  // Phase 257 (PROV-02, D-02/D-03): the verification dates that aged out are
  // only visible to an operator if the boot says so. The line names slugs and
  // nothing else — no preset serialization, no credentials.
  const stale = stalePresetIds(PROVIDER_PRESETS);
  if (stale.length > 0) {
    logger.warn(
      `[seed] ${stale.length} provider preset(s) need re-verification: ${stale.join(", ")}`,
    );
  }
  logger.info(`[seed] Seeded ${PROVIDER_PRESETS.length} provider presets`);
}

/**
 * Phase 192 (Rule 1/2 fix — fresh-install DLP fail-open): seed the 10
 * built-in pattern rows from the dlpFilter.DLP_PATTERNS const (the SAME
 * source the DB-down fallback uses — regex .source + 'gu' flags, so DB rows
 * and the degraded fallback can never drift). eu_phone seeds DISABLED
 * (mirrors the 20260829215854_add_dlp_patterns_eu seed state — high
 * false-positive risk, admin review required). Replacement is the migration
 * default '[REDACTED]' — the deterministic scan tier routes classes from the
 * pattern TYPE, not the replacement string. Upsert keyed (organizationId,
 * name) with an empty update arm: existing rows (admin-toggled) are NEVER
 * rewritten by re-seeding.
 */
async function seedBuiltinDlpPatterns(): Promise<void> {
  const { DLP_PATTERNS } = await import("./dlpFilter");
  const DISPLAY_NAMES: Record<string, string> = {
    email: "Email",
    credit_card: "Credit Card",
    api_key: "API Key",
    ssn: "SSN",
    aws_key: "AWS Key",
    private_key: "Private Key",
    it_vat_iva: "Partita IVA (IT)",
    it_codice_fiscale: "Codice Fiscale (IT)",
    iban: "IBAN",
    eu_phone: "Phone (IT/EU) — high false positives",
  };
  let seeded = 0;
  for (const pattern of DLP_PATTERNS) {
    await prisma.dlpPattern.upsert({
      where: {
        organizationId_name: {
          organizationId: DEFAULT_ORG_ID,
          name: pattern.type,
        },
      },
      update: {}, // idempotent — an admin's isEnabled toggle is never reset
      create: {
        organizationId: DEFAULT_ORG_ID,
        name: pattern.type,
        displayName: DISPLAY_NAMES[pattern.type] ?? pattern.type,
        pattern: pattern.regex.source,
        patternFlags: pattern.regex.flags.includes("u") ? pattern.regex.flags : pattern.regex.flags + "u",
        replacement: "[REDACTED]",
        isEnabled: pattern.enabled !== false,
        isBuiltIn: true,
      },
    });
    seeded += 1;
  }
  logger.info(`[seed] Seeded ${seeded} builtin DLP pattern rows (isBuiltIn, org-pinned)`);
}