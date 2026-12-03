// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 10 (D-135.a) — per-call actor claim for `source === "plugin"` MCP
 * connections.
 *
 * The channel is stateless and workspace-scoped: the MCP client resolves the
 * connection headers once, caches the client, and the SDK silently drops a
 * per-call `Authorization` header (`RESERVED_REQUEST_HEADER_NAMES`). The only
 * way to tell the plugin's MCP server who started the chat is a custom header
 * carrying a value the core signs and the plugin verifies.
 *
 * Wire format:
 *
 *   <base64url(JSON.stringify(claim))>.<base64url(HMAC-SHA256(secret, "ws-actor:" + body))>
 *
 * The `ws-actor:` domain prefix keeps this signature from being replayable in
 * any other HMAC context that shares a secret. The claim never carries a
 * `projectId`: the core chat is workspace-scoped (D-134.a); the plugin binds
 * the project to its own task at `ws_task_begin`.
 *
 * Security: the secret is never interpolated into a message, a log line or a
 * thrown error. Validation errors name the FIELD, never the value.
 */

import { createHmac } from "node:crypto";

/** D-135.a — the signed claim shape shared with the plugin's verifier. */
export interface ActorClaim {
  v: 1;
  userId: string;
  workspaceId: string;
  chatId: string;
  runId: string;
  /** Issued-at, epoch seconds. */
  iat: number;
  /** Expiry, epoch seconds. */
  exp: number;
}

export interface ActorClaimInput
  extends Omit<ActorClaim, "v" | "iat" | "exp"> {
  /** How long the claim stays valid. Defaults to 300 seconds. */
  ttlSeconds?: number;
}

const CLAIM_DOMAIN = "ws-actor:";
const DEFAULT_TTL_SECONDS = 300;
const MIN_SECRET_LENGTH = 1;

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    // Static message, field name only — never the value.
    throw new Error(`actorClaim: "${field}" must be a non-empty string`);
  }
  return value;
}

/**
 * Sign the per-call actor claim.
 *
 * @param secret  HMAC secret (`WEBSTUDIO_AGENT_CLAIM_SECRET`), non-empty.
 * @param input   Identity fields plus an optional TTL.
 * @param now     Epoch seconds, injectable for deterministic tests.
 */
export function buildActorClaim(
  secret: string,
  input: ActorClaimInput,
  now: number = Math.floor(Date.now() / 1000),
): string {
  if (typeof secret !== "string" || secret.length < MIN_SECRET_LENGTH) {
    throw new Error("actorClaim: secret must be a non-empty string");
  }
  const userId = requireNonEmptyString(input.userId, "userId");
  const workspaceId = requireNonEmptyString(input.workspaceId, "workspaceId");
  // chatId may legitimately be empty on non-chat runs (widget/plan callers),
  // so it is validated as a string but allowed to be blank.
  if (typeof input.chatId !== "string") {
    throw new Error('actorClaim: "chatId" must be a string');
  }
  const runId = requireNonEmptyString(input.runId, "runId");

  const ttlSeconds =
    typeof input.ttlSeconds === "number" && Number.isFinite(input.ttlSeconds)
      ? Math.max(0, Math.floor(input.ttlSeconds))
      : DEFAULT_TTL_SECONDS;

  const claim: ActorClaim = {
    v: 1,
    userId,
    workspaceId,
    chatId: input.chatId,
    runId,
    iat: now,
    exp: now + ttlSeconds,
  };

  const body = Buffer.from(JSON.stringify(claim), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(CLAIM_DOMAIN + body)
    .digest("base64url");
  return `${body}.${signature}`;
}
