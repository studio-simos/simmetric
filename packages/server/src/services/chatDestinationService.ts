// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-01/D-06) — local chat destination predicate.
 *
 * ONE server-side decision point for "is this chat's resolved destination
 * local and non-`:cloud`?". Every caller (scan-time vault eligibility and the
 * reveal-time gate) uses this function so no caller can fork the host/model
 * predicate. It reuses the exact chain a new turn uses
 * (`resolveTurnProviderConfig`, strict model resolution) and feeds the single
 * cloud/local predicate (`classifyDlpModelCloud`) the same effective base URL
 * the turn dispatch uses (`resolveOllamaUrl` for ollama providers).
 *
 * Fail-closed: a null resolution, a resolved non-ollama/non-local/`:cloud`
 * destination, or any thrown error is NOT local.
 */
import { classifyDlpModelCloud } from "./dlpModelService";
import { resolveOllamaUrl } from "./providerService";
import { resolveTurnProviderConfig } from "../agent/modelChain";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import prisma from "../utils/prisma";

export interface ChatDestinationTarget {
  workspaceId: string;
  providerId: string | null;
  model: string;
  organizationId?: string;
}

export interface ChatDestinationSelection {
  providerId?: string | null;
  model?: string | null;
}

/**
 * Resolve the chat's destination through the turn model chain and classify it
 * with `classifyDlpModelCloud`. Returns true ONLY for a local, non-`:cloud`
 * ollama destination. Fail-closed on every other arm.
 */
export async function isChatDestinationLocal(
  chat: ChatDestinationTarget,
  principalUserId?: string,
  selection?: ChatDestinationSelection,
): Promise<boolean> {
  try {
    const agentConfig = await prisma.workspaceAgentConfig.findUnique({
      where: { workspaceId: chat.workspaceId },
    });
    const resolution = await resolveTurnProviderConfig({
      providerId: selection?.providerId ?? chat.providerId,
      model: selection?.model ?? chat.model,
      agentConfig: agentConfig
        ? {
            providerId: agentConfig.providerId ?? null,
            model: agentConfig.model ?? null,
          }
        : null,
      principalUserId,
      strictModelResolution: true,
      env: getEnv(),
      temperature: agentConfig?.temperature ?? 0.7,
    });
    if (!resolution.config) return false;
    const { type, model, baseUrl: rawBaseUrl } = resolution.config;
    const baseUrl = type === "ollama" ? resolveOllamaUrl(rawBaseUrl) : rawBaseUrl;
    return !classifyDlpModelCloud(type, model, baseUrl);
  } catch (err: unknown) {
    logger.warn(
      "[chat-destination] destination resolution failed — treating as non-local",
      {
        workspaceId: chat.workspaceId,
        error: err instanceof Error ? err.message : String(err),
      },
    );
    return false;
  }
}
