// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-06/D-10) — shared fail-closed reveal authorization
 * helpers for local-chat vaulted secrets.
 *
 * Every reveal arm (the reveal route gate ladder and the GET messages
 * response-only revealability metadata) consumes these helpers so the
 * permission, owner, DLP-toggle and local-destination decisions cannot fork.
 *
 * Fail-closed everywhere:
 *   - `hasDlpUnmaskPermission`: single-resolver contract (resolveWorkspaceRole
 *     + the dlp:unmask effective permission from the same req.user payload).
 *   - `isChatSecretOwner`: explicit `chat.createdBy === userId`; NULL fails
 *     closed and there is no admin/workspace-role bypass.
 *   - `isDlpEnabledForChatSecrets`: the STRICT (fail-closed) variant of the
 *     single DLP_ENABLED resolver (Phase 291, D-07 + code-review WR-07) —
 *     a config read failure propagates so the reveal predicate denies and the
 *     reveal route answers 500 instead of treating an unknown value as on.
 *   - `isChatSecretRevealAllowed`: all four gates; any thrown error is false.
 */
import { isDlpEnabledStrict } from "./dlpEnabledService";
import { isChatDestinationLocal } from "./chatDestinationService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { getEffectivePermissions } from "../utils/auth";
import type {
  ChatDestinationSelection,
  ChatDestinationTarget,
} from "./chatDestinationService";

/** Chat fields needed by the reveal gate (owner + destination target). */
interface ChatSecretRevealChat extends ChatDestinationTarget {
  createdBy?: string | null;
}

/** Input for the combined revealability / reveal-gate predicate. */
export interface ChatSecretRevealAllowedInput {
  chat: ChatSecretRevealChat | null | undefined;
  userId: string;
  workspaceId: string;
  user: unknown;
  /** WR-12: effective turn selection recorded on the message (optional). */
  selection?: ChatDestinationSelection;
}

/**
 * Whether the requesting user holds `dlp:unmask` in this workspace.
 * Resolved through the Phase 189 single-resolver contract — admins get the
 * permission through the resolver only, never a parallel role check.
 */
export async function hasDlpUnmaskPermission(
  userId: string,
  workspaceId: string,
  user: unknown,
): Promise<boolean> {
  const role = await resolveWorkspaceRole(userId, workspaceId, user);
  if (!role) return false;
  return getEffectivePermissions(user).includes("dlp:unmask");
}

/**
 * Explicit owner/author check (D-06): `chat.createdBy === userId`.
 * NULL/legacy `createdBy` fails closed; there is no admin bypass.
 */
export function isChatSecretOwner(
  chat: { createdBy?: string | null } | null | undefined,
  userId: string,
): boolean {
  return Boolean(chat?.createdBy && chat.createdBy === userId);
}

/**
 * DLP must be enabled globally for chat-secret reveal to be allowed.
 * Phase 291 (D-07): single shared resolver — no inline DLP_ENABLED comparison
 * here. WR-07: the strict variant is used so an unreadable DLP_ENABLED row
 * fails closed (propagates; the reveal route answers 500 and the revealability
 * predicate returns false) instead of fail-open `true`.
 */
export async function isDlpEnabledForChatSecrets(): Promise<boolean> {
  return isDlpEnabledStrict();
}

/**
 * Owner/author AND `dlp:unmask` AND DLP enabled — the destination-independent
 * gates. Exported so the chat-list revealability pass can check a per-message
 * recorded selection (WR-12) without forking or skipping the base gates.
 */
export async function isChatSecretRevealBaseAllowed(
  input: Omit<ChatSecretRevealAllowedInput, "selection">,
): Promise<boolean> {
  try {
    const { chat, userId, workspaceId, user } = input;
    if (!isChatSecretOwner(chat, userId)) return false;
    if (!chat) return false;
    if (!(await hasDlpUnmaskPermission(userId, workspaceId, user))) return false;
    if (!(await isDlpEnabledForChatSecrets())) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Combined fail-closed revealability predicate: owner/author AND
 * `dlp:unmask` AND DLP enabled AND a local non-`:cloud` destination resolved
 * at evaluation time. Any thrown error is treated as false (deny).
 */
export async function isChatSecretRevealAllowed(
  input: ChatSecretRevealAllowedInput,
): Promise<boolean> {
  try {
    if (!(await isChatSecretRevealBaseAllowed(input))) return false;
    const { chat, userId, selection } = input;
    if (!chat) return false;
    return await isChatDestinationLocal(chat, userId, selection);
  } catch {
    return false;
  }
}
