// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// /api/health carries the pg-boss lifecycle state. The start latch is
// deliberate and never retries, so a failed start leaves the queue offline for
// the lifetime of the process — and this payload is the only place an operator
// can see it (the alternative was a single boot-log line).

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: { $queryRawUnsafe: jest.fn(async () => [{ "?column?": 1 }]) },
}));
jest.mock("../services/hybridSearchService", () => ({
  checkCollectorHealth: jest.fn(async () => ({ reachable: true })),
}));
jest.mock("../services/jobQueue", () => ({
  getJobQueueState: jest.fn(() => "started"),
}));
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import express, { type Express } from "express";
import request from "supertest";

import healthRoutes from "../routes/health";

const { getJobQueueState } = jest.requireMock("../services/jobQueue") as {
  getJobQueueState: jest.Mock;
};
const prismaMock = jest.requireMock("../utils/prisma").default as {
  $queryRawUnsafe: jest.Mock;
};

function buildApp(): Express {
  const app = express();
  app.use("/", healthRoutes);
  return app;
}

describe("/api/health — job-queue state", () => {
  beforeEach(() => {
    getJobQueueState.mockReturnValue("started");
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ "?column?": 1 }]);
  });

  it("reports the queue as a healthy check while it is started", async () => {
    const res = await request(buildApp()).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.checks.queue).toEqual({ ok: true, state: "started" });
  });

  it("degrades the payload when pg-boss failed to start, with the restart hint", async () => {
    getJobQueueState.mockReturnValue("failed");

    const res = await request(buildApp()).get("/api/health");

    // Never a 5xx: the container healthcheck must not turn a queue outage into
    // a restart loop. The degradation is in the payload, not the status code.
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("degraded");
    expect(res.body.checks.queue).toEqual({ ok: false, state: "failed" });
    const queueDetail = (res.body.details as Array<{ check: string; error: string }>).find(
      (d) => d.check === "queue",
    );
    expect(queueDetail).toBeDefined();
    expect(queueDetail!.error).toMatch(/restarts/);
  });

  it("does NOT degrade a process that never ran the boot sequence", async () => {
    getJobQueueState.mockReturnValue("not-started");

    const res = await request(buildApp()).get("/api/health");

    expect(res.body.status).toBe("ok");
    expect(res.body.checks.queue).toEqual({ ok: true, state: "not-started" });
  });

  it("still degrades on a failing database check, independently of the queue", async () => {
    prismaMock.$queryRawUnsafe.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));

    const res = await request(buildApp()).get("/api/health");

    expect(res.body.status).toBe("degraded");
    expect(res.body.checks.database).toBe(false);
    expect(res.body.checks.queue.ok).toBe(true);
  });
});
