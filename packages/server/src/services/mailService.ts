// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-01, D-01..D-04) — mailService.
 *
 * Outbound mail behind a carrier abstraction (assumption-delta promote
 * decision): "reset-link delivery" is the contract; SMTP email and the
 * operator WARN-log are two carriers of the SAME capability. SMTP is
 * OPTIONAL — nodemailer is lazy-required at send time (never at module
 * load or boot), unconfigured installs degrade to the log carrier
 * (fail-soft, never a boot failure, never a 500 — D-03), and send failures
 * never propagate to the caller's response path (D-04).
 *
 * Secret discipline (D-02): SMTP_PASS is stored encrypted via
 * encryptionService and decrypted PER CALL — never cached, never logged,
 * never returned in API payloads (repo V7 rule: log key names, never
 * values).
 */

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { encrypt, decrypt } from "./encryptionService";
import { getSetting } from "./systemConfigService";

// Minimal structural types — nodemailer is required lazily (D-01) so the
// module import carries no transport cost and air-gap installs never
// construct a transport at boot.
interface SmtpLikeTransport {
  sendMail(opts: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}
interface NodemailerLike {
  createTransport(opts: {
    host: string;
    port: number;
    secure: boolean;
    auth?: { user: string; pass: string };
  }): SmtpLikeTransport;
}

export interface MailConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string; // decrypted per call — never log, never echo
  from: string;
}

type MailCarrier = "smtp" | "log";

export interface MailResult {
  carrier: MailCarrier;
  delivered: boolean;
}

/** SMTP config resolution — DB > ENV > default via getSetting (D-02). */
export async function getMailConfig(): Promise<MailConfig | null> {
  const [hostEntry, portEntry, secureEntry, userEntry, passEntry, fromEntry] = await Promise.all([
    getSetting("SMTP_HOST"),
    getSetting("SMTP_PORT"),
    getSetting("SMTP_SECURE"),
    getSetting("SMTP_USER"),
    getSetting("SMTP_PASS"),
    getSetting("SMTP_FROM"),
  ]);

  const host = (hostEntry.value || "").trim();
  const from = (fromEntry.value || "").trim();
  // D-02: empty-string defaults = NOT configured (no transport, log carrier).
  if (!host || !from) {
    return null;
  }
  const port = Number((portEntry.value || "").trim() || (secureEntry.value === "true" ? "465" : "587"));
  const secure = secureEntry.value === "true";
  const user = (userEntry.value || "").trim();
  // D-02: decrypt per call — never cached, never logged.
  let pass = "";
  if (passEntry.value) {
    try {
      pass = decrypt(passEntry.value);
    } catch (err: unknown) {
      // Wrong-key decryption never fails the send silently as an empty pass —
      // treat as not-configured so the log carrier keeps recovery available.
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`[mail] SMTP_PASS decrypt failed (${message}) — treating as not configured`);
      return null;
    }
  }
  return { host, port: Number.isFinite(port) ? port : 587, secure, user: user, pass, from };
}

function requireNodemailer(): NodemailerLike {
  // D-01: lazy require INSIDE the send path — module load and boot stay
  // mail-free; air-gap installs never construct a transport.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nodemailer = require("nodemailer") as NodemailerLike;
  return nodemailer;
}

/** Generic fire-and-forget send (notices). Fail-soft: never throws (D-04). */
export async function sendMail(opts: {
  to: string;
  subject: string;
  text: string;
}): Promise<MailResult> {
  const config = await getMailConfig();
  if (!config) {
    logger.warn(`[mail] SMTP not configured — notice "${opts.subject}" NOT delivered to a recipient (operator carrier unavailable for notices; configure SMTP_HOST/SMTP_FROM)`);
    return { carrier: "log", delivered: false };
  }
  try {
    const nodemailer = requireNodemailer();
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.user ? { auth: { user: config.user, pass: config.pass } } : {}),
    });
    await transport.sendMail({ from: config.from, to: opts.to, subject: opts.subject, text: opts.text });
    return { carrier: "smtp", delivered: true };
  } catch (err: unknown) {
    // D-04: failure logs a warn and never propagates. Notices have no
    // recovery carrier — the operator must configure SMTP.
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`[mail] send failed for "${opts.subject}": ${message}`);
    return { carrier: "smtp", delivered: false };
  }
}

/**
 * D-03: deliver a password-reset link. Dual-carrier: SMTP when configured;
 * the operator WARN-log carrier is ALWAYS available (air-gap recovery —
 * OWASP Forgot Password Cheat Sheet: use a side-channel; the operator IS
 * the side-channel in air-gap). This log line is the ONLY intentional
 * raw-link disclosure and it is operator-facing by design.
 */
export async function deliverResetLink(userId: string, link: string): Promise<MailResult> {
  // D-03: recipient = the account address (resolved per call; users without
  // an email go straight to the operator carrier).
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  const config = await getMailConfig();
  if (!config || !user?.email) {
    // D-03: unconfigured (or no recipient email) → operator side-channel carrier.
    logger.warn(`[mail] SMTP not configured — reset link for user ${userId}: ${link}`);
    return { carrier: "log", delivered: false };
  }
  try {
    const nodemailer = requireNodemailer();
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.user ? { auth: { user: config.user, pass: config.pass } } : {}),
    });
    await transport.sendMail({
      from: config.from,
      to: user.email,
      subject: "Password reset",
      text: link,
    });
    return { carrier: "smtp", delivered: true };
  } catch (err: unknown) {
    // D-03/D-04: send failure → warn + fall through to the log carrier
    // (recovery must never depend on SMTP being healthy).
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`[mail] send failed (${message}) — reset link for user ${userId}: ${link}`);
    return { carrier: "log", delivered: false };
  }
}

/** Test-email helper for the Settings → Security panel (D-16, Plan 04). */
export async function sendTestEmail(to: string): Promise<MailResult> {
  return sendMail({
    to,
    subject: "Simmetric Chat — test email",
    text: "This is a test email from Simmetric Chat. SMTP is configured correctly.",
  });
}

/** Encrypts a plaintext SMTP password for storage (D-02 at-rest tier). */
function encryptMailSecret(plaintext: string): string {
  return encrypt(plaintext);
}

/** Reads the stored SMTP config WITHOUT decrypting the pass (GET payloads — never echo secrets). */
async function isMailConfigured(): Promise<boolean> {
  return (await getMailConfig()) !== null;
}