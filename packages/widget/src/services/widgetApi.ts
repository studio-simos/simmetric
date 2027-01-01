// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import axios from "axios";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { isWidgetId } from "../utils/widgetId";
import type { WidgetConfigResponse } from "@simmetric-chat/shared";

// 151-02 (Task 7): a 402 from the internal API means the widget runtime is
// disabled by license (Community tier — widget_enabled=false). Log it clearly
// and rethrow so the caller route maps it to a graceful "widget unavailable"
// response (503) instead of a 500 crash path.
function isWidgetDisabledError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === "object" &&
    (err as { response?: { status?: number } }).response?.status === 402
  );
}

/**
 * Quick 261117-fqz: the visitor origin the server checks against the widget's
 * `allowedOrigins`. Omitted entirely when null — the server treats a missing
 * header as "cannot decide" (admitted), and an absent header keeps the wire
 * shape identical for unrestricted widgets.
 */
function originHeaders(visitorOrigin: string | null): Record<string, string> {
  return visitorOrigin ? { "X-Widget-Origin": visitorOrigin } : {};
}

export async function getWidgetConfig(
  widgetId: string,
  visitorOrigin: string | null = null,
): Promise<WidgetConfigResponse> {
  // Phase 252 review hardening: the id is interpolated into the internal URL
  // (authenticated with WIDGET_API_KEY), so a path/query-shaped value must
  // never reach it. Widget ids are UUIDs by schema.
  if (!isWidgetId(widgetId)) {
    throw new Error("Invalid widget id");
  }
  const env = getEnv();
  try {
    const { data } = await axios.get(`${env.SERVER_URL}/api/internal/widget/${widgetId}/config`, {
      headers: {
        "X-Api-Key": env.WIDGET_API_KEY,
        // Audit fix: every upstream widget call identifies the widget so the
        // server's global apiRateLimiter skips it (the widget service's own
        // per-widget limiters are authoritative) instead of piling every
        // widget onto one bucket keyed by the service's IP.
        "X-Widget-Id": widgetId,
        ...originHeaders(visitorOrigin),
      },
    });
    return data;
  } catch (err: unknown) {
    if (isWidgetDisabledError(err)) {
      logger.warn(`[widget] Widget disabled by license (402) — config for ${widgetId}`);
    }
    throw err;
  }
}

export async function validateSession(sessionToken: string, visitorOrigin: string | null) {
  const env = getEnv();
  const { data } = await axios.get(`${env.SERVER_URL}/api/internal/widget/session/${sessionToken}`, {
    headers: {
      "X-Api-Key": env.WIDGET_API_KEY,
      ...originHeaders(visitorOrigin),
    },
  });
  return data;
}

export async function createSession(
  widgetId: string,
  ipAddress: string | undefined,
  visitorOrigin: string | null,
) {
  const env = getEnv();
  try {
    const { data } = await axios.post(`${env.SERVER_URL}/api/internal/widget/session`, {
      widgetId,
      ipAddress,
    }, {
      headers: {
        "X-Api-Key": env.WIDGET_API_KEY,
        "X-Widget-Id": widgetId,
        ...originHeaders(visitorOrigin),
      },
    });
    return data;
  } catch (err: unknown) {
    if (isWidgetDisabledError(err)) {
      logger.warn(`[widget] Widget disabled by license (402) — session create for ${widgetId}`);
    }
    throw err;
  }
}

export async function incrementSessionCounters(
  sessionToken: string,
  field: "messageCount" | "conversationCount",
  visitorOrigin: string | null,
) {
  const env = getEnv();
  const { data } = await axios.patch(`${env.SERVER_URL}/api/internal/widget/session/${sessionToken}/increment`, {
    field,
  }, {
    headers: {
      "X-Api-Key": env.WIDGET_API_KEY,
      ...originHeaders(visitorOrigin),
    },
  });
  return data;
}

// Search widget's linked workspaces via internal API (RAG-02, RAG-03)
// Sends widgetId (not workspaceIds) -- server resolves workspaceIds from DB whitelist (IDOR prevention)
export async function searchWidgetWorkspaces(
  query: string,
  widgetId: string,
  visitorOrigin: string | null,
  limit: number = 10,
) {
  const env = getEnv();
  const { data } = await axios.post(`${env.SERVER_URL}/api/internal/widget/search`, {
    query,
    widgetId,
    limit,
  }, {
    headers: {
      "X-Api-Key": env.WIDGET_API_KEY,
      "X-Widget-Id": widgetId,
      ...originHeaders(visitorOrigin),
    },
    timeout: 30000,
  });
  return data;
}

// Submit lead data to main server internal API.
// Called by widget service route (server-side only) -- not by Preact client.
// sessionId MUST be the WidgetSession.id (UUID) from req.widgetSession, NOT the sessionToken.
export async function submitLead(
  widgetId: string,
  email: string,
  name: string | undefined,
  transcript: Array<{ role: string; content: string; timestamp?: string }>,
  sessionId: string | null,
  visitorOrigin: string | null,
  visitorIp?: string,
): Promise<{ id: string; email: string; createdAt: string }> {
  const env = getEnv();
  const { data } = await axios.post(`${env.SERVER_URL}/api/internal/widget/lead`, {
    widgetId,
    email,
    name,
    transcript,
    sessionId,
    // The shared widgetLeadSubmitSchema requires the literal true on BOTH
    // hops: the widget route already validated the visitor's consent
    // (ChatPanel sends privacyConsented: true), so the server-side forward
    // must carry it too — without it every lead 400s.
    privacyConsented: true,
  }, {
    headers: {
      "X-Api-Key": env.WIDGET_API_KEY,
      "X-Widget-Id": widgetId,
      // Audit fix: the server's lead limiter keys per visitor per widget —
      // forward the resolved visitor IP so all widgets' visitors do not share
      // one 3/h bucket keyed on the widget service's own IP.
      ...(visitorIp ? { "X-Visitor-IP": visitorIp } : {}),
      "Content-Type": "application/json",
      ...originHeaders(visitorOrigin),
    },
    timeout: 10000,
  });
  return data;
}