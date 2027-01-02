// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Static deployment assertions for the SearXNG posture (Phase 292, D-01..D-05,
 * D-15, D-17). No Docker engine and no YAML dependency: a line scanner mirrors
 * scripts/compose-url-check.cjs over the two compose files, the versioned
 * config files and the Coolify Service template.
 *
 * Nested under __tests__/deploy/ so the CI one-level test-count glob
 * (`packages/server/src/__tests__/*.test.ts`) does not count it.
 */

import * as fs from "fs";
import * as path from "path";

const REPO_ROOT = path.resolve(__dirname, "../../../../..");

const COMPOSE_FILES = [
  "docker/docker-compose.yml",
  "docker/docker-compose.coolify.yml",
] as const;

// Re-verified against Docker Hub when this plan was implemented (D-01). Keep
// this constant in lockstep with both composes and docs/DEPLOYMENT.md — never
// a moving tag.
const EXPECTED_SEARXNG_TAG = "searxng/searxng:2026.12.29-66aa12c6f";
const EXPECTED_SECRET_PLACEHOLDER = "simmetric-internal-searxng-placeholder-change-me";

// The volatile legacy bridge IP from D-10, assembled from its bytes so this
// test file never spells the literal out.
const VOLATILE_BRIDGE_IP = String.fromCharCode(49, 48, 46, 48, 46, 51, 46, 51);

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");
}

/** Drop full-line comments so assertions target active configuration only. */
function stripComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

/**
 * Extract a service block from a compose file without a YAML parser. Service
 * keys are the two-space-indented entries under the top-level `services:` map.
 * Returns the block body (lines after the service key) or null when absent.
 */
function extractServiceBlock(text: string, serviceName: string): string | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let inServices = false;
  let capturing = false;
  let found = false;
  const out: string[] = [];

  for (const line of lines) {
    if (!inServices) {
      if (/^services:\s*$/.test(line)) inServices = true;
      continue;
    }
    // A top-level key ends the services map.
    if (/^[A-Za-z0-9_.-]+:/.test(line)) break;
    const key = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (key) {
      if (capturing) break;
      if (key[1] === serviceName) {
        capturing = true;
        found = true;
      }
      continue;
    }
    if (capturing) out.push(line);
  }

  return found ? out.join("\n") : null;
}

interface EnvEntry {
  /** Trimmed entry text with the leading list dash and one quote pair removed. */
  raw: string;
  key: string;
  /** null for a bare list entry (no `=`), so compose renders it only when defined. */
  value: string | null;
}

/** Parse the `environment:` entries of a service block (list and map forms). */
function extractEnvironmentEntries(block: string): EnvEntry[] {
  const lines = block.replace(/\r\n/g, "\n").split("\n");
  const entries: EnvEntry[] = [];
  let envIndent = -1;

  for (const line of lines) {
    if (envIndent === -1) {
      const marker = line.match(/^(\s*)environment:\s*$/);
      if (marker) envIndent = (marker[1] ?? "").length;
      continue;
    }
    if (!line.trim()) continue;
    if (line.trim().startsWith("#")) continue;
    const indent = (line.match(/^(\s*)/)?.[1] ?? "").length;
    if (indent <= envIndent) break;

    let entry = line.trim();
    if (entry.startsWith("- ")) entry = entry.slice(2).trim();
    else if (entry.startsWith("-")) entry = entry.slice(1).trim();
    if (
      (entry.startsWith('"') && entry.endsWith('"')) ||
      (entry.startsWith("'") && entry.endsWith("'"))
    ) {
      entry = entry.slice(1, -1);
    }

    const eq = entry.indexOf("=");
    if (eq === -1) {
      entries.push({ raw: entry, key: entry, value: null });
    } else {
      entries.push({
        raw: entry,
        key: entry.slice(0, eq).trim(),
        value: entry.slice(eq + 1).trim(),
      });
    }
  }

  return entries;
}

describe.each(COMPOSE_FILES)("SearXNG posture — %s", (composeRel) => {
  const text = readRepoFile(composeRel);
  // Coolify builds a derived image (Dockerfile.searxng) instead of bind-mounting
  // the config files: its file-copy of bind-mount sources is unreliable and a
  // missing relative source is auto-created as a DIRECTORY, crash-looping
  // SearXNG with '"/etc/searxng/settings.yml" is a directory'.
  const isCoolifyCompose = composeRel === "docker/docker-compose.coolify.yml";
  const searxngBlock = extractServiceBlock(text, "searxng");
  const activeSearxng = stripComments(searxngBlock ?? "");
  const serverBlock = extractServiceBlock(text, "server");
  const activeServer = stripComments(serverBlock ?? "");

  it("pins the verified SearXNG image tag (no moving tag)", () => {
    expect(searxngBlock).not.toBeNull();
    if (isCoolifyCompose) {
      expect(activeSearxng).toMatch(/^\s+build:\s*$/m);
      expect(activeSearxng).toContain("dockerfile: docker/Dockerfile.searxng");
      expect(activeSearxng).toMatch(/^\s+context:\s+\.\.\s*$/m);
      expect(activeSearxng).not.toMatch(/^\s+image:\s*/m);
      const dockerfile = stripComments(readRepoFile("docker/Dockerfile.searxng"));
      const fromLines = dockerfile
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("FROM "));
      expect(fromLines).toEqual([`FROM ${EXPECTED_SEARXNG_TAG}`]);
    } else {
      const imageLines = activeSearxng
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("image:"));
      expect(imageLines).toHaveLength(1);
      expect(imageLines[0]).toBe(`image: ${EXPECTED_SEARXNG_TAG}`);
    }
  });

  it("keeps the service expose-only: no host-port publish, no public domain", () => {
    expect(activeSearxng).toMatch(/^\s+expose:\s*$/m);
    expect(activeSearxng).toMatch(/^\s+-\s+["']?8080["']?\s*$/m);
    expect(activeSearxng).not.toMatch(/^\s+ports:/m);
    expect(activeSearxng).not.toMatch(/^\s+-\s+["']?\d+:8080["']?\s*$/m);
    expect(activeSearxng).not.toMatch(/traefik\./i);
  });

  it("keeps the healthcheck and restart policy unchanged", () => {
    expect(activeSearxng).toContain("wget");
    expect(activeSearxng).toContain("http://localhost:8080/healthz");
    expect(activeSearxng).toMatch(/^\s+restart:\s+unless-stopped\s*$/m);
  });

  it("provides the repo-versioned config and keeps the cache volume", () => {
    if (isCoolifyCompose) {
      // Coolify: the config rides the derived image — never a relative bind.
      expect(activeSearxng).not.toContain("./searxng/settings.yml");
      expect(activeSearxng).not.toContain("./searxng/limiter.toml");
      expect(activeSearxng).not.toContain("/etc/searxng/settings.yml");
      expect(activeSearxng).not.toContain("/etc/searxng/limiter.toml");
    } else {
      expect(activeSearxng).toContain(
        "./searxng/settings.yml:/etc/searxng/settings.yml:ro",
      );
      expect(activeSearxng).toContain(
        "./searxng/limiter.toml:/etc/searxng/limiter.toml:ro",
      );
    }
    expect(activeSearxng).toContain("searxng-data:/var/cache/searxng");
    // The legacy config volume is no longer mounted for config.
    expect(activeSearxng).not.toContain("searxng-config:/etc/searxng");
  });

  it("declares the legacy searxng-config volume in the top-level volumes map", () => {
    const volumeLines = text
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .map((line) => line.trim());
    expect(volumeLines).toContain("searxng-config:");
    expect(volumeLines).toContain("searxng-data:");
  });

  it("passes SEARXNG_SECRET as a bare entry (no interpolated empty default)", () => {
    const entries = extractEnvironmentEntries(searxngBlock ?? "");
    const secretEntries = entries.filter((entry) => entry.key === "SEARXNG_SECRET");
    expect(secretEntries).toHaveLength(1);
    expect(secretEntries[0]?.value).toBeNull();
    expect(secretEntries[0]?.raw).toBe("SEARXNG_SECRET");

    // No `${SEARXNG_SECRET:-}` / `${SEARXNG_SECRET:?}` passthrough on active lines.
    expect(activeSearxng).not.toMatch(/SEARXNG_SECRET\s*[=:]\s*\$\{/);
    expect(activeSearxng).not.toMatch(/SEARXNG_SECRET:-/);
  });

  it("gives the server the literal internal SEARXNG_URL", () => {
    expect(serverBlock).not.toBeNull();
    const entries = extractEnvironmentEntries(serverBlock ?? "");
    const urlEntries = entries.filter((entry) => entry.key === "SEARXNG_URL");
    expect(urlEntries).toHaveLength(1);
    expect(urlEntries[0]?.raw).toBe("SEARXNG_URL=http://searxng:8080");
    expect(activeServer).not.toMatch(/SEARXNG_URL\s*=\s*\$\{/);
  });
});

describe("docker/Dockerfile.searxng (Coolify derived image)", () => {
  const dockerfile = readRepoFile("docker/Dockerfile.searxng");
  const active = stripComments(dockerfile);

  it("FROMs the pinned upstream SearXNG tag", () => {
    const fromLines = active
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("FROM "));
    expect(fromLines).toEqual([`FROM ${EXPECTED_SEARXNG_TAG}`]);
  });

  it("bakes both versioned config files under /etc/searxng", () => {
    expect(active).toMatch(/^COPY docker\/searxng\/settings\.yml \/etc\/searxng\/settings\.yml$/m);
    expect(active).toMatch(/^COPY docker\/searxng\/limiter\.toml \/etc\/searxng\/limiter\.toml$/m);
  });
});

describe("docker/searxng/settings.yml", () => {
  const settings = readRepoFile("docker/searxng/settings.yml");
  const active = stripComments(settings);

  it("keeps use_default_settings true", () => {
    expect(active).toMatch(/^use_default_settings:\s*true\s*$/m);
  });

  it("sets general.contact_url", () => {
    expect(active).toMatch(
      /^\s+contact_url:\s*["']?https:\/\/github\.com\/studio-simos\/simmetric\/issues["']?\s*$/m,
    );
  });

  it("uses the non-secret placeholder for server.secret_key", () => {
    const keyLines = active
      .split("\n")
      .filter((line) => /^\s*secret_key\s*:/.test(line));
    expect(keyLines).toHaveLength(1);
    expect(keyLines[0]).toMatch(
      new RegExp(
        `secret_key:\\s*["']?${EXPECTED_SECRET_PLACEHOLDER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*$`,
      ),
    );
    // The upstream shipped placeholder is refused at production boot.
    expect(active).not.toMatch(/secret_key\s*:\s*["']?ultrasecretkey["']?/i);
  });

  it("disables the limiter for the internal-only instance", () => {
    expect(active).toMatch(/^\s+limiter:\s*false\s*$/m);
  });

  it("enables both html and json search formats", () => {
    expect(active).toMatch(/^\s+formats:\s*$/m);
    expect(active).toMatch(/^\s+-\s+html\s*$/m);
    expect(active).toMatch(/^\s+-\s+json\s*$/m);
  });

  it("marks the ahmia and torch engines inactive", () => {
    expect(active).toMatch(
      /-\s+name:\s*["']?ahmia["']?\s*\n\s+inactive:\s*true\s*$/m,
    );
    expect(active).toMatch(
      /-\s+name:\s*["']?torch["']?\s*\n\s+inactive:\s*true\s*$/m,
    );
  });

  it("contains no secret-looking value beyond the placeholder", () => {
    const secretish = active
      .split("\n")
      .filter((line) =>
        /\b(api[_-]?key|password|passwd|token|access[_-]?key|private[_-]?key)\s*:/i.test(
          line,
        ),
      );
    expect(secretish).toEqual([]);
  });
});

describe("docker/searxng/limiter.toml", () => {
  const limiter = readRepoFile("docker/searxng/limiter.toml");

  it("carries the documented default limiter sections", () => {
    expect(limiter).toMatch(/^\[botdetection\]\s*$/m);
    expect(limiter).toMatch(/^\[botdetection\.ip_limit\]\s*$/m);
    expect(limiter).toMatch(/^\[botdetection\.ip_lists\]\s*$/m);
  });
});

describe("templates/compose/simmetric-chat.yaml", () => {
  const template = readRepoFile("templates/compose/simmetric-chat.yaml");

  it("declares no searxng service (the six-service template contract)", () => {
    expect(extractServiceBlock(template, "searxng")).toBeNull();
    expect(template).not.toMatch(/^ {2}searxng:\s*$/im);
  });
});

describe("docker config files — volatile legacy bridge IP (D-10)", () => {
  const files = [
    "docker/docker-compose.yml",
    "docker/docker-compose.coolify.yml",
    "docker/searxng/settings.yml",
    "docker/searxng/limiter.toml",
  ];

  it("never references the volatile legacy bridge IP", () => {
    for (const rel of files) {
      expect(readRepoFile(rel)).not.toContain(VOLATILE_BRIDGE_IP);
    }
  });
});
