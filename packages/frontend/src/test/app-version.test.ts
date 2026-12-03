// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { APP_VERSION, exposeAppVersion } from "@/lib/app-version";

const readManifest = (relativePath: string): { version: string } =>
  JSON.parse(readFileSync(new URL(relativePath, import.meta.url), "utf8")) as { version: string };

const frontendPkg = readManifest("../../package.json");
const rootPkg = readManifest("../../../../package.json");

describe("APP_VERSION", () => {
  it("equals the frontend package manifest version", () => {
    expect(APP_VERSION).toBe(frontendPkg.version);
  });

  it("keeps the frontend version aligned with the root version", () => {
    // version:check only compares the root manifest to the git tag, so this is
    // the assertion that stops the two from drifting apart.
    expect(frontendPkg.version).toBe(rootPkg.version);
  });
});

describe("exposeAppVersion", () => {
  afterEach(() => {
    delete window.__APP_VERSION__;
  });

  it("assigns the build-time constant to the window global", () => {
    exposeAppVersion();
    expect(window.__APP_VERSION__).toBe(APP_VERSION);
  });
});
