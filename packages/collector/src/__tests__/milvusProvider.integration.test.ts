// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MilvusProvider integration tests — require a running Milvus standalone
 * (compose profile: `docker compose --profile milvus -f docker/docker-compose.yml up -d`).
 *
 * Usage:
 *   MILVUS_AVAILABLE=true MILVUS_TEST_URL=http://localhost:19530 \
 *     pnpm --filter collector test -- --config jest.config.integration.cjs --testPathPattern="milvusProvider"
 *
 * Gated behind MILVUS_AVAILABLE (the chroma/pgVector integration idiom): without
 * it the suite SKIPS (describe.skip — never fails CI, NETWORK_EGRESS_BLOCKED=
 * 1 stays green). This is the contract-TWIN battery: every case mirrors the
 * Qdrant/Chroma integration semantics (upsert → search read-after-write with
 * Strong consistency → delete-by-document → metadata retrieval → filter
 * narrowing parity).
 */

const MILVUS_AVAILABLE = process.env.MILVUS_AVAILABLE === "true";
const MILVUS_URL = process.env.MILVUS_TEST_URL ?? "http://localhost:19530";

(MILVUS_AVAILABLE ? describe : describe.skip)(
  "MilvusProvider integration (real Milvus container)",
  () => {
    let MilvusProvider: typeof import("../services/milvusProvider").MilvusProvider;
    let provider: InstanceType<typeof import("../services/milvusProvider").MilvusProvider>;
    const uniqueSuffix = Date.now().toString(36);
    const testCollection = `test_col_${uniqueSuffix}`;
    const testWorkspace = `test_ws_${uniqueSuffix}`;
    const otherWorkspace = `other_ws_${uniqueSuffix}`;
    const docA = `test-doc-a-${uniqueSuffix}`;
    const docB = `test-doc-b-${uniqueSuffix}`;

    const vectorSize = 4;
    const vec = (seed: number): number[] => [seed, seed * 0.5, 0.25, 0.125].map((x) => x || 0.25);

    const chunk = (
      id: string,
      documentId: string,
      workspaceId: string,
      seed: number,
      stampMs?: number,
    ) => ({
      id, // PK = logical chunk id `${documentId}-${chunkIndex}`
      values: vec(seed),
      metadata: {
        documentId,
        workspaceId,
        documentName: `${documentId}.md`,
        chunkIndex: 0,
        chunkText: `chunk ${seed}`,
        documentType: seed > 1 ? "wiki" : "policy",
        documentCreatedAtMs: stampMs ?? 1756800000000,
      },
    });

    beforeAll(async () => {
      const mod = await import("../services/milvusProvider");
      MilvusProvider = mod.MilvusProvider;
      provider = new MilvusProvider(MILVUS_URL);
      await provider.initialize();
    });

    afterAll(async () => {
      for (const table of [testCollection]) {
        try {
          await (provider as any).dropCollection(table);
        } catch {
          // cleanup is best-effort
        }
      }
    });

    it("SC-1 upsert + search with read-after-write (Strong consistency)", async () => {
      await provider.addDocuments(testCollection, [
        chunk(`${docA}-0`, docA, testWorkspace, 0),
        // docB carries a LATER stamp — the date-range test arm needs the two
        // documents temporally separable (same-stamp fixture made the range
        // arm non-decidable; caught against live Milvus, 2026-10-07 UAT).
        chunk(`${docB}-0`, docB, testWorkspace, 2, 1756800005000),
      ]);
      // NO flush — Strong consistency guarantees the rows are visible NOW.
      const results = await provider.search(testCollection, vec(0), 5, {
        workspaceId: testWorkspace,
      });
      expect(results.length).toBeGreaterThan(0);
      // COSINE higher=better polarity: the identical vector outranks the other
      const self = results.find((r) => r.id === `${docA}-0`);
      const other = results.find((r) => r.id === `${docB}-0`);
      expect(self).toBeDefined();
      if (self && other) expect(self.score).toBeGreaterThan(other.score);
      // metadata round-trip
      expect(self?.metadata).toMatchObject({ documentId: docA, chunkId: `${docA}-0` });
    });

    it("SC-1 upsert idempotency: re-ingesting the same chunk id does not duplicate", async () => {
      await provider.addDocuments(testCollection, [chunk(`${docA}-0`, docA, testWorkspace, 0)]);
      const after = await provider.getByDocumentId(testCollection, docA, testWorkspace);
      const ids = after.map((r) => r.id);
      expect(ids.filter((x) => x === `${docA}-0`)).toHaveLength(1); // adjacency: upsert
    });

    it("SC-2 filters narrow: foreign workspace → []; documentTypes IN arm; date-range arm", async () => {
      const foreign = await provider.search(testCollection, vec(0), 5, {
        workspaceId: otherWorkspace,
      });
      expect(foreign).toEqual([]);

      const typed = await provider.search(testCollection, vec(0), 10, {
        workspaceId: testWorkspace,
        documentTypes: ["wiki"],
      });
      expect(typed.map((r) => r.metadata?.documentType)).toEqual(["wiki"]);

      const ranged = await provider.search(testCollection, vec(0), 10, {
        workspaceId: testWorkspace,
        dateFromMs: 1756800000001,
      });
      expect(ranged.map((r) => r.metadata?.documentId)).toEqual([docB]); // docA stamp excluded

      const wrongTypes = await provider.search(testCollection, vec(0), 10, {
        workspaceId: testWorkspace,
        documentTypes: ["nonexistent-type"],
      });
      expect(wrongTypes).toEqual([]);
    });

    it("SC-2 deleteByDocumentId → getByDocumentId [] → re-delete idempotent", async () => {
      await provider.deleteByDocumentId(testCollection, docA);
      const after = await provider.getByDocumentId(testCollection, docA, testWorkspace);
      expect(after).toEqual([]);
      // second delete — the rows are already gone: idempotent success, no throw
      await expect(provider.deleteByDocumentId(testCollection, docA)).resolves.toBeUndefined();
      // rows for docB untouched
      const others = await provider.getByDocumentId(testCollection, docB, testWorkspace);
      expect(others.length).toBe(1);
    });

    it("SC-1 getByDocumentId respects the workspace narrowing (foreign ws → [])", async () => {
      const foreign = await provider.getByDocumentId(testCollection, docB, otherWorkspace);
      expect(foreign).toEqual([]);
    });

    it("missing collection arms: search and delete are safe no-ops on a ghost collection", async () => {
      const ghost = `ghost_${uniqueSuffix}`;
      await expect(
        provider.search(ghost, vec(0), 5, { workspaceId: testWorkspace }),
      ).resolves.toEqual([]);
      await expect(provider.deleteByDocumentId(ghost, docA)).resolves.toBeUndefined();
    });
  },
);