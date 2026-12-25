// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-02/D-05/D-06/D-10) — root `.env` masked reader and
 * line-preserving atomic writer.
 *
 * Security invariants (pinned by envEditorService.test.ts):
 * - No env value, length, prefix or suffix ever leaves this module: masked
 *   reads expose only `configured` and the fixed `ENV_MASK`, error messages
 *   and logs carry key names and status codes only.
 * - The root is resolved ONLY through the shared marker walk (`findRepoRoot`);
 *   the cwd-adjacent fallback is never used and a missing `.env` is never
 *   created.
 * - Writes are line-preserving (comments, blank lines, order, `export `
 *   prefix, CRLF/LF and trailing-newline state), serialized through an
 *   in-process mutex, backed by a 0600 `.env.bak.*` copy pruned to the newest
 *   `BACKUP_RETENTION`, and committed atomically through a 0600 temp file
 *   (`O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW`), fsync, and rename. Any pre-rename
 *   failure leaves the original `.env` untouched and removes the temp file.
 */

import { randomBytes } from "node:crypto";
import { constants as fsConstants, promises as fsp, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import {
  ENV_EDITOR_CLASSIFICATION,
  ENV_EDITOR_KEYS,
  ENV_MASK,
  EnvValueSerializationError,
  findRepoRoot,
  formatEnvAssignment,
  parseEnvContent,
  parseEnvLine,
  validateEnvUpdateMap,
  type SystemEnvEntry,
} from "@simmetric-chat/shared";

import { logger } from "../utils/logger";

export type EnvEditorErrorCode =
  | "env_key_not_editable"
  | "env_value_invalid"
  | "env_duplicate_key"
  | "env_editor_unavailable"
  | "env_write_failed";

const DEFAULT_ERROR_MESSAGES: Record<EnvEditorErrorCode, string> = {
  env_key_not_editable: "Only editable environment keys may be updated",
  env_value_invalid: "One or more environment values are invalid",
  env_duplicate_key: "Duplicate active environment keys cannot be updated",
  env_editor_unavailable: "The environment editor is unavailable in this deployment",
  env_write_failed: "Root .env could not be written",
};

/** Typed service error carrying key NAMES only — never an env value. */
export class EnvEditorError extends Error {
  readonly code: EnvEditorErrorCode;
  readonly keys: string[];

  constructor(code: EnvEditorErrorCode, keys: string[] = [], message?: string) {
    super(message ?? DEFAULT_ERROR_MESSAGES[code]);
    this.name = "EnvEditorError";
    this.code = code;
    this.keys = [...keys].sort();
  }
}

export interface EnvEditorRootFile {
  rootDir: string;
  envPath: string;
}

export const BACKUP_RETENTION = 5;

const ENV_FILE_NAME = ".env";
const BACKUP_PREFIX = ".env.bak.";
const BACKUP_MAX_COLLISION_ATTEMPTS = 1000;
const TEMP_PREFIX = ".env.tmp.";

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  // Duck-type instead of `instanceof Error`: Jest runs tests in a separate vm
  // realm, so node:fs errors are not instances of the test realm's Error.
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  );
}

function isNotFound(err: unknown): boolean {
  return isErrnoException(err) && err.code === "ENOENT";
}

function isAlreadyExists(err: unknown): boolean {
  return isErrnoException(err) && err.code === "EEXIST";
}

function noFollowFlag(): number {
  return typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
}

function utcBackupStamp(date: Date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/**
 * Resolve the root `.env` through the shared marker walk only. Returns null
 * when no `pnpm-workspace.yaml` marker exists up-chain (never falls back to a
 * computed path).
 */
export function resolveRootEnvFile(fromDir: string): EnvEditorRootFile | null {
  const rootDir = findRepoRoot(fromDir);
  if (rootDir === null) return null;
  return { rootDir, envPath: path.join(rootDir, ENV_FILE_NAME) };
}

/**
 * Read the root `.env` and return the masked classification table. Missing
 * file → []; symlink, non-regular file or unreadable file → typed
 * `env_editor_unavailable`. Values never enter the returned object.
 */
export async function readMaskedEnvForRoot(
  rootDir: string,
): Promise<SystemEnvEntry[]> {
  const envPath = path.join(rootDir, ENV_FILE_NAME);

  let stat: Stats;
  try {
    stat = await fsp.lstat(envPath);
  } catch (err: unknown) {
    if (isNotFound(err)) return [];
    throw new EnvEditorError("env_editor_unavailable", []);
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new EnvEditorError("env_editor_unavailable", []);
  }

  let raw: string;
  try {
    raw = await fsp.readFile(envPath, "utf-8");
  } catch {
    throw new EnvEditorError("env_editor_unavailable", []);
  }

  const values = parseEnvContent(raw);
  return ENV_EDITOR_KEYS.map((key) => {
    const value = values[key];
    const configured = value !== undefined && value !== "";
    return {
      key,
      class: ENV_EDITOR_CLASSIFICATION[key],
      configured,
      ...(configured ? { masked: ENV_MASK } : {}),
    };
  });
}

const writeQueues = new Map<string, Promise<void>>();

/** In-process promise-chain mutex keyed by env path; cleans up when idle. */
async function withEnvWriteLock<T>(
  envPath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = writeQueues.get(envPath) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  writeQueues.set(envPath, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (writeQueues.get(envPath) === queued) {
      writeQueues.delete(envPath);
    }
  }
}

async function createBackup(
  rootDir: string,
  raw: string,
  keys: string[],
): Promise<void> {
  const stamp = utcBackupStamp();
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    noFollowFlag();

  for (let attempt = 0; attempt < BACKUP_MAX_COLLISION_ATTEMPTS; attempt += 1) {
    const suffix = attempt === 0 ? "" : `-${attempt}`;
    const backupPath = path.join(rootDir, `${BACKUP_PREFIX}${stamp}${suffix}`);
    let handle: FileHandle | undefined;
    try {
      handle = await fsp.open(backupPath, flags, 0o600);
    } catch (err: unknown) {
      if (isAlreadyExists(err)) continue;
      throw new EnvEditorError("env_write_failed", keys);
    }

    try {
      await handle.writeFile(raw, "utf-8");
      await handle.sync();
      await handle.close();
      return;
    } catch {
      await handle.close().catch(() => undefined);
      await fsp.unlink(backupPath).catch(() => undefined);
      throw new EnvEditorError("env_write_failed", keys);
    }
  }

  throw new EnvEditorError("env_write_failed", keys);
}

async function pruneBackups(rootDir: string): Promise<void> {
  let names: string[];
  try {
    names = await fsp.readdir(rootDir);
  } catch {
    return;
  }

  const backups = names
    .filter((name) => name.startsWith(BACKUP_PREFIX))
    .sort()
    .reverse();

  for (const name of backups.slice(BACKUP_RETENTION)) {
    await fsp.unlink(path.join(rootDir, name)).catch(() => undefined);
  }
}

async function writeAtomicFile(
  rootDir: string,
  envPath: string,
  content: string,
  keys: string[],
): Promise<void> {
  const tempPath = path.join(
    rootDir,
    `${TEMP_PREFIX}${randomBytes(8).toString("hex")}`,
  );
  const tempFlags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    noFollowFlag();

  let tempHandle: FileHandle | undefined;
  try {
    tempHandle = await fsp.open(tempPath, tempFlags, 0o600);
    await tempHandle.writeFile(content, "utf-8");
    await tempHandle.sync();
    await tempHandle.close();
    tempHandle = undefined;
    await fsp.rename(tempPath, envPath);
  } catch (err: unknown) {
    if (tempHandle !== undefined) {
      await tempHandle.close().catch(() => undefined);
    }
    await fsp.unlink(tempPath).catch(() => undefined);
    if (err instanceof EnvEditorError) throw err;
    throw new EnvEditorError("env_write_failed", keys);
  }

  try {
    const dirHandle = await fsp.open(rootDir, "r");
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close().catch(() => undefined);
    }
  } catch {
    // Directory fsync is unsupported on some platforms; the rename has
    // already replaced the file. Log without path or value.
    logger.warn("[envEditor] root directory fsync unavailable after rename");
  }
}

/**
 * Apply a partial update map to the root `.env`.
 *
 * Validates through the shared allowlist/validators first, then re-reads and
 * rewrites the file line by line inside the per-envPath mutex. The backup is
 * created before replacement; the original stays untouched on any error.
 */
export async function writeEnvUpdatesForRoot(
  rootDir: string,
  updates: Record<string, string>,
): Promise<{ updated: string[]; backupCreated: boolean }> {
  const envPath = path.join(rootDir, ENV_FILE_NAME);
  const sortedUpdatedKeys = Object.keys(updates).sort();

  return withEnvWriteLock(envPath, async () => {
    // (a) validate allowlist + per-key values (key names only in errors).
    const { nonEditableKeys, invalidValueKeys } = validateEnvUpdateMap(updates);
    if (nonEditableKeys.length > 0) {
      throw new EnvEditorError("env_key_not_editable", nonEditableKeys);
    }
    if (invalidValueKeys.length > 0) {
      throw new EnvEditorError("env_value_invalid", invalidValueKeys);
    }
    if (sortedUpdatedKeys.length === 0) {
      throw new EnvEditorError("env_value_invalid", []);
    }

    // (b) regular non-symlink readable/writable `.env` only — never create.
    let stat: Stats;
    try {
      stat = await fsp.lstat(envPath);
    } catch {
      throw new EnvEditorError("env_editor_unavailable", []);
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new EnvEditorError("env_editor_unavailable", []);
    }
    try {
      await fsp.access(envPath, fsConstants.R_OK | fsConstants.W_OK);
    } catch {
      throw new EnvEditorError("env_editor_unavailable", []);
    }

    // (c) read raw, detect EOL and trailing-newline state, split lines.
    let raw: string;
    try {
      raw = await fsp.readFile(envPath, "utf-8");
    } catch {
      throw new EnvEditorError("env_editor_unavailable", []);
    }
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const normalized = raw.replace(/\r\n/g, "\n");
    const hadTrailingNewline = normalized.endsWith("\n");
    let lines: string[];
    if (normalized === "") {
      lines = [];
    } else {
      lines = normalized.split("\n");
      if (hadTrailingNewline) lines.pop();
    }

    // (d) reject duplicate ACTIVE lines for any updated key.
    const updateKeySet = new Set(sortedUpdatedKeys);
    const activeIndicesByKey = new Map<string, number[]>();
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line === undefined) continue;
      const parsed = parseEnvLine(line);
      if (parsed === null) continue;
      if (!updateKeySet.has(parsed.key)) continue;
      const indices = activeIndicesByKey.get(parsed.key) ?? [];
      indices.push(index);
      activeIndicesByKey.set(parsed.key, indices);
    }
    const duplicateKeys = [...activeIndicesByKey.entries()]
      .filter(([, indices]) => indices.length > 1)
      .map(([key]) => key)
      .sort();
    if (duplicateKeys.length > 0) {
      throw new EnvEditorError("env_duplicate_key", duplicateKeys);
    }

    // (e) update in place; append missing keys in sorted order.
    const nextLines = [...lines];
    const missingKeys: string[] = [];
    for (const key of sortedUpdatedKeys) {
      const value = updates[key] ?? "";
      const indices = activeIndicesByKey.get(key);
      const index = indices?.[0];
      if (indices === undefined || index === undefined) {
        missingKeys.push(key);
        continue;
      }
      const currentLine = nextLines[index] ?? "";
      const parsed = parseEnvLine(currentLine);
      const exportPrefix = parsed?.exportPrefix ?? false;
      try {
        nextLines[index] = formatEnvAssignment(key, value, exportPrefix);
      } catch (err: unknown) {
        if (err instanceof EnvValueSerializationError) {
          throw new EnvEditorError("env_value_invalid", [key]);
        }
        throw err;
      }
    }

    for (const key of missingKeys) {
      const value = updates[key] ?? "";
      try {
        nextLines.push(formatEnvAssignment(key, value, false));
      } catch (err: unknown) {
        if (err instanceof EnvValueSerializationError) {
          throw new EnvEditorError("env_value_invalid", [key]);
        }
        throw err;
      }
    }

    const appended = missingKeys.length > 0;
    let nextText = nextLines.join("\n");
    if (appended || hadTrailingNewline) {
      nextText += "\n";
    }
    if (eol === "\r\n") {
      nextText = nextText.replace(/\n/g, "\r\n");
    }

    // (f) backup of the current bytes BEFORE any replacement.
    await createBackup(rootDir, raw, sortedUpdatedKeys);

    // (g) atomic temp write + fsync + rename (temp removed on pre-rename failure).
    await writeAtomicFile(rootDir, envPath, nextText, sortedUpdatedKeys);

    // (h) prune old backups non-fatally.
    await pruneBackups(rootDir);

    return { updated: sortedUpdatedKeys, backupCreated: true };
  });
}
