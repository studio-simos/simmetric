// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 10 (D-135.a) — the actor claim signer.
 *
 * Pins the wire contract the plugin verifies:
 *   <base64url(JSON.stringify(claim))>.<base64url(HMAC-SHA256(secret, "ws-actor:" + body))>
 * plus the domain prefix, a tamper-detecting signature, expiry and the
 * guarantee that the secret never appears in the returned value.
 */

import { createHmac } from "node:crypto";
import { buildActorClaim, type ActorClaim } from "../actorClaim";

const SECRET = "c".repeat(40);
const NOW = 1_800_000_000;

function decode(claim: string) {
  const [body = "", sig = ""] = claim.split(".");
  const parsed = JSON.parse(
    Buffer.from(body, "base64url").toString("utf8"),
  ) as ActorClaim;
  return { body, sig, parsed };
}

describe("buildActorClaim (D-135.a)", () => {
  it("emits <base64url(body)>.<base64url(hmac)> with the ws-actor: domain", () => {
    const value = buildActorClaim(
      SECRET,
      { userId: "u-1", workspaceId: "ws-1", chatId: "c-1", runId: "run-1" },
      NOW,
    );

    expect(value).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const { body, sig, parsed } = decode(value);
    expect(parsed).toEqual({
      v: 1,
      userId: "u-1",
      workspaceId: "ws-1",
      chatId: "c-1",
      runId: "run-1",
      iat: NOW,
      exp: NOW + 300,
    });

    // The signature MUST cover the domain prefix: signing the bare body would
    // let the same value verify in another HMAC context sharing the secret.
    const expected = createHmac("sha256", SECRET)
      .update("ws-actor:" + body)
      .digest("base64url");
    expect(sig).toBe(expected);
  });

  it("honours an explicit ttlSeconds", () => {
    const value = buildActorClaim(
      SECRET,
      {
        userId: "u-1",
        workspaceId: "ws-1",
        chatId: "",
        runId: "run-1",
        ttlSeconds: 30,
      },
      NOW,
    );
    const { parsed } = decode(value);
    expect(parsed.exp).toBe(NOW + 30);
    expect(parsed.chatId).toBe("");
  });

  it("changes when any signed field changes (a tampered body fails the signature)", () => {
    const base = buildActorClaim(
      SECRET,
      { userId: "u-1", workspaceId: "ws-1", chatId: "c-1", runId: "run-1" },
      NOW,
    );
    const other = buildActorClaim(
      SECRET,
      { userId: "u-2", workspaceId: "ws-1", chatId: "c-1", runId: "run-1" },
      NOW,
    );
    const { body } = decode(base);
    const otherBody = decode(other).body;
    const expectedForTampered = createHmac("sha256", SECRET)
      .update("ws-actor:" + otherBody)
      .digest("base64url");
    // Re-signing the tampered body with the real secret is what a forger
    // cannot do; the original signature does not match the tampered body.
    expect(decode(base).sig).not.toBe(expectedForTampered);
    expect(otherBody).not.toBe(body);
  });

  it("produces an exp in the past for an already-expired claim (verifier rejects it)", () => {
    const value = buildActorClaim(
      SECRET,
      {
        userId: "u-1",
        workspaceId: "ws-1",
        chatId: "c-1",
        runId: "run-1",
        ttlSeconds: 0,
      },
      NOW,
    );
    const { parsed } = decode(value);
    expect(parsed.exp).toBe(NOW);
    expect(parsed.exp).toBeLessThanOrEqual(NOW);
  });

  it("never embeds the secret in the returned value", () => {
    const value = buildActorClaim(
      SECRET,
      { userId: "u-1", workspaceId: "ws-1", chatId: "c-1", runId: "run-1" },
      NOW,
    );
    expect(value).not.toContain(SECRET);
  });

  it("rejects an empty secret and empty identity fields without echoing values", () => {
    expect(() =>
      buildActorClaim("", {
        userId: "u-1",
        workspaceId: "ws-1",
        chatId: "c-1",
        runId: "run-1",
      }),
    ).toThrow(/secret/);

    expect(() =>
      buildActorClaim(SECRET, {
        userId: "",
        workspaceId: "ws-1",
        chatId: "c-1",
        runId: "run-1",
      }),
    ).toThrow(/"userId"/);

    try {
      buildActorClaim(SECRET, {
        userId: "u-1",
        workspaceId: "  ",
        chatId: "c-1",
        runId: "run-1",
      });
      throw new Error("expected a throw");
    } catch (err) {
      expect((err as Error).message).toContain('"workspaceId"');
      expect((err as Error).message).not.toContain("  ");
    }
  });
});
