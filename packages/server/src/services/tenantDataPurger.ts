// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 13 GDPR (D-12/D-28, GDPR-04/05) — the core-owned tenant-data purger.
 *
 * The core exposes ONE destructive callable to the plugin
 * (`SaaSPluginContext.registerTenantDataPurger`). The plugin cannot implement
 * any of this: its FK order, `getStorageProvider`, the collector URL/secret
 * and `invalidateAuthCache` are community code.
 *
 * FIVE steps, each reporting exactly one honest `PurgeStepResult`:
 *
 *  - `core.storage` — deletes ONLY the keys reachable from the captured rows
 *    (Document/UploadDraft `storageKey`, legacy `filePath`) plus the captured
 *    avatars, plus every live GeneratedImage key of the organization (Phase
 *    263 — queried here, before the rows step, so a manifest replay that
 *    predates the table still deletes them). RUNS BEFORE the membership
 *    tombstone: `removeAvatarFiles`
 *    resolves the org from the user's first LIVE membership (D-23), so after
 *    the tombstone it would silently target DEFAULT_ORG_ID. StorageProvider
 *    has no `list()` (D-22) — unreachable orphan blobs are NOT claimed.
 *  - `core.vectors` — per-document `DELETE /api/ingest/:id?workspaceId&
 *    workspaceName` and per-archive-page `DELETE /api/ingest/wiki-pages/:id`,
 *    `X-Collector-Secret`, 30s abort. 2xx/404 = ok (idempotent re-run); any
 *    other status or a network/abort error is a failed step (D-20/Q-03).
 *  - `core.rows` — one explicit `deleteMany`/`updateMany` per CORE table in
 *    the verified leaf-first order (never cascade), ending with the
 *    membership tombstone (stage 15) and the organization anchor anonymisation
 *    (stage 16). Plugin-owned tables are NEVER touched (T-13-19).
 *  - `core.identity` — after the tombstone: a user with ZERO live memberships
 *    is anonymised (opaque username/email, fresh bcrypt hash + salt, nulled
 *    name/avatar/instructions, `disabledAt`, `tokensValidAfter`); a user with
 *    another live membership keeps identity and MFA (Q-02 / T-13-18).
 *  - `core.authCache` — `invalidateAuthCache(userId)` once per affected user.
 *
 * Step ORDER: the input set is resolved ONCE at call start, before ANY delete.
 * `core.storage` precedes `core.rows` because of the avatar hazard above; the
 * other steps keep the D-09 dependency order (external purge before the
 * tombstone, identity and cache after it).
 *
 * D-09 manifest replay: when the caller supplies the durable pre-delete
 * manifest (the plugin persists it on its erase request row), it is used
 * VERBATIM and the deleted rows are never re-read — a retry after a crash
 * still purges every document/page/key. Without a manifest the core captures
 * its own inputs at call start.
 *
 * Honesty: a failed sub-step marks its step `failed` with a FIXED `errorCode`
 * — the seam never throws. Logs carry step ids, counts and fixed codes only
 * (never ids, keys, emails or upstream text).
 */

import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";
import type {
  MinimalLogger,
  PurgeStepId,
  PurgeStepResult,
  TenantDataPurger,
  TenantPurgeManifest,
} from "@simmetric-chat/shared";
import type { StorageProvider } from "./storageProvider";

/** Fixed codes — never an upstream message (L-04 message discipline). */
const PURGE_ERROR_CODES = {
  invalidInput: "invalid_purge_input",
  captureFailed: "manifest_capture_failed",
  storageFailed: "storage_delete_failed",
  collectorFailed: "collector_purge_failed",
  rowsFailed: "core_rows_failed",
  identityFailed: "identity_anonymise_failed",
  authCacheFailed: "auth_cache_eviction_failed",
} as const;

/**
 * A rejected purge request. Thrown BEFORE any query: the destructive path
 * must never see an `undefined` organizationId (Prisma treats it as "no
 * filter" and would delete every tenant's rows) or an unbound manifest
 * (security review, 2026-11-19).
 */
class TenantPurgeInputError extends Error {
  readonly errorCode: string;

  constructor(message: string) {
    super(message);
    this.name = "TenantPurgeInputError";
    this.errorCode = PURGE_ERROR_CODES.invalidInput;
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * TRUE iff the avatar PATH names the declared user: `removeAvatarFiles`
 * derives the user from the filename (`${userId}-${timestamp}.webp`), so the
 * pair must agree or the gate would check one identity while the sink acts on
 * another.
 */
function avatarPathBoundToUser(avatar: { userId: string; path: string }): boolean {
  if (!avatar.path.startsWith("/avatars/")) return false;
  const filename = avatar.path.slice(avatar.path.lastIndexOf("/") + 1);
  const prefix = `${avatar.userId}-`;
  return filename.startsWith(prefix) && /^\d+\.webp$/.test(filename.slice(prefix.length));
}

/** Structural validation for a replayed manifest (never trust its shape). */
function isWellFormedManifest(value: unknown): value is TenantPurgeManifest {
  if (typeof value !== "object" || value === null) return false;
  const manifest = value as Record<string, unknown>;

  const isUuid = (candidate: unknown): candidate is string =>
    typeof candidate === "string" && UUID_PATTERN.test(candidate);
  const isNullableString = (candidate: unknown): boolean =>
    candidate === null || typeof candidate === "string";
  const isArrayOf = (candidate: unknown, check: (item: unknown) => boolean): boolean =>
    Array.isArray(candidate) && candidate.every(check);

  const isDocument = (item: unknown): boolean => {
    if (typeof item !== "object" || item === null) return false;
    const doc = item as Record<string, unknown>;
    return (
      isUuid(doc.id) &&
      isUuid(doc.workspaceId) &&
      isNullableString(doc.workspaceName) &&
      isNullableString(doc.storageKey) &&
      isNullableString(doc.filePath)
    );
  };
  const isUploadDraft = (item: unknown): boolean => {
    if (typeof item !== "object" || item === null) return false;
    const draft = item as Record<string, unknown>;
    return isUuid(draft.id) && isNullableString(draft.storageKey) && isNullableString(draft.filePath);
  };
  // Avatars are validated at the SINK, not here: a legacy or malformed entry
  // must be SKIPPED by the storage step, never abort the whole erase
  // (security review, 2026-11-19 — fail-closed validation of durable replay
  // data is a denial of service on the GDPR path). Structural shape only.
  const isAvatar = (item: unknown): boolean =>
    typeof item === "object" && item !== null;

  return (
    isUuid(manifest.organizationId) &&
    typeof manifest.capturedAt === "string" &&
    isArrayOf(manifest.users, isUuid) &&
    isArrayOf(manifest.documents, isDocument) &&
    isArrayOf(manifest.uploadDrafts, isUploadDraft) &&
    isArrayOf(manifest.archivePages, isUuid) &&
    isArrayOf(manifest.avatars, isAvatar) &&
    typeof manifest.expected === "object" &&
    manifest.expected !== null
  );
}

/** Canonical execution order (D-09 + D-23). */
export const PURGE_STEP_ORDER: readonly PurgeStepId[] = [
  "core.storage",
  "core.vectors",
  "core.rows",
  "core.identity",
  "core.authCache",
];

export interface TenantDataPurgerDeps {
  /**
   * The UNEXTENDED client. The erase runs outside the request ALS, and the
   * Q-02 predicate (`organizationMember.count({ userId, deletedAt: null })`)
   * must see memberships in OTHER organizations — the tenant-scoped singleton
   * would AND-merge the active organization into that read and could
   * anonymise a user who still belongs elsewhere (T-13-18).
   */
  prisma: PrismaClient;
  getStorageProvider(organizationId: string): Promise<StorageProvider>;
  getEnv(): { COLLECTOR_URL: string; COLLECTOR_SECRET: string };
  invalidateAuthCache(userId: string): Promise<void>;
  logger: MinimalLogger;
  /**
   * Injectable avatar cleanup (defaults to a lazy `require` of
   * `avatarService.removeAvatarFiles`, the core's own `/avatars/`-validated
   * resolver). Tests record the call instead of touching sharp/fs.
   */
  removeAvatarFiles?(avatarPath: string): Promise<void>;
  /** Injectable clock (tests pin the anonymisation timestamps). */
  now?(): Date;
}

interface CapturedDocument {
  id: string;
  workspaceId: string;
  workspaceName: string | null;
  storageKey: string | null;
  filePath: string | null;
}

interface CapturedDraft {
  id: string;
  storageKey: string | null;
  filePath: string | null;
}

interface CapturedInputs {
  users: string[];
  documents: CapturedDocument[];
  uploadDrafts: CapturedDraft[];
  archivePages: string[];
  avatars: Array<{ userId: string; path: string }>;
}

const COLLECTOR_ABORT_MS = 30_000;

function opaqueHex(bytes = 16): string {
  return randomBytes(bytes).toString("hex");
}

/** The manifest is the plugin's durable capture — used verbatim, never re-read. */
function inputsFromManifest(manifest: TenantPurgeManifest): CapturedInputs {
  return {
    // Dedupe (the capture path does the same): a repeated id must not re-run
    // the bcrypt + update path (security review, 2026-11-19).
    users: [...new Set(manifest.users)],
    documents: manifest.documents.map((d) => ({
      id: d.id,
      workspaceId: d.workspaceId,
      workspaceName: d.workspaceName,
      storageKey: d.storageKey,
      filePath: d.filePath,
    })),
    uploadDrafts: manifest.uploadDrafts.map((d) => ({
      id: d.id,
      storageKey: d.storageKey,
      filePath: d.filePath,
    })),
    archivePages: [...manifest.archivePages],
    avatars: manifest.avatars.map((a) => ({ userId: a.userId, path: a.path })),
  };
}

/** First-run capture: every input the external/identity steps need, before any delete. */
async function captureInputs(
  prisma: PrismaClient,
  organizationId: string,
): Promise<CapturedInputs> {
  const documents = await prisma.document.findMany({
    where: { organizationId },
    select: {
      id: true,
      workspaceId: true,
      storageKey: true,
      filePath: true,
      workspace: { select: { name: true } },
    },
  });

  const uploadDrafts = await prisma.uploadDraft.findMany({
    where: { organizationId },
    select: { id: true, storageKey: true, filePath: true },
  });

  const archivePages = await prisma.archivePage.findMany({
    where: { archive: { organizationId } },
    select: { id: true },
  });

  // Live memberships ONLY: an already-tombstoned membership means the user is
  // no longer part of this tenant and this org's erase must not anonymise them.
  const members = await prisma.organizationMember.findMany({
    where: { organizationId, deletedAt: null },
    select: { userId: true },
  });
  const users = [...new Set(members.map((m) => m.userId))];

  // SHARED users keep their avatar. The avatar is a user-level artifact; for a
  // user who is still a live member of ANOTHER organization, deleting it here
  // would destroy that tenant's data (security review, 2026-11-19). Only users
  // this erase will actually anonymise qualify.
  const otherLiveRows =
    users.length > 0
      ? await prisma.organizationMember.findMany({
          where: { userId: { in: users }, deletedAt: null, NOT: { organizationId } },
          select: { userId: true },
        })
      : [];
  const sharedUsers = new Set(otherLiveRows.map((row) => row.userId));
  const erasableUsers = users.filter((userId) => !sharedUsers.has(userId));

  const avatarRows =
    erasableUsers.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: erasableUsers }, avatar: { not: null } },
          select: { id: true, avatar: true },
        })
      : [];
  const avatars: Array<{ userId: string; path: string }> = [];
  for (const row of avatarRows) {
    if (typeof row.avatar === "string" && row.avatar.length > 0) {
      avatars.push({ userId: row.id, path: row.avatar });
    }
  }

  return {
    users,
    documents: documents.map((d) => ({
      id: d.id,
      workspaceId: d.workspaceId,
      workspaceName: d.workspace?.name ?? null,
      storageKey: d.storageKey ?? null,
      filePath: d.filePath ?? null,
    })),
    uploadDrafts: uploadDrafts.map((d) => ({
      id: d.id,
      storageKey: d.storageKey ?? null,
      filePath: d.filePath ?? null,
    })),
    archivePages: archivePages.map((p) => p.id),
    avatars,
  };
}

export function createTenantDataPurger(deps: TenantDataPurgerDeps): TenantDataPurger {
  const { prisma, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const removeAvatarFiles =
    deps.removeAvatarFiles ??
    ((avatarPath: string): Promise<void> => {
      // Lazy require: avatarService pulls sharp/multer; the loader graph must
      // not load them at boot (same idiom as the authService delegates).
      const { removeAvatarFiles: remove } = require("./avatarService") as {
        removeAvatarFiles: (p: string) => Promise<void>;
      };
      return remove(avatarPath);
    });

  async function runStorage(
    organizationId: string,
    inputs: CapturedInputs,
  ): Promise<PurgeStepResult> {
    let keys = 0;
    let avatars = 0;
    try {
      const provider = await deps.getStorageProvider(organizationId);
      for (const doc of inputs.documents) {
        const key = doc.storageKey ?? doc.filePath;
        if (!key) continue;
        await provider.delete(key);
        keys += 1;
      }
      for (const draft of inputs.uploadDrafts) {
        const key = draft.storageKey ?? draft.filePath;
        if (!key) continue;
        await provider.delete(key);
        keys += 1;
      }
      // Phase 263 (IMG-01/IMG-06, D-05): generated-image bytes. Queried from
      // the LIVE rows rather than extended into CapturedInputs on purpose:
      // runStorage runs BEFORE runRows, so a purge replayed from a manifest
      // that predates this table still sees the rows and deletes their keys.
      // A null storageKey (a row that never produced bytes) has nothing to
      // delete; its row is still removed by the rows step.
      const imageRows = await prisma.generatedImage.findMany({
        where: { organizationId },
        select: { storageKey: true },
      });
      for (const image of imageRows) {
        if (!image.storageKey) continue;
        await provider.delete(image.storageKey);
        keys += 1;
      }
      // Per-avatar gate (security review, 2026-11-19). An entry is deleted
      // ONLY when all three hold:
      //   1. the path binds to the declared userId (the SINK derives the user
      //      from the filename, so the pair must not disagree);
      //   2. the user actually belonged to THIS organization;
      //   3. the user has no other live membership (shared-user protection).
      // A failing entry is SKIPPED and counted, never a reason to fail the
      // erase: a legacy capture must not make the erase impossible.
      const candidates = inputs.avatars.filter(
        (avatar): avatar is { userId: string; path: string } =>
          typeof avatar.userId === "string" && typeof avatar.path === "string",
      );
      const avatarUserIds = [...new Set(candidates.map((avatar) => avatar.userId))];
      const memberRows =
        avatarUserIds.length > 0
          ? await prisma.organizationMember.findMany({
              where: { organizationId, userId: { in: avatarUserIds } },
              select: { userId: true },
            })
          : [];
      const orgMembers = new Set(memberRows.map((row) => row.userId));
      const sharedRows =
        avatarUserIds.length > 0
          ? await prisma.organizationMember.findMany({
              where: { userId: { in: avatarUserIds }, deletedAt: null, NOT: { organizationId } },
              select: { userId: true },
            })
          : [];
      const sharedAvatarUsers = new Set(sharedRows.map((row) => row.userId));

      let avatarsSkipped = 0;
      for (const avatar of candidates) {
        if (
          !avatarPathBoundToUser(avatar) ||
          !orgMembers.has(avatar.userId) ||
          sharedAvatarUsers.has(avatar.userId)
        ) {
          avatarsSkipped += 1;
          continue;
        }
        await removeAvatarFiles(avatar.path);
        avatars += 1;
      }
      return { step: "core.storage", status: "ok", counts: { keys, avatars, avatarsSkipped } };
    } catch (err: unknown) {
      logger.error("[tenant-purge] storage step failed", {
        errorCode: PURGE_ERROR_CODES.storageFailed,
        keys,
        avatars,
        error: err instanceof Error ? err.name : "unknown",
      });
      return {
        step: "core.storage",
        status: "failed",
        counts: { keys, avatars },
        errorCode: PURGE_ERROR_CODES.storageFailed,
      };
    }
  }

  async function purgeVector(url: string, env: { COLLECTOR_SECRET: string }): Promise<boolean> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), COLLECTOR_ABORT_MS);
    try {
      const resp = await fetch(url, {
        method: "DELETE",
        headers: { "X-Collector-Secret": env.COLLECTOR_SECRET },
        signal: controller.signal,
      });
      // 2xx or 404 = purged (an already-purged document is idempotent, D-20).
      return resp.ok || resp.status === 404;
    } catch {
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function runVectors(inputs: CapturedInputs): Promise<PurgeStepResult> {
    const env = deps.getEnv();
    let documents = 0;
    let archivePages = 0;
    let failed = 0;

    for (const doc of inputs.documents) {
      const url =
        `${env.COLLECTOR_URL}/api/ingest/${encodeURIComponent(doc.id)}` +
        `?workspaceId=${encodeURIComponent(doc.workspaceId)}` +
        `&workspaceName=${encodeURIComponent(doc.workspaceName ?? "")}`;
      if (await purgeVector(url, env)) documents += 1;
      else failed += 1;
    }

    for (const pageId of inputs.archivePages) {
      const url = `${env.COLLECTOR_URL}/api/ingest/wiki-pages/${encodeURIComponent(pageId)}`;
      if (await purgeVector(url, env)) archivePages += 1;
      else failed += 1;
    }

    if (failed > 0) {
      logger.error("[tenant-purge] vector step failed", {
        errorCode: PURGE_ERROR_CODES.collectorFailed,
        documents,
        archivePages,
        failed,
      });
      return {
        step: "core.vectors",
        status: "failed",
        counts: { documents, archivePages, failed },
        errorCode: PURGE_ERROR_CODES.collectorFailed,
      };
    }
    return {
      step: "core.vectors",
      status: "ok",
      counts: { documents, archivePages },
    };
  }

  /**
   * The verified leaf-first order (Q-01 / Pattern 5). One statement per table,
   * every filter carrying the organization id (directly or through a parent
   * relation) — NEVER an unscoped delete and NEVER a plugin-owned table.
   */
  async function runRows(organizationId: string): Promise<PurgeStepResult> {
    const counts: Record<string, number> = {};
    try {
      // Stage 1 — leaf rows keyed by their parents.
      counts.chat_mcp_pins = (
        await prisma.chatMCPPin.deleteMany({ where: { chat: { organizationId } } })
      ).count;
      counts.chat_pins = (await prisma.chatPin.deleteMany({ where: { chat: { organizationId } } }))
        .count;
      counts.memories = (
        await prisma.memory.deleteMany({ where: { workspace: { organizationId } } })
      ).count;
      counts.document_chunks = (
        await prisma.documentChunk.deleteMany({ where: { document: { organizationId } } })
      ).count;
      counts.dlp_entities = (
        await prisma.dlpEntity.deleteMany({ where: { document: { organizationId } } })
      ).count;
      // Phase 281 (DLP-02, D-03): the local-chat secret vault carries its own
      // organizationId column (no chat relation on the model) — deleted
      // explicitly in Stage 1 before chat_messages, never via FK cascade.
      counts.chat_secrets = (
        await prisma.chatSecret.deleteMany({ where: { organizationId } })
      ).count;
      counts.connector_messages = (
        await prisma.connectorMessage.deleteMany({ where: { connector: { organizationId } } })
      ).count;
      counts.connector_sessions = (
        await prisma.connectorSession.deleteMany({ where: { connector: { organizationId } } })
      ).count;

      // Stage 2 — chat shell.
      counts.chat_messages = (
        await prisma.chatMessage.deleteMany({ where: { organizationId } })
      ).count;
      counts.chats = (await prisma.chat.deleteMany({ where: { organizationId } })).count;
      counts.chat_folders = (await prisma.chatFolder.deleteMany({ where: { organizationId } }))
        .count;

      // Stage 3 — MCP connections (after chat_mcp_pins: NoAction FK).
      counts.mcp_connections = (
        await prisma.mCPConnection.deleteMany({ where: { organizationId } })
      ).count;

      // Stage 4 — content, drafts, agent config, grants, connectors.
      counts.documents = (await prisma.document.deleteMany({ where: { organizationId } })).count;
      counts.upload_drafts = (
        await prisma.uploadDraft.deleteMany({ where: { organizationId } })
      ).count;
      counts.workspace_agent_configs = (
        await prisma.workspaceAgentConfig.deleteMany({ where: { organizationId } })
      ).count;
      counts.agent_skills = (await prisma.agentSkill.deleteMany({ where: { organizationId } }))
        .count;
      counts.widget_workspaces = (
        await prisma.widgetWorkspace.deleteMany({ where: { organizationId } })
      ).count;
      counts.widget_users = (await prisma.widgetUser.deleteMany({ where: { organizationId } }))
        .count;
      counts.chat_connectors = (
        await prisma.chatConnector.deleteMany({ where: { organizationId } })
      ).count;
      counts.workspace_access = (
        await prisma.workspaceAccess.deleteMany({ where: { organizationId } })
      ).count;
      counts.project_access = (
        await prisma.projectAccess.deleteMany({ where: { organizationId } })
      ).count;

      // Stage 4b — generated images (Phase 263, IMG-01/IMG-06). An explicit
      // per-table delete BEFORE the workspace stage: the purger's doctrine is
      // never to lean on a foreign-key cascade, even though the row is also
      // removed transitively when its workspace goes.
      counts.generated_images = (
        await prisma.generatedImage.deleteMany({ where: { organizationId } })
      ).count;

      // Stage 5-6 — the workspace/project shell.
      counts.workspaces = (await prisma.workspace.deleteMany({ where: { organizationId } }))
        .count;
      counts.projects = (await prisma.project.deleteMany({ where: { organizationId } })).count;

      // Stage 7-8 — archives and their runs (children first, no cascade).
      counts.archive_pages = (
        await prisma.archivePage.deleteMany({ where: { archive: { organizationId } } })
      ).count;
      counts.wiki_edit_runs = (
        await prisma.wikiEditRun.deleteMany({ where: { archive: { organizationId } } })
      ).count;
      counts.synthesis_runs = (
        await prisma.synthesisRun.deleteMany({ where: { organizationId } })
      ).count;
      counts.archive_import_jobs = (
        await prisma.archiveImportJob.deleteMany({ where: { organizationId } })
      ).count;
      counts.ocr_jobs = (await prisma.ocrJob.deleteMany({ where: { organizationId } })).count;
      counts.archives = (await prisma.archive.deleteMany({ where: { organizationId } })).count;

      // Stage 9-10 — widgets and providers (their children cascade).
      counts.widgets = (await prisma.widget.deleteMany({ where: { organizationId } })).count;
      counts.providers = (await prisma.provider.deleteMany({ where: { organizationId } })).count;

      // Stage 11 — independent org-scoped tables.
      counts.webhooks = (await prisma.webhook.deleteMany({ where: { organizationId } })).count;
      counts.push_subscriptions = (
        await prisma.pushSubscription.deleteMany({ where: { organizationId } })
      ).count;
      counts.workspace_templates = (
        await prisma.workspaceTemplate.deleteMany({ where: { organizationId } })
      ).count;
      counts.workspace_token_usage = (
        await prisma.workspaceTokenUsage.deleteMany({ where: { organizationId } })
      ).count;
      counts.html_snippets = (await prisma.htmlSnippet.deleteMany({ where: { organizationId } }))
        .count;
      counts.dlp_patterns = (await prisma.dlpPattern.deleteMany({ where: { organizationId } }))
        .count;

      // Stage 12 — retained audit (pseudonymised, D-18) + plugin installs
      // (D-19: organizationId = :org only, NEVER the NULL instance rows).
      counts.dlp_unmask_events = (
        await prisma.dlpUnmaskEvent.updateMany({
          where: { organizationId },
          data: { actorUserId: "erased" },
        })
      ).count;
      counts.plugin_installs = (
        await prisma.pluginInstall.deleteMany({ where: { organizationId } })
      ).count;

      // Stage 13 — keys and config (system_config: NEVER the NULL instance rows).
      counts.api_keys = (await prisma.apiKey.deleteMany({ where: { organizationId } })).count;
      counts.system_config = (
        await prisma.systemConfig.deleteMany({ where: { organizationId } })
      ).count;

      // Stage 14 — enterprise backup destinations + web-studio rows
      // (children before the project aggregate root).
      counts.backup_destinations = (
        await prisma.backupDestination.deleteMany({ where: { organizationId } })
      ).count;
      counts.web_studio_audit_reports = (
        await prisma.webStudioAuditReport.deleteMany({ where: { organizationId } })
      ).count;
      counts.web_studio_settings = (
        await prisma.webStudioSetting.deleteMany({ where: { organizationId } })
      ).count;
      counts.web_studio_projects = (
        await prisma.webStudioProject.deleteMany({ where: { organizationId } })
      ).count;

      // Stage 15 — membership tombstone (never a delete: re-add resurrects).
      counts.organization_members = (
        await prisma.organizationMember.updateMany({
          where: { organizationId, deletedAt: null },
          data: { deletedAt: now() },
        })
      ).count;

      // Stage 16 — the organization row SURVIVES as an anonymised anchor
      // (retained billing rows keep their Restrict FK to it).
      const erasedName = `erased-${opaqueHex(8)}`;
      counts.organizations = (
        await prisma.organization.updateMany({
          where: { id: organizationId },
          data: { name: erasedName, slug: erasedName, deletedAt: now() },
        })
      ).count;

      return { step: "core.rows", status: "ok", counts };
    } catch (err: unknown) {
      logger.error("[tenant-purge] rows step failed", {
        errorCode: PURGE_ERROR_CODES.rowsFailed,
        tables: Object.keys(counts).length,
        error: err instanceof Error ? err.name : "unknown",
      });
      return {
        step: "core.rows",
        status: "failed",
        counts,
        errorCode: PURGE_ERROR_CODES.rowsFailed,
      };
    }
  }

  async function runIdentity(
    organizationId: string,
    inputs: CapturedInputs,
  ): Promise<PurgeStepResult> {
    let anonymised = 0;
    let skipped = 0;
    try {
      for (const userId of inputs.users) {
        // NEVER trust `manifest.users` (security review, 2026-11-19): a user
        // is anonymised only if this organization actually had a membership
        // row for them (tombstoned included — stage 15 ran). A corrupt or
        // tampered manifest listing an outsider is skipped, not obeyed.
        const belongsHere = await prisma.organizationMember.count({
          where: { organizationId, userId },
        });
        if (belongsHere === 0) {
          skipped += 1;
          continue;
        }

        // Q-02: this org's memberships are already tombstoned (stage 15).
        const otherLive = await prisma.organizationMember.count({
          where: { userId, deletedAt: null },
        });
        if (otherLive > 0) {
          skipped += 1;
          continue;
        }

        const opaque = opaqueHex();
        // The bcrypt salt must be a REAL salt (authService uses SALT_ROUNDS =
        // 12 and stores the same value in `User.salt`); the hash is of a
        // discarded random secret, so the old credential is unrecoverable and
        // the NOT NULL passwordHash/salt contract still holds.
        const salt = await bcrypt.genSalt(12);
        const passwordHash = await bcrypt.hash(opaqueHex(32), salt);
        const stamp = now();
        await prisma.user.update({
          where: { id: userId },
          data: {
            username: `erased-${opaque}`,
            email: `${opaque}@invalid`,
            passwordHash,
            salt,
            firstName: null,
            lastName: null,
            avatar: null,
            customInstructions: null,
            disabledAt: stamp,
            tokensValidAfter: stamp,
          },
        });
        anonymised += 1;
      }
      return { step: "core.identity", status: "ok", counts: { anonymised, skipped } };
    } catch (err: unknown) {
      logger.error("[tenant-purge] identity step failed", {
        errorCode: PURGE_ERROR_CODES.identityFailed,
        anonymised,
        skipped,
        error: err instanceof Error ? err.name : "unknown",
      });
      return {
        step: "core.identity",
        status: "failed",
        counts: { anonymised, skipped },
        errorCode: PURGE_ERROR_CODES.identityFailed,
      };
    }
  }

  async function runAuthCache(inputs: CapturedInputs): Promise<PurgeStepResult> {
    let users = 0;
    try {
      for (const userId of inputs.users) {
        await deps.invalidateAuthCache(userId);
        users += 1;
      }
      return { step: "core.authCache", status: "ok", counts: { users } };
    } catch (err: unknown) {
      logger.error("[tenant-purge] auth-cache step failed", {
        errorCode: PURGE_ERROR_CODES.authCacheFailed,
        users,
        error: err instanceof Error ? err.name : "unknown",
      });
      return {
        step: "core.authCache",
        status: "failed",
        counts: { users },
        errorCode: PURGE_ERROR_CODES.authCacheFailed,
      };
    }
  }

  return {
    async purgeOrganizationData(input): Promise<PurgeStepResult[]> {
      const { organizationId, only, manifest } = input;

      // ── Input validation BEFORE any query (security review, 2026-11-19) ──
      // `deleteMany({ where: { organizationId: undefined } })` drops the
      // filter entirely; this must be impossible to reach.
      if (typeof organizationId !== "string" || !UUID_PATTERN.test(organizationId)) {
        throw new TenantPurgeInputError("organizationId must be a UUID");
      }
      if (only !== undefined) {
        if (
          !Array.isArray(only) ||
          only.length === 0 ||
          only.some((step) => !PURGE_STEP_ORDER.includes(step))
        ) {
          throw new TenantPurgeInputError("only must be a non-empty list of known purge steps");
        }
      }
      if (manifest !== undefined) {
        if (!isWellFormedManifest(manifest)) {
          throw new TenantPurgeInputError("manifest is malformed");
        }
        // A manifest is destructive replay: it must belong to THIS tenant.
        if (manifest.organizationId !== organizationId) {
          throw new TenantPurgeInputError("manifest belongs to another organization");
        }
      }

      const requested = new Set<PurgeStepId>(only ?? PURGE_STEP_ORDER);

      // Resolve the input set ONCE, before any delete. A supplied manifest is
      // the durable source (D-09) — the rows may already be gone, so they are
      // never re-read; otherwise capture at call start.
      let inputs: CapturedInputs | null = null;
      let captureError = false;
      const needsCapture = ["core.storage", "core.vectors", "core.identity", "core.authCache"].some(
        (step) => requested.has(step as PurgeStepId),
      );
      if (needsCapture) {
        try {
          inputs = manifest ? inputsFromManifest(manifest) : await captureInputs(prisma, organizationId);
        } catch (err: unknown) {
          captureError = true;
          logger.error("[tenant-purge] manifest capture failed", {
            errorCode: PURGE_ERROR_CODES.captureFailed,
            error: err instanceof Error ? err.name : "unknown",
          });
        }
      }

      const results: PurgeStepResult[] = [];
      for (const step of PURGE_STEP_ORDER) {
        if (!requested.has(step)) continue;

        if (captureError && step !== "core.rows") {
          results.push({
            step,
            status: "failed",
            errorCode: PURGE_ERROR_CODES.captureFailed,
          });
          continue;
        }

        switch (step) {
          case "core.storage":
            results.push(await runStorage(organizationId, inputs!));
            break;
          case "core.vectors":
            results.push(await runVectors(inputs!));
            break;
          case "core.rows":
            results.push(await runRows(organizationId));
            break;
          case "core.identity":
            results.push(await runIdentity(organizationId, inputs!));
            break;
          case "core.authCache":
            results.push(await runAuthCache(inputs!));
            break;
        }
      }

      return results;
    },
  };
}
