// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * DLP chat re-composition service (Phase 192 plan 03 — D-08/D-09).
 *
 * At stream end (exactly once — never per-token), the server re-composes
 * [CLASS_N] placeholders in the assistant answer for users holding
 * `dlp:unmask` in a DLP-on workspace, gated by the citing/attached
 * documents' IDs. Widget visitors NEVER receive re-composed text (hard
 * never — the entity map is structurally never loaded for widget requests,
 * T-192-12). Masked text remains the persisted canonical (A4); the done
 * payload carries the per-request re-composed text.
 *
 * Gate ladder (evaluation order is load-bearing — cheapest and hardest
 * gates first):
 *   1. widget hard-never (isWidgetSource → unchanged, NO entity-map load)
 *   2. workspace DLP toggle (dlpDocumentScanEnabled off → unchanged)
 *   3. permission (resolveWorkspaceRole + dlp:unmask via the single
 *      resolver — Phase 189 D-07, never a parallel role check)
 *   4. explicit owner/author + local non-:cloud destination (Phase 281 D-08)
 *   5. cited/attached documentIds (empty → unchanged, no map load)
 *   6. entity map load (buildRecompositionMap over the deduped union)
 *   7. tolerant per-placeholder substitution
 *
 * Any gate failure returns the input text UNCHANGED — masking stays; a
 * re-composition failure never breaks the chat (fail-closed, never throws).
 *
 * Encryption discipline (V7 no-PII, T-192-13): decrypted originals flow
 * ONLY into the substituted string. Logger calls carry counts/classes/
 * placeholders — never entity values, never the decrypted text.
 *
 * Prisma singleton from ../utils/prisma (repo hard rule — never
 * `new PrismaClient()`).
 */
import prisma from "../utils/prisma";
import type { DlpEntityClass, SourceCitation } from "@simmetric-chat/shared";
// Phase 192 plan 04 unification: buildPlaceholderRegex is OWNED by
// dlpEntityService.ts (the plan-03 local copy was a wave-3 merge-order
// hand-off; behavior pinned by dlpRecompose.test.ts and the identical
// regex lives in the single export now).
import {
  buildRecompositionMap,
  buildPlaceholderRegex,
  entityClassesOf,
  hasResidualPlaceholder,
} from "./dlpEntityService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { getEffectivePermissions } from "../utils/auth";
import { logger } from "../utils/logger";
import { describeBoundaryError } from "../utils/boundaryError";
import {
  partitionDocumentIdsByAccess,
  resolveAccessContext,
} from "./accessService";
// Phase 281 (DLP-02, D-08): the recompose gate is narrowed with the same
// owner/author and local non-:cloud destination rules as the secret reveal
// path. Recompose NEVER reads ChatSecret rows (document [CLASS_N] only).
import { isChatDestinationLocal, type ChatDestinationSelection } from "./chatDestinationService";
import { isChatSecretOwner } from "./chatSecretAccessService";

// Plan-03 public surface kept: dlpRecompose.test.ts (and any consumer) can
// keep importing buildPlaceholderRegex from THIS module — the single
// definition lives in dlpEntityService.ts.
export { buildPlaceholderRegex };

/** Options for recomposeForUser — all provenance + gate inputs. */
export interface RecomposeOptions {
  /** Citing documents from result.sources (SourceCitation[].documentId). */
  citedDocumentIds: string[];
  /** Attached-document path (ragContext injection; chat.ts:848-860). */
  attachedDocumentIds: string[];
  userId: string;
  workspaceId: string;
  /** Chat being recomposed — D-08 owner/author and local-destination gate inputs. */
  chatId: string;
  /** req.user — threaded to resolveWorkspaceRole + getEffectivePermissions. */
  user: unknown;
  /** D-08 hard never — widget requests are structurally excluded. */
  isWidgetSource: boolean;
  /** Phase 291 (WR-04): request correlation id for the fail-closed degrade log. */
  requestId?: string;
  /**
   * Effective turn selection (per-request providerId/model override merged
   * with the chat row), matching the selection used for vault eligibility.
   * WR-02: gate 4a must resolve the destination the turn actually dispatches
   * to, not only the stored chat row.
   */
  providerId?: string | null;
  model?: string | null;
}

/**
 * Extract + dedupe documentIds from the run's citations (D-08
 * citation-gating input). Filter Boolean (pageSlug-carrying archive
 * citations have no documentId) + Set dedupe (multiple chunks cite the
 * same document). Empty when sources are absent — the attached-document
 * path carries provenance separately via attachedDocumentIds.
 */
export function extractCitedDocumentIds(
  sources: SourceCitation[] | undefined,
): string[] {
  const ids = (sources ?? [])
    .map((s) => s.documentId)
    .filter((id): id is string => Boolean(id));
  return [...new Set(ids)];
}

/**
 * Honest substitution result (Phase 248 D-16/D-17).
 *
 * `placeholders` carries only the tokens actually substituted, deduplicated
 * and in stable map-iteration order (buildRecompositionMap orders by
 * placeholder ascending), so its length is the distinct-count. `occurrences`
 * is the TOTAL textual replacements across the whole text. Neither count is
 * ever derived from `map.size` — the map is a superset of what the text
 * contained (Pitfall 1: the count that lies).
 */
export interface SubstitutionReport {
  text: string;
  placeholders: string[];
  occurrences: number;
}

/**
 * Substitute mapped placeholders into `text` and report what actually
 * happened, with the tolerant per-placeholder regex (Pitfall 3(a):
 * case-insensitive, whitespace-tolerant — "[ PERSON_1 ]", "[person_1]",
 * "[Person_1]" all resolve). Unmapped placeholders (document not cited /
 * gate failed / decrypt dropped) stay as the literal token — partial
 * masking, never an error.
 *
 * Two passes, both load-bearing:
 *  1. Count matches against the ORIGINAL text — computing the count on the
 *     evolving output would let an inserted plaintext value fabricate or
 *     suppress a later match (cross-contamination), and the old
 *     `includes` pre-check defeated the tolerant regex (Pitfall 3).
 *  2. Replace only the counted placeholders with a FUNCTION replacer, so a
 *     decrypted value containing `$&`, `$1`, `$'` or `` $` `` is inserted
 *     literally and never reinterpreted as a replacement pattern
 *     (Pitfall 2 / T-248-05).
 *
 * Substituted output is NOT re-scanned: every match is collected against the
 * ORIGINAL text and the result is assembled by splicing from the end, so a
 * substituted value that happens to contain a placeholder-shaped token can
 * never be matched or replaced a second time (T-248-05 audit integrity).
 */
export function substituteWithReport(
  text: string,
  map: Map<string, string>,
): SubstitutionReport {
  type Hit = { index: number; length: number; placeholder: string };
  const hits: Hit[] = [];
  for (const placeholder of map.keys()) {
    for (const match of text.matchAll(buildPlaceholderRegex(placeholder))) {
      const index = match.index ?? -1;
      if (index < 0) continue;
      hits.push({ index, length: match[0].length, placeholder });
    }
  }

  // Deterministic overlap resolution: the earlier match wins; at the same
  // index the longer token wins. Only hits in the ORIGINAL text are ever
  // considered, so inserted values can never enter this set.
  hits.sort((a, b) => a.index - b.index || b.length - a.length);
  const accepted: Hit[] = [];
  let coveredUntil = -1;
  for (const hit of hits) {
    if (hit.index < coveredUntil) continue;
    accepted.push(hit);
    coveredUntil = hit.index + hit.length;
  }

  // Assemble in one left-to-right pass over the ORIGINAL text. Values are
  // appended as literal parts, never scanned, and total work is linear in the
  // text plus the replacement sizes (no repeated re-slicing).
  const parts: string[] = [];
  let cursor = 0;
  for (const hit of accepted) {
    parts.push(text.slice(cursor, hit.index));
    parts.push(map.get(hit.placeholder) as string);
    cursor = hit.index + hit.length;
  }
  parts.push(text.slice(cursor));
  const out = parts.join("");

  return {
    text: out,
    placeholders: [...new Set(accepted.map((hit) => hit.placeholder))].sort(),
    occurrences: accepted.length,
  };
}

/**
 * Whether the requesting user holds `dlp:unmask` in this workspace.
 * Resolved through the Phase 189 single-resolver contract:
 * resolveWorkspaceRole (admin bypass rides its admin arm) + the
 * dlp:unmask permission from the SAME req.user payload
 * (getEffectivePermissions) — never a parallel role check.
 */
async function canUnmask(
  userId: string,
  workspaceId: string,
  user: unknown,
): Promise<boolean> {
  const role = await resolveWorkspaceRole(userId, workspaceId, user);
  if (!role) return false;
  const perms = getEffectivePermissions(user);
  return perms.includes("dlp:unmask");
}

/**
 * What an actual unmask did (Phase 248 D-15/D-16/D-17) — the shape the
 * audit arms forward to the event seam. Counts are measured at substitution
 * time, never from `map.size`.
 */
export interface UnmaskReport {
  /** Deduped cited ∪ attached request scope (A1 — not contributor-only). */
  documentIds: string[];
  /** Tokens actually substituted, deduped, ascending (D-16). */
  placeholders: string[];
  /** Distinct classes derived from `placeholders` (D-16). */
  entityClasses: DlpEntityClass[];
  /** `placeholders.length` — the single distinct-count truth. */
  distinctCount: number;
  /** TOTAL textual occurrences replaced (D-17). */
  occurrences: number;
  /** `partial` when a known-class token remains in the returned text (D-15). */
  outcome: "full" | "partial";
}

/**
 * One gate ladder for both exported entry points.
 *
 * Returns `{ text, report: null }` for EVERY gate miss (widget, zero
 * document ids, toggle off, no `dlp:unmask`, empty map, thrown error) AND
 * for a re-composition that substituted zero placeholders: the gate passed
 * but nothing was unmasked, so there is nothing to audit and the seam must
 * never see a zero-substitution event (D-03). A complete report is returned
 * only after a real substitution.
 *
 * T-192-12 (widget PII leak): the isWidgetSource hard gate sits BEFORE
 * any entity-map load — buildRecompositionMap is never called for widget
 * requests (pinned by the negative test asserting zero calls).
 * T-192-13 (re-composition IDOR): the map is built ONLY over the
 * cited/attached documentIds the request itself surfaced; a forged
 * documentId yields no entity rows (empty map → text unchanged).
 */
async function runRecompositionLadder(
  text: string,
  opts: RecomposeOptions,
): Promise<{ text: string; report: UnmaskReport | null }> {
  try {
    // Gate 1 — widget hard-never (D-08): no entity load, no DB touch.
    if (opts.isWidgetSource) {
      return { text, report: null };
    }

    // Gate 2 — cited/attached documents (D-08 provenance): without any
    // document anchor there is nothing to resolve (no map, no cost).
    const documentIds = [...new Set([...opts.citedDocumentIds, ...opts.attachedDocumentIds])];
    if (documentIds.length === 0) {
      return { text, report: null };
    }

    // Gate 3 — workspace DLP toggle (D-08): one read, only for chat
    // requests that cite documents. The organizationId feeds the per-request
    // access context below (Phase 278 D-08).
    const workspace = await prisma.workspace.findUnique({
      where: { id: opts.workspaceId },
      select: { dlpDocumentScanEnabled: true, organizationId: true },
    });
    if (!workspace?.dlpDocumentScanEnabled) {
      return { text, report: null };
    }

    // Gate 4 — permission (Phase 189 D-07 single resolver + dlp:unmask).
    if (!(await canUnmask(opts.userId, opts.workspaceId, opts.user))) {
      return { text, report: null };
    }

    // Gate 4a — explicit owner/author + local non-:cloud destination
    // (Phase 281 D-08): only the chat owner receives stream-end document
    // recompose, and only while the chat resolves to a local destination.
    // Missing/soft-deleted chat, NULL legacy createdBy and any non-owner
    // (including admins) fail closed with the masked text unchanged.
    const chat = await prisma.chat.findFirst({
      where: { id: opts.chatId, workspaceId: opts.workspaceId },
      select: {
        createdBy: true,
        workspaceId: true,
        providerId: true,
        model: true,
        deletedAt: true,
      },
    });
    if (!chat || chat.deletedAt !== null) {
      return { text, report: null };
    }
    if (!isChatSecretOwner(chat, opts.userId)) {
      return { text, report: null };
    }
    const selection: ChatDestinationSelection | undefined =
      opts.providerId !== undefined || opts.model !== undefined
        ? {
            ...(opts.providerId !== undefined ? { providerId: opts.providerId } : {}),
            ...(opts.model !== undefined ? { model: opts.model } : {}),
          }
        : undefined;
    const destinationLocal = selection
      ? await isChatDestinationLocal(chat, opts.userId, selection)
      : await isChatDestinationLocal(chat, opts.userId);
    if (!destinationLocal) {
      return { text, report: null };
    }

    // Gate 4b — document ACL (Phase 278 D-08): filter the deduped
    // cited∪attached union through the shared predicate BEFORE the entity
    // map load, so placeholders from a restricted document are never
    // recomposed. Missing/forged ids fall out of `accessible` and an empty
    // allowlist short-circuits to the unchanged masked text (never a map
    // load). Widget requests returned at Gate 1 before any of this runs.
    const ctx = await resolveAccessContext({
      userId: opts.userId,
      user: opts.user,
      organizationId: workspace.organizationId,
    });
    const { accessible } = await partitionDocumentIdsByAccess(ctx, documentIds);
    const allowedDocumentIds = documentIds.filter((id) => accessible.has(id));
    if (allowedDocumentIds.length === 0) {
      return { text, report: null };
    }

    // Gate 5 — entity map over the ACL-accessible cited∪attached union.
    const map = await buildRecompositionMap(allowedDocumentIds);
    if (map.size === 0) {
      return { text, report: null };
    }

    // Gate 6 — honest substitution: counts against the original text.
    const substitution = substituteWithReport(text, map);
    if (substitution.placeholders.length === 0) {
      // Gate passed, but nothing was unmasked: no audit event (D-03).
      return { text, report: null };
    }

    const report: UnmaskReport = {
      documentIds: allowedDocumentIds,
      placeholders: substitution.placeholders,
      entityClasses: entityClassesOf(substitution.placeholders),
      distinctCount: substitution.placeholders.length,
      occurrences: substitution.occurrences,
      outcome: hasResidualPlaceholder(substitution.text) ? "partial" : "full",
    };

    logger.info("[dlp-recompose] stream-end re-composition applied", {
      workspaceId: opts.workspaceId,
      documentCount: allowedDocumentIds.length,
      distinctCount: report.distinctCount,
      occurrences: report.occurrences,
      // Counts/classes only — NEVER the decrypted values (V7 no-PII).
    });
    return { text: substitution.text, report };
  } catch (err: unknown) {
    // Fail-closed: any gate/DB/decrypt error returns the masked text —
    // a re-composition failure must never break the chat stream.
    logger.warn("[dlp-recompose] re-composition skipped (fail-closed)", {
      requestId: opts.requestId,
      workspaceId: opts.workspaceId,
      stage: "dlp.recompose",
      boundary: describeBoundaryError("dlp.recompose", err),
    });
    return { text, report: null };
  }
}

/**
 * Re-compose DLP placeholders in `text` AND report what actually happened
 * (Phase 248 D-03/D-15/D-16/D-17). The audit arms (plan 04) consume the
 * report; `report` is null on every gate miss and on zero substitutions.
 */
export async function recomposeForUserWithReport(
  text: string,
  opts: RecomposeOptions,
): Promise<{ text: string; report: UnmaskReport | null }> {
  return runRecompositionLadder(text, opts);
}

/**
 * Re-compose DLP placeholders in `text` for the requesting user (D-08).
 *
 * Returns the input text UNCHANGED when any gate fails (widget source,
 * toggle off, permission missing, no cited/attached documents) or when
 * the map load/substitution throws — masking stays, the chat continues
 * (fail-closed: re-composition is a presentation courtesy, never a
 * correctness requirement).
 *
 * Signature preserved: the chat arms keep calling this until plan 04
 * swaps them to `recomposeForUserWithReport`.
 */
export async function recomposeForUser(
  text: string,
  opts: RecomposeOptions,
): Promise<string> {
  return (await runRecompositionLadder(text, opts)).text;
}