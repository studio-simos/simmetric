// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * SSR-safe seam onto the Tauri shell's keyring-backed session commands
 * (G-265-1, D-13). The global Tauri façade is off (`withGlobalTauri: false`);
 * Tauri 2.13 still injects the internals object in the main document, this
 * first-party module is its only consumer in the bundle, and the capability
 * grants the main window only the session and OAuth commands.
 *
 * Every entry point is safe in the web build and during SSR: with no Tauri
 * internals the read resolves to `null` and the writers are no-ops. Transport
 * failures never throw — the session simply stays in the per-origin
 * `localStorage` copy, which is what the gate already trusts.
 */

type TauriInvoke = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

interface TauriCore {
  invoke: TauriInvoke;
}

/**
 * The Tauri internals object, re-read on every call: the shell injects it
 * before the page scripts run, and evaluating it per call keeps the seam
 * testable and honest about a missing shell. `null` outside the shell.
 */
function tauriCore(): TauriCore | null {
  if (typeof window === "undefined") return null;
  const internals = (
    window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } }
  ).__TAURI_INTERNALS__;
  const invoke = internals?.invoke;
  if (typeof invoke !== "function") return null;
  return { invoke: invoke as TauriInvoke };
}

/** True only when the page runs inside the desktop shell (Tauri internals present). */
export function isDesktopShell(): boolean {
  return tauriCore() !== null;
}

/**
 * Read the persisted session token from the OS keyring. A missing shell, a
 * rejected invoke and a non-string answer all resolve to `null`.
 */
export async function loadSessionToken(): Promise<string | null> {
  const core = tauriCore();
  if (!core) return null;
  try {
    const value = await core.invoke("load_session_token");
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** Persist the session token. Best effort: a failure leaves localStorage authoritative. */
export async function saveSessionToken(token: string): Promise<void> {
  const core = tauriCore();
  if (!core) return;
  try {
    await core.invoke("save_session_token", { token });
  } catch {
    // Swallow: the per-origin localStorage copy remains the session of record.
  }
}

/** Clear the persisted session token. Best effort, for the same reason as save. */
export async function clearSessionToken(): Promise<void> {
  const core = tauriCore();
  if (!core) return;
  try {
    await core.invoke("clear_session_token");
  } catch {
    // Swallow: the localStorage copy is already gone at this point.
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Phase 270 (D-14): true only when the desktop shell's fixed loopback listener
 * is bound for this launch. A missing shell, a rejected invoke and any answer
 * other than a boolean `true` all resolve to `false`, so the page never offers
 * a Connect that cannot return.
 */
export async function isOauthLoopbackReady(): Promise<boolean> {
  const core = tauriCore();
  if (!core) return false;
  try {
    const value = await core.invoke("oauth_loopback_ready");
    return value === true;
  } catch {
    return false;
  }
}

/**
 * Phase 270 (D-14): open a provider consent URL in the OS default browser,
 * never in the Tauri webview. Non-http(s) URLs are refused before reaching the
 * command; a missing shell, a rejected invoke or a refused command all resolve
 * to `false` so the caller can explain the failure instead of no-op silently.
 */
export async function openSystemBrowser(url: string): Promise<boolean> {
  const core = tauriCore();
  if (!core) return false;
  if (!isHttpUrl(url)) return false;
  try {
    await core.invoke("open_system_browser", { url });
    return true;
  } catch {
    return false;
  }
}
