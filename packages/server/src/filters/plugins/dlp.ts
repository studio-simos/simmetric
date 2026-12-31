// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { FilterPlugin, FilterContext } from "../types";
import { scanContentAsync, resolveActiveScanPatterns } from "../../services/dlpFilter";
import { createSecretAllocator, maskChatSecrets } from "../../services/chatMaskingService";
import type { ChatSecretEntry } from "../../services/chatSecretService";
import { getSetting } from "../../services/systemConfigService";
import { isDlpEnabled } from "../../services/dlpEnabledService";
import { logEvent } from "../../services/eventLogService";
import { logger } from "../../utils/logger";
import { describeBoundaryError } from "../../utils/boundaryError";

/**
 * SEC-05 (252-01, D-04): the ONLY shape a DLP match may take once it leaves
 * the scan — one aggregated entry per detected type. The matched text never
 * crosses this boundary, and no hash replaces it either: a truncated hash of
 * a low-entropy value is reversible by dictionary and would be a false
 * guarantee. The accumulator below therefore cannot carry a text field.
 */
export interface DlpMatchCount {
  type: string;
  count: number;
}

const dlpMatchesByChat = new Map<string, DlpMatchCount[]>();

/**
 * Aggregate a scan result's matches into one `{ type, count }` entry per
 * type, sorted by type so the persisted metadata and the streamed payload
 * are deterministic (D-04).
 */
export function countByType(matches: ReadonlyArray<{ type: string }>): DlpMatchCount[] {
  const counts = new Map<string, number>();
  for (const match of matches) {
    counts.set(match.type, (counts.get(match.type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, count]) => ({ type, count }));
}

export function getAndClearDlpMatches(chatId: string): DlpMatchCount[] {
  const matches = dlpMatchesByChat.get(chatId) ?? [];
  dlpMatchesByChat.delete(chatId);
  return matches;
}

function addDlpMatches(chatId: string, matches: DlpMatchCount[]): void {
  const existing = dlpMatchesByChat.get(chatId) ?? [];
  dlpMatchesByChat.set(chatId, existing.concat(matches));
}

/**
 * Intersect the acting user's roles with the DLP_BYPASS_ROLES config list
 * (260829-n95, DLP_FEATURES_SPEC §2.2).
 *
 * Returns the INTERSECTED role names (empty array = no bypass → caller MUST
 * scan). Safe JSON.parse with [] fallback: a malformed value is fail-closed —
 * a broken config can never silently disable redaction. Legacy callers that
 * omit ctx.userRoles (undefined / empty) can never bypass.
 *
 * When the intersection is non-empty this function ALSO fires the
 * `dlp.bypassed` audit event (fire-and-forget), logging WHO bypassed (the
 * intersected role names) + the origin surface — never the content
 * (spec §4.6: the log is for traceability, not content reconstruction).
 */
async function resolveDlpBypassRoles(
  ctx: Pick<FilterContext, "userRoles" | "chatId" | "userId" | "source" | "metadata">,
): Promise<string[]> {
  if (!ctx.userRoles || ctx.userRoles.length === 0) return [];

  let bypassRoles: string[] = [];
  try {
    const parsed: unknown = JSON.parse((await getSetting("DLP_BYPASS_ROLES")).value || "[]");
    if (Array.isArray(parsed)) {
      bypassRoles = parsed.filter((r): r is string => typeof r === "string");
    }
  } catch {
    // Malformed config → no bypass (fail-closed, spec §4.6 audit integrity).
    return [];
  }
  if (bypassRoles.length === 0) return [];

  const intersected = ctx.userRoles.filter(r => bypassRoles.includes(r));
  if (intersected.length > 0) {
    // Phase 291 (DLP-01, D-01): a non-streaming turn runs both the inlet and
    // the outlet plugin on the SAME request; the route marks the outlet ctx
    // once the inlet already emitted the single per-turn bypass audit, so the
    // event fires exactly once (never a duplicate dlp.bypassed row).
    const alreadyLogged = ctx.metadata?.dlpBypassAlreadyLogged === true;
    if (!alreadyLogged) {
      // Fire-and-forget: an audit-log failure must never block the chat (D-03
      // non-blocking convention shared with publishSSEEvent/recordWidgetEvent).
      // Promise.resolve(...) guards mock/void logEvent impls (no .catch on
      // undefined).
      void Promise.resolve(
        logEvent("dlp", ctx.chatId, "dlp.bypassed", ctx.userId, {
          roles: intersected,
          ...(ctx.source ? { source: ctx.source } : {}),
        }),
      ).catch(() => {});
    }
  }
  return intersected;
}

/**
 * Pure READ variant for callers that need the bypass DECISION without firing
 * the `dlp.bypassed` audit (260829-n95). Used by the handleChatStream inline
 * streaming gate: the plugin inlet already emitted the single dlp.bypassed
 * event for the request, so re-evaluating here must not double-log. Same
 * safe-parse/fail-closed semantics as resolveDlpBypassRoles.
 */
export async function getDlpBypassRoles(userRoles: string[]): Promise<string[]> {
  if (!userRoles || userRoles.length === 0) return [];
  let bypassRoles: string[] = [];
  try {
    const parsed: unknown = JSON.parse((await getSetting("DLP_BYPASS_ROLES")).value || "[]");
    if (Array.isArray(parsed)) {
      bypassRoles = parsed.filter((r): r is string => typeof r === "string");
    }
  } catch {
    return [];
  }
  if (bypassRoles.length === 0) return [];
  return userRoles.filter(r => bypassRoles.includes(r));
}

export const dlpPlugin: FilterPlugin = {
  name: "dlp",
  priority: -1,
  description: "DLP PII redaction (email, credit card, API key, SSN, AWS key, private key)",
  outletStreaming: true,

  inlet: async (ctx: FilterContext): Promise<FilterContext | void> => {
    const dlpEnabled = await isDlpEnabled();
    if (!dlpEnabled) return;

    // 260829-n95: role bypass — skip ALL scanning for this request.
    const bypassRoles = await resolveDlpBypassRoles(ctx);
    if (bypassRoles.length > 0) return;

    // Phase 291 (DLP-01, D-05): a throw in the post-gate masking/scanning
    // body must never escape to runInlet (which would skip masking and let
    // raw text reach the model on a DLP-on turn). Degrade to [REDACTED] with
    // no vault entries and a metadata-only boundary log.
    try {
      // Phase 281 (DLP-02, D-01/D-05): vault-aware JWT chat path. Present only
      // when the caller computed an explicit eligibility; every other caller
      // (connectors, widget proxy, direct plugin tests) keeps the byte-identical
      // scanContentAsync path below.
      if (ctx.chatSecretVault) {
        const patterns = await resolveActiveScanPatterns();
        const allocator = createSecretAllocator({
          patterns,
          reservedText: ctx.chatSecretVault.reservedText,
        });
        const masked = maskChatSecrets(ctx.message, patterns, allocator, {
          allowVault: ctx.chatSecretVault.allowVault,
        });
        if (masked.matches.length > 0) {
          const matchTypes = [...new Set(masked.matches.map(m => m.type))];
          const matchCounts = countByType(masked.matches);
          addDlpMatches(ctx.chatId, matchCounts);
          await logEvent("dlp", ctx.chatId, "dlp.input_match", ctx.userId, {
            matchTypes,
            matchCounts,
            ...(ctx.source ? { source: ctx.source } : {}),
          });
        }
        const chatSecretEntries: ChatSecretEntry[] = ctx.chatSecretVault.allowVault
          ? masked.entries
          : [];
        return {
          ...ctx,
          message: masked.maskedText,
          metadata: { ...ctx.metadata, chatSecretEntries },
        };
      }

      const inputScan = await scanContentAsync(ctx.message);
      if (inputScan.hasMatch) {
        const matchTypes = [...new Set(inputScan.matches.map(m => m.type))];
        const matchCounts = countByType(inputScan.matches);
        addDlpMatches(ctx.chatId, matchCounts);
        // SEC-05 (252-01, D-04): the audit event carries aggregated counts
        // only. The previous {type, text} shape existed for a DlpAuditPanel
        // that no longer exists in this tree; what remains is the rule that
        // the matched text is never persisted or logged.
        await logEvent("dlp", ctx.chatId, "dlp.input_match", ctx.userId, {
          matchTypes,
          matchCounts,
          // 260829-ms8: origin surface from FilterContext (chat | widget);
          // undefined for legacy callers → key omitted from metadata.
          ...(ctx.source ? { source: ctx.source } : {}),
        });
        return { ...ctx, message: inputScan.redactedText };
      }
    } catch (err: unknown) {
      logger.warn("[dlp] inlet mask failed — degrading to [REDACTED]", {
        requestId: ctx.requestId,
        stage: "dlp.inlet",
        boundary: describeBoundaryError("dlp.inlet", err),
      });
      return {
        ...ctx,
        message: "[REDACTED]",
        metadata: { ...ctx.metadata, chatSecretEntries: [] },
      };
    }
  },

  outlet: async (ctx: FilterContext): Promise<FilterContext | void> => {
    const dlpEnabled = await isDlpEnabled();
    if (!dlpEnabled) return;

    if (ctx.streaming) return;

    // 260829-n95: role bypass — same semantics as inlet.
    const bypassRoles = await resolveDlpBypassRoles(ctx);
    if (bypassRoles.length > 0) return;

    // Phase 291 (DLP-01, D-05): same post-gate [REDACTED] degradation as the
    // inlet. The closed stage vocabulary has no dlp.outlet value, so the
    // outlet fallback carries `stage: "dlp.inlet"` (the DLP plugin stage) with
    // a `dlp.outlet` boundary code and the requestId (WR-04).
    try {
      // Phase 281 (DLP-02, D-01/D-05/D-09): vault-aware JWT chat outlet path.
      if (ctx.chatSecretVault) {
        const patterns = await resolveActiveScanPatterns();
        const allocator = createSecretAllocator({
          patterns,
          reservedText: ctx.chatSecretVault.reservedText,
        });
        const masked = maskChatSecrets(ctx.message, patterns, allocator, {
          allowVault: ctx.chatSecretVault.allowVault,
        });
        if (masked.matches.length > 0) {
          const matchTypes = [...new Set(masked.matches.map(m => m.type))];
          const matchCounts = countByType(masked.matches);
          addDlpMatches(ctx.chatId, matchCounts);
          await logEvent("dlp", ctx.chatId, "dlp.output_match", ctx.userId, {
            matchTypes,
            matchCounts,
            ...(ctx.source ? { source: ctx.source } : {}),
          });
        }
        const chatSecretEntries: ChatSecretEntry[] = ctx.chatSecretVault.allowVault
          ? masked.entries
          : [];
        return {
          ...ctx,
          message: masked.maskedText,
          metadata: { ...ctx.metadata, chatSecretEntries },
        };
      }

      const outputScan = await scanContentAsync(ctx.message);
      if (outputScan.hasMatch) {
        const matchTypes = [...new Set(outputScan.matches.map(m => m.type))];
        const matchCounts = countByType(outputScan.matches);
        addDlpMatches(ctx.chatId, matchCounts);
        // SEC-05 (252-01, D-04): aggregated counts only — see inlet.
        await logEvent("dlp", ctx.chatId, "dlp.output_match", ctx.userId, {
          matchTypes,
          matchCounts,
          // 260829-ms8: origin surface from FilterContext (chat | widget);
          // undefined for legacy callers → key omitted from metadata.
          ...(ctx.source ? { source: ctx.source } : {}),
        });
        return { ...ctx, message: outputScan.redactedText };
      }
    } catch (err: unknown) {
      logger.warn("[dlp] outlet mask failed — degrading to [REDACTED]", {
        requestId: ctx.requestId,
        stage: "dlp.inlet",
        boundary: describeBoundaryError("dlp.outlet", err),
      });
      return {
        ...ctx,
        message: "[REDACTED]",
        metadata: { ...ctx.metadata, chatSecretEntries: [] },
      };
    }
  },
};

export default dlpPlugin;