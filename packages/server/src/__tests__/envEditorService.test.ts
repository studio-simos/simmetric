// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-02/D-05/D-06/D-10) — env editor service battery.
 *
 * Real temporary directories with a `pnpm-workspace.yaml` marker pin:
 * marker-only root resolution, masked reads with zero value disclosure,
 * line-preserving round-trip (comments/blank lines/order/export prefix/
 * CRLF/trailing newline), sorted appends, 0600 backup/temp modes, backup
 * retention, duplicate-key rejection, symlink refusal, mutex serialization,
 * original-file invariance on error, temp cleanup, and value-free logging.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ENV_EDITOR_KEYS, ENV_MASK } from "@simmetric-chat/shared";

import {
  BACKUP_RETENTION,
  EnvEditorError,
  readMaskedEnvForRoot,
  resolveRootEnvFile,
  writeEnvUpdatesForRoot,
} from "../services/envEditorService";
import { logger } from "../utils/logger";

const tmpRoots: string[] = [];

function makeRoot(withMarker = true): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "env-editor-"));
  tmpRoots.push(root);
  if (withMarker) {
    fs.writeFileSync(
      path.join(root, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
  }
  return root;
}

function writeEnv(root: string, content: string, mode = 0o600): string {
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, content, "utf-8");
  fs.chmodSync(envPath, mode);
  return envPath;
}

function backupFiles(root: string): string[] {
  return fs
    .readdirSync(root)
    .filter((name) => name.startsWith(".env.bak."))
    .sort();
}

function tempFiles(root: string): string[] {
  return fs.readdirSync(root).filter((name) => name.startsWith(".env.tmp."));
}

function modeOf(filePath: string): number {
  return fs.statSync(filePath).mode & 0o777;
}

async function expectEnvError(
  promise: Promise<unknown>,
  code: string,
  keys?: string[],
): Promise<EnvEditorError> {
  let captured: unknown;
  try {
    await promise;
  } catch (err: unknown) {
    captured = err;
  }
  expect(captured).toBeInstanceOf(EnvEditorError);
  const error = captured as EnvEditorError;
  expect(error.code).toBe(code);
  if (keys !== undefined) expect(error.keys).toEqual(keys);
  return error;
}

beforeEach(() => {
  for (const mock of [logger.info, logger.warn, logger.error, logger.debug]) {
    (mock as jest.Mock).mockClear();
  }
});

afterEach(() => {
  for (const root of tmpRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("resolveRootEnvFile", () => {
  it("returns null when no pnpm-workspace.yaml marker exists up-chain", () => {
    const noMarker = makeRoot(false);
    expect(resolveRootEnvFile(noMarker)).toBeNull();
  });

  it("returns the marker root and its .env path from a nested directory", () => {
    const root = makeRoot(true);
    const nested = path.join(root, "packages", "server", "src");
    fs.mkdirSync(nested, { recursive: true });
    expect(resolveRootEnvFile(nested)).toEqual({
      rootDir: root,
      envPath: path.join(root, ".env"),
    });
  });
});

describe("readMaskedEnvForRoot", () => {
  it("returns every classified key sorted, masked only when configured, with no value", async () => {
    const root = makeRoot(true);
    const planted = "planted-secret-marker-9f8e7d";
    writeEnv(
      root,
      `# comment\nJWT_SECRET=${planted}\nLOG_LEVEL=info\nOLLAMA_KEEP_ALIVE=\n`,
    );

    const entries = await readMaskedEnvForRoot(root);

    expect(entries).toHaveLength(ENV_EDITOR_KEYS.length);
    expect(entries.map((entry) => entry.key)).toEqual([...ENV_EDITOR_KEYS]);
    const sorted = [...entries].sort((a, b) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
    );
    expect(entries.map((entry) => entry.key)).toEqual(
      sorted.map((entry) => entry.key),
    );

    const secretEntry = entries.find((entry) => entry.key === "JWT_SECRET");
    expect(secretEntry).toEqual({
      key: "JWT_SECRET",
      class: "readonly",
      configured: true,
      masked: ENV_MASK,
    });

    const logLevel = entries.find((entry) => entry.key === "LOG_LEVEL");
    expect(logLevel).toEqual({
      key: "LOG_LEVEL",
      class: "editable",
      configured: true,
      masked: ENV_MASK,
    });

    const emptyValue = entries.find(
      (entry) => entry.key === "OLLAMA_KEEP_ALIVE",
    );
    expect(emptyValue).toEqual({
      key: "OLLAMA_KEEP_ALIVE",
      class: "editable",
      configured: false,
    });
    expect(emptyValue).not.toHaveProperty("masked");

    expect(JSON.stringify(entries)).not.toContain(planted);
  });

  it("returns [] when the root .env is missing and never creates it", async () => {
    const root = makeRoot(true);
    await expect(readMaskedEnvForRoot(root)).resolves.toEqual([]);
    expect(fs.existsSync(path.join(root, ".env"))).toBe(false);
  });

  it("throws env_editor_unavailable for a symlinked .env", async () => {
    const root = makeRoot(true);
    const targetDir = makeRoot(false);
    const target = writeEnv(targetDir, "LOG_LEVEL=info\n");
    fs.symlinkSync(target, path.join(root, ".env"));

    await expectEnvError(
      readMaskedEnvForRoot(root),
      "env_editor_unavailable",
      [],
    );
  });
});

describe("writeEnvUpdatesForRoot — line preservation", () => {
  it("updates in place preserving comments, blank lines, order, export prefix and trailing newline", async () => {
    const root = makeRoot(true);
    const original = [
      "# header comment",
      "LOG_LEVEL=info",
      "",
      "# keep export",
      "export OCR_MODEL=llava",
      "RERANKER_MODEL=bge",
      "",
    ].join("\n");
    const envPath = writeEnv(root, original);

    const result = await writeEnvUpdatesForRoot(root, {
      LOG_LEVEL: "debug",
      OCR_MODEL: "llava-2",
    });

    expect(result).toEqual({
      updated: ["LOG_LEVEL", "OCR_MODEL"],
      backupCreated: true,
    });
    expect(fs.readFileSync(envPath, "utf-8")).toBe(
      [
        "# header comment",
        "LOG_LEVEL=debug",
        "",
        "# keep export",
        "export OCR_MODEL=llava-2",
        "RERANKER_MODEL=bge",
        "",
      ].join("\n"),
    );

    const backups = backupFiles(root);
    expect(backups).toHaveLength(1);
    const backupPath = path.join(root, backups[0]);
    expect(fs.readFileSync(backupPath, "utf-8")).toBe(original);
    expect(modeOf(envPath)).toBe(0o600);
    expect(modeOf(backupPath)).toBe(0o600);
  });

  it("preserves CRLF and the absence of a trailing newline", async () => {
    const root = makeRoot(true);
    const original = "# c\r\nLOG_LEVEL=info\r\nRERANKER_MODEL=bge";
    const envPath = writeEnv(root, original);

    await writeEnvUpdatesForRoot(root, { LOG_LEVEL: "warn" });

    expect(fs.readFileSync(envPath, "utf-8")).toBe(
      "# c\r\nLOG_LEVEL=warn\r\nRERANKER_MODEL=bge",
    );
    const backups = backupFiles(root);
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, backups[0]), "utf-8")).toBe(original);
  });

  it("appends missing keys in sorted order and ensures a trailing newline", async () => {
    const root = makeRoot(true);
    const envPath = writeEnv(root, "# only comment\n");

    await writeEnvUpdatesForRoot(root, {
      SLACK_API_URL: "https://slack.example.com",
      LOG_LEVEL: "info",
    });

    expect(fs.readFileSync(envPath, "utf-8")).toBe(
      [
        "# only comment",
        "LOG_LEVEL=info",
        "SLACK_API_URL=https://slack.example.com",
        "",
      ].join("\n"),
    );
  });

  it("writes sorted appends into an empty .env with a trailing newline", async () => {
    const root = makeRoot(true);
    const envPath = writeEnv(root, "");

    await writeEnvUpdatesForRoot(root, {
      OCR_MODEL: "vision-model",
      LOG_LEVEL: "info",
    });

    expect(fs.readFileSync(envPath, "utf-8")).toBe(
      "LOG_LEVEL=info\nOCR_MODEL=vision-model\n",
    );
  });

  it("forces mode 0600 on the rewritten .env and the backup", async () => {
    const root = makeRoot(true);
    const envPath = writeEnv(root, "LOG_LEVEL=info\n", 0o644);
    expect(modeOf(envPath)).toBe(0o644);

    await writeEnvUpdatesForRoot(root, { LOG_LEVEL: "error" });

    expect(modeOf(envPath)).toBe(0o600);
    const backups = backupFiles(root);
    expect(backups).toHaveLength(1);
    expect(modeOf(path.join(root, backups[0]))).toBe(0o600);
  });
});

describe("writeEnvUpdatesForRoot — backups and retention", () => {
  it("prunes .env.bak.* to the newest BACKUP_RETENTION (5) after 7 writes", async () => {
    const root = makeRoot(true);
    writeEnv(root, "OCR_MODEL=initial\n");

    for (let i = 1; i <= 7; i += 1) {
      await writeEnvUpdatesForRoot(root, { OCR_MODEL: `model-${i}` });
    }

    const backups = backupFiles(root);
    expect(backups).toHaveLength(BACKUP_RETENTION);
    for (const name of backups) {
      expect(modeOf(path.join(root, name))).toBe(0o600);
    }
  });
});

describe("writeEnvUpdatesForRoot — rejection paths leave the original untouched", () => {
  it("rejects duplicate active keys with env_duplicate_key and unchanged bytes", async () => {
    const root = makeRoot(true);
    const original = "OCR_MODEL=first\n# comment\nOCR_MODEL=second\n";
    const envPath = writeEnv(root, original);

    await expectEnvError(
      writeEnvUpdatesForRoot(root, { OCR_MODEL: "third" }),
      "env_duplicate_key",
      ["OCR_MODEL"],
    );

    expect(fs.readFileSync(envPath, "utf-8")).toBe(original);
    expect(backupFiles(root)).toHaveLength(0);
    expect(tempFiles(root)).toHaveLength(0);
  });

  it("rejects a non-editable key with env_key_not_editable", async () => {
    const root = makeRoot(true);
    const original = "JWT_SECRET=keep-me\n";
    const envPath = writeEnv(root, original);

    await expectEnvError(
      writeEnvUpdatesForRoot(root, { JWT_SECRET: "new-secret" }),
      "env_key_not_editable",
      ["JWT_SECRET"],
    );

    expect(fs.readFileSync(envPath, "utf-8")).toBe(original);
    expect(backupFiles(root)).toHaveLength(0);
  });

  it("rejects an invalid per-key value with env_value_invalid", async () => {
    const root = makeRoot(true);
    const original = "LOG_LEVEL=info\n";
    const envPath = writeEnv(root, original);

    const error = await expectEnvError(
      writeEnvUpdatesForRoot(root, { LOG_LEVEL: "verbose" }),
      "env_value_invalid",
      ["LOG_LEVEL"],
    );

    expect(error.message).not.toContain("verbose");
    expect(fs.readFileSync(envPath, "utf-8")).toBe(original);
  });

  it("rejects an empty update map with env_value_invalid", async () => {
    const root = makeRoot(true);
    const original = "LOG_LEVEL=info\n";
    const envPath = writeEnv(root, original);

    await expectEnvError(
      writeEnvUpdatesForRoot(root, {}),
      "env_value_invalid",
      [],
    );

    expect(fs.readFileSync(envPath, "utf-8")).toBe(original);
  });

  it("leaves original bytes unchanged and no temp file when the serializer rejects an unsafe value", async () => {
    const root = makeRoot(true);
    const original = "OLLAMA_KEEP_ALIVE=5m\n";
    const envPath = writeEnv(root, original);
    // Passes the per-key validator (non-empty string) but needs quoting and
    // contains both quote characters, so the serializer rejects it.
    const unsafe = " ' \" ";

    const error = await expectEnvError(
      writeEnvUpdatesForRoot(root, { OLLAMA_KEEP_ALIVE: unsafe }),
      "env_value_invalid",
      ["OLLAMA_KEEP_ALIVE"],
    );

    expect(error.message).not.toContain(unsafe);
    expect(fs.readFileSync(envPath, "utf-8")).toBe(original);
    expect(tempFiles(root)).toHaveLength(0);
    expect(backupFiles(root)).toHaveLength(0);
  });

  it("rejects a symlinked .env with env_editor_unavailable and never follows it", async () => {
    const root = makeRoot(true);
    const targetDir = makeRoot(false);
    const targetOriginal = "OCR_MODEL=target\n";
    const target = writeEnv(targetDir, targetOriginal);
    fs.symlinkSync(target, path.join(root, ".env"));

    await expectEnvError(
      writeEnvUpdatesForRoot(root, { OCR_MODEL: "replaced" }),
      "env_editor_unavailable",
      [],
    );

    expect(fs.readFileSync(target, "utf-8")).toBe(targetOriginal);
    expect(tempFiles(root)).toHaveLength(0);
  });

  it("refuses a missing .env without creating it", async () => {
    const root = makeRoot(true);

    await expectEnvError(
      writeEnvUpdatesForRoot(root, { LOG_LEVEL: "info" }),
      "env_editor_unavailable",
      [],
    );

    expect(fs.existsSync(path.join(root, ".env"))).toBe(false);
    expect(tempFiles(root)).toHaveLength(0);
    expect(backupFiles(root)).toHaveLength(0);
  });
});

describe("writeEnvUpdatesForRoot — mutex and logging", () => {
  it("serializes concurrent writes so both updates land", async () => {
    const root = makeRoot(true);
    const envPath = writeEnv(root, "LOG_LEVEL=info\n");

    await Promise.all([
      writeEnvUpdatesForRoot(root, { LOG_LEVEL: "debug" }),
      writeEnvUpdatesForRoot(root, { OCR_MODEL: "vision-model" }),
    ]);

    const finalContent = fs.readFileSync(envPath, "utf-8");
    expect(finalContent).toContain("LOG_LEVEL=debug\n");
    expect(finalContent).toContain("OCR_MODEL=vision-model\n");
    expect(backupFiles(root)).toHaveLength(2);
    expect(tempFiles(root)).toHaveLength(0);
  });

  it("never logs a planted env value (read, write, errors)", async () => {
    const root = makeRoot(true);
    const planted = "planted-secret-marker-7c6b5a";
    writeEnv(root, `JWT_SECRET=${planted}\nLOG_LEVEL=info\n`);

    await readMaskedEnvForRoot(root);
    await writeEnvUpdatesForRoot(root, { OCR_MODEL: planted });
    await expectEnvError(
      writeEnvUpdatesForRoot(root, { LOG_LEVEL: `invalid-${planted}` }),
      "env_value_invalid",
      ["LOG_LEVEL"],
    );

    const allLogCalls = [
      ...(logger.info as jest.Mock).mock.calls,
      ...(logger.warn as jest.Mock).mock.calls,
      ...(logger.error as jest.Mock).mock.calls,
      ...(logger.debug as jest.Mock).mock.calls,
    ];
    expect(JSON.stringify(allLogCalls)).not.toContain(planted);
  });
});
