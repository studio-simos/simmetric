// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 257 (PROV-02, D-01/D-02/T-257-10/T-257-11) — the provider preset seed.
 *
 * The runtime twin is the ONLY path by which corrected catalog values reach an
 * existing installation: `seedDatabase()` calls `seedProviderPresets()` on
 * every boot and the slug-keyed upsert rewrites the whole update arm. This
 * suite pins the RUNTIME behavior with an injected client (no Postgres):
 *
 *  - one upsert per constant entry, keyed by the preset `id` as `slug`
 *  - the complete update arm for `deepseek` and `opencode` (D-11/D-12/D-13)
 *  - `verification`/`supported` never reach the payload (D-01: not columns)
 *  - idempotency: a second run makes the same calls, no duplicates
 *  - the boot staleness warning names SLUGS ONLY, and only when expired
 *    (fake timers, T-257-11)
 *  - the CLI twin (`prisma/seed.ts`) produces byte-identical upsert args
 *
 * The `pg` factory is hoisted above the static imports because
 * `prisma/seed.ts` builds `new Pool(...)` at module scope. Mocking it means the
 * suite never owns a socket handle; every call goes through the injected
 * client, and the file never calls `$connect`/`query`.
 */
import "./helpers/setupEnv";

jest.mock("pg", () => ({
  Pool: jest.fn().mockImplementation(() => ({ end: jest.fn().mockResolvedValue(undefined) })),
  // `@prisma/adapter-pg` destructures `pg.types.builtins`/`getTypeParser` at
  // module scope; PrismaPg receives the fake pool above and never connects.
  types: { builtins: {}, getTypeParser: jest.fn() },
}));

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma, withSoftDelete: (w: unknown) => w };
});

jest.mock("../utils/logger", () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { PROVIDER_PRESETS } from "@simmetric-chat/shared";

import { seedProviderPresets as seedRuntime } from "../services/seedService";
import { seedProviderPresets as seedCli } from "../../prisma/seed";
import { logger } from "../utils/logger";

const mockLogger = logger as unknown as { info: jest.Mock; warn: jest.Mock };
const PRESET_IDS = PROVIDER_PRESETS.map((preset) => preset.id);

type UpsertArgs = {
  where: { slug: string };
  update: Record<string, unknown>;
  create: Record<string, unknown>;
};

function makeMockPrisma() {
  return {
    providerPreset: { upsert: jest.fn().mockResolvedValue({}) },
    $disconnect: jest.fn().mockResolvedValue(undefined),
  };
}

type MockPrisma = ReturnType<typeof makeMockPrisma>;

function upsertCalls(mock: MockPrisma): UpsertArgs[] {
  return (mock.providerPreset.upsert as jest.Mock).mock.calls.map(
    ([args]) => args as UpsertArgs,
  );
}

function callForSlug(mock: MockPrisma, slug: string): UpsertArgs {
  const call = upsertCalls(mock).find((args) => args.where.slug === slug);
  if (!call) throw new Error(`no upsert call for slug ${slug}`);
  return call;
}

describe("seedProviderPresets (runtime twin)", () => {
  let mockPrisma: MockPrisma;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma = makeMockPrisma();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("upserts once per constant entry, keyed by the preset id as slug", async () => {
    await seedRuntime(mockPrisma);

    const calls = upsertCalls(mockPrisma);
    expect(calls).toHaveLength(PROVIDER_PRESETS.length);
    expect(calls).toHaveLength(18);

    const slugs = calls.map((args) => args.where.slug);
    expect(new Set(slugs)).toEqual(new Set(PRESET_IDS));
    // No slug is upserted twice inside one run (the @unique slug key makes a
    // concurrent second boot land on the same row instead of duplicating).
    expect(new Set(slugs).size).toBe(slugs.length);

    for (const args of calls) {
      expect(args.create.slug).toBe(args.where.slug);
    }
  });

  it("writes the full update arm for deepseek (name, baseUrl, model, docs, auth)", async () => {
    await seedRuntime(mockPrisma);

    const deepseek = callForSlug(mockPrisma, "deepseek");
    expect(deepseek.update).toEqual(expect.objectContaining({
      name: "DeepSeek",
      type: "openai",
      baseUrl: "https://api.deepseek.com",
      defaultModel: "deepseek-v4-pro",
      authMethod: "bearer",
      docsUrl: "https://api-docs.deepseek.com/",
      requiresOAuth: false,
      category: "OpenAI-compatible",
    }));
    expect(typeof deepseek.update.description).toBe("string");
    expect((deepseek.update.description as string).length).toBeGreaterThan(0);
  });

  it("writes the corrected OpenCode baseUrl and paid default model (PROV-02)", async () => {
    await seedRuntime(mockPrisma);

    const opencode = callForSlug(mockPrisma, "opencode");
    expect(opencode.update).toEqual(expect.objectContaining({
      name: "OpenCode",
      baseUrl: "https://opencode.ai/inference/openai/v1",
      defaultModel: "deepseek-v4.1-flash",
      docsUrl: "https://opencode.ai/docs/console/api/inference/",
      requiresOAuth: false,
    }));
  });

  it("never sends verification or supported to the DB — they are not columns (D-01)", async () => {
    await seedRuntime(mockPrisma);

    for (const args of upsertCalls(mockPrisma)) {
      expect(args.create).not.toHaveProperty("verification");
      expect(args.create).not.toHaveProperty("supported");
      expect(args.update).not.toHaveProperty("verification");
      expect(args.update).not.toHaveProperty("supported");
    }
  });

  it("is idempotent: a second run makes the same calls and never duplicates a slug", async () => {
    await seedRuntime(mockPrisma);
    const firstRun = upsertCalls(mockPrisma).length;

    await seedRuntime(mockPrisma);
    const allCalls = upsertCalls(mockPrisma);
    expect(allCalls.length).toBe(firstRun * 2);
    expect(allCalls.length - firstRun).toBe(firstRun);

    const secondRun = allCalls.slice(firstRun);
    const secondSlugs = secondRun.map((args) => args.where.slug);
    expect(new Set(secondSlugs).size).toBe(secondSlugs.length);
    expect(secondSlugs).toEqual(upsertCalls(mockPrisma).slice(0, firstRun).map((a) => a.where.slug));
  });

  it("emits no staleness warning while every verification is fresh", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-11-27T12:00:00Z"));

    await seedRuntime(mockPrisma);

    // All `doc` dates are 2026-11-27 and the two `probe` dates are 2026-11-28
    // (257-PROBE-RESULTS.md), so nothing has aged out on this date.
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it("warns with slugs only once verifications age past 90 days (D-02/D-03)", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2027-03-15T12:00:00Z"));

    await seedRuntime(mockPrisma);

    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    const message = mockLogger.warn.mock.calls[0][0] as string;
    expect(message).toContain("need re-verification");

    const listed = message.split(": ").slice(1).join(": ").split(", ");
    expect(listed.length).toBeGreaterThan(0);
    for (const slug of listed) {
      expect(PRESET_IDS).toContain(slug);
    }
    // Slugs and nothing else: no credentials, headers, URLs or preset objects.
    expect(message).not.toMatch(/apiKey|Authorization|Bearer|https?:|source|\{/);
  });

  it("keeps the CLI twin on the same update arm and call count (no divergence)", async () => {
    const cliPrisma = makeMockPrisma();
    const consoleSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      await seedRuntime(mockPrisma);
      await seedCli(cliPrisma);
    } finally {
      consoleSpy.mockRestore();
    }

    expect(upsertCalls(cliPrisma)).toHaveLength(upsertCalls(mockPrisma).length);
    for (const slug of ["deepseek", "opencode", "lm-studio"]) {
      expect(callForSlug(cliPrisma, slug).update).toEqual(callForSlug(mockPrisma, slug).update);
      expect(callForSlug(cliPrisma, slug).create).toEqual(callForSlug(mockPrisma, slug).create);
    }
  });
});
