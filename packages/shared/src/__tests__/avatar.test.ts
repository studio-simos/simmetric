// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 259 (PROF-01) — shared profile-image cap resolver battery. Imports the
 * source modules directly (not the barrel): the boundary/precision contract of
 * the single parse/clamp/resolve vocabulary is the one thing every later plan
 * (upload wall, admin write route, settings panel) reads.
 */

import {
  DEFAULT_AVATAR_MAX_SIZE_KB,
  AVATAR_MAX_SIZE_CEILING_KB,
  AVATAR_MAX_SIZE_FLOOR_KB,
  avatarMaxBytesFromKb,
  clampAvatarMaxSizeKb,
  parseAvatarMaxSizeKb,
  resolveAvatarMaxSizeKb,
} from "../constants/avatar";
import { CONFIG_DEFAULTS } from "../constants/permissions";
import { configKeySchema } from "../schemas/config.schema";

describe("Phase 259 profile-image cap resolver (PROF-01)", () => {
  describe("config key + CONFIG_DEFAULTS sentinel", () => {
    it("AVATAR_MAX_SIZE_KB is a valid ConfigKey", () => {
      expect(configKeySchema.safeParse("AVATAR_MAX_SIZE_KB").success).toBe(true);
    });

    it("CONFIG_DEFAULTS.AVATAR_MAX_SIZE_KB is exactly the empty sentinel (the ENV tier stays live)", () => {
      expect(CONFIG_DEFAULTS.AVATAR_MAX_SIZE_KB).toBe("");
    });
  });

  describe("resolveAvatarMaxSizeKb arms", () => {
    it("resolves the canonical empty value to the 512 KB default", () => {
      expect(DEFAULT_AVATAR_MAX_SIZE_KB).toBe(512);
      expect(resolveAvatarMaxSizeKb("")).toBe(512);
    });

    it("keeps an in-range value unchanged", () => {
      expect(resolveAvatarMaxSizeKb("512")).toBe(512);
    });

    it("keeps the floor inclusive: 64 stays 64, and clamps below-floor values up", () => {
      expect(resolveAvatarMaxSizeKb("64")).toBe(64);
      expect(resolveAvatarMaxSizeKb("63")).toBe(64);
    });

    it("keeps the ceiling inclusive: 5120 stays 5120, and clamps above-ceiling values down", () => {
      expect(AVATAR_MAX_SIZE_CEILING_KB).toBe(5120);
      expect(resolveAvatarMaxSizeKb("5120")).toBe(5120);
      expect(resolveAvatarMaxSizeKb("5121")).toBe(5120);
    });

    it("clamps zero up to the floor (no silent off-switch)", () => {
      expect(resolveAvatarMaxSizeKb("0")).toBe(64);
    });

    it("resolves non-canonical and non-numeric raw values to the 512 KB default", () => {
      expect(resolveAvatarMaxSizeKb("abc")).toBe(512);
      expect(resolveAvatarMaxSizeKb("1.5")).toBe(512);
    });

    it("clamps a signed negative value to the 64 KB floor, never the default", () => {
      expect(AVATAR_MAX_SIZE_FLOOR_KB).toBe(64);
      expect(resolveAvatarMaxSizeKb("-5")).toBe(64);
    });

    it("drops an unsafe integer to the 512 KB default", () => {
      expect(resolveAvatarMaxSizeKb("999999999999999999999")).toBe(512);
    });
  });

  describe("parse / clamp / bytes helpers", () => {
    it("parseAvatarMaxSizeKb returns null for empty and non-canonical input", () => {
      expect(parseAvatarMaxSizeKb("")).toBeNull();
      expect(parseAvatarMaxSizeKb("abc")).toBeNull();
      expect(parseAvatarMaxSizeKb("1.5")).toBeNull();
    });

    it("parseAvatarMaxSizeKb trims surrounding whitespace", () => {
      expect(parseAvatarMaxSizeKb(" 512 ")).toBe(512);
    });

    it("clampAvatarMaxSizeKb is inclusive on both bounds", () => {
      expect(clampAvatarMaxSizeKb(64)).toBe(64);
      expect(clampAvatarMaxSizeKb(5120)).toBe(5120);
      expect(clampAvatarMaxSizeKb(1)).toBe(64);
      expect(clampAvatarMaxSizeKb(99999)).toBe(5120);
    });

    it("avatarMaxBytesFromKb multiplies by 1024 exactly", () => {
      expect(avatarMaxBytesFromKb(512)).toBe(524288);
      expect(avatarMaxBytesFromKb(5120)).toBe(5242880);
    });
  });
});
