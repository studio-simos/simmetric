// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  EMPTY_LOCALE_TEXTS,
  EMPTY_WIDGET_FORM,
  buildWidgetCreateBody,
  buildWidgetUpdateBody,
  formFromWidgetDetail,
  formProblem,
  normalizeWidgetDetail,
  normalizeWidgetWorkspaceIds,
} from "@/lib/widgets-detail";

const ROW = {
  id: "w1",
  name: "Widget sito",
  isActive: true,
  position: "bottom-left",
  primaryColor: "#112233",
  botName: "Simmetric",
  logoUrl: null,
  avatarUrl: null,
  welcomeMessage: "Ciao!",
  fallbackMessage: null,
  leadCaptureEnabled: false,
  leadCapturePrompt: null,
  autoOpenDelay: 10,
};

describe("normalizeWidgetDetail", () => {
  it("reads the editable fields", () => {
    const detail = normalizeWidgetDetail(ROW);
    expect(detail?.position).toBe("bottom-left");
    expect(detail?.autoOpenDelay).toBe(10);
    expect(detail?.welcomeMessage).toBe("Ciao!");
  });

  it("falls back to the default position when the value is unknown", () => {
    expect(normalizeWidgetDetail({ ...ROW, position: "top" })?.position).toBe("bottom-right");
  });

  it("returns null when the row cannot be identified", () => {
    expect(normalizeWidgetDetail(null)).toBeNull();
    expect(normalizeWidgetDetail({ name: "Senza id" })).toBeNull();
  });
});

describe("formFromWidgetDetail", () => {
  it("turns nulls into empty strings and numbers into text", () => {
    const form = formFromWidgetDetail(normalizeWidgetDetail(ROW)!);
    expect(form.logoUrl).toBe("");
    expect(form.autoOpenDelay).toBe("10");
  });
});

describe("buildWidgetCreateBody", () => {
  it("sends the required fields and clears the empty ones", () => {
    const body = buildWidgetCreateBody({ ...EMPTY_WIDGET_FORM, name: " Nuovo " });
    expect(body["name"]).toBe("Nuovo");
    expect(body["position"]).toBe("bottom-right");
    // `null` is the documented "clear" value: emptying a field must empty it,
    // not leave the previous value in place.
    // botName / welcomeMessage / fallbackMessage are plain strings: an empty
    // string clears them, `null` would be rejected by the server.
    expect(body["welcomeMessage"]).toBe("");
    expect(body["botName"]).toBe("");
    expect(body["logoUrl"]).toBeNull();
    expect(body["leadCaptureEnabled"]).toBe(false);
  });

  it("turns one pattern per line into the JSON column", () => {
    const body = buildWidgetCreateBody({
      ...EMPTY_WIDGET_FORM,
      name: "N",
      autoOpenUrlPatterns: " /prezzi\n/servizi/* \n\n",
      allowedOrigins: "https://a.example",
    });
    expect(body["autoOpenUrlPatterns"]).toBe(JSON.stringify(["/prezzi", "/servizi/*"]));
    expect(body["allowedOrigins"]).toBe(JSON.stringify(["https://a.example"]));
  });

  it("maps the limit tri-state to the server's contract", () => {
    expect(
      buildWidgetCreateBody({ ...EMPTY_WIDGET_FORM, name: "N" })["sessionLimitPerDay"],
    ).toBeNull();
    expect(
      buildWidgetCreateBody({
        ...EMPTY_WIDGET_FORM,
        name: "N",
        sessionLimitMode: "unlimited",
      })["sessionLimitPerDay"],
    ).toBe(0);
    expect(
      buildWidgetCreateBody({
        ...EMPTY_WIDGET_FORM,
        name: "N",
        rateLimitMode: "custom",
        rateLimitValue: "30",
      })["rateLimitPerMinute"],
    ).toBe(30);
  });

  it("omits a contact block with no values and keeps credits out for non-admins", () => {
    const body = buildWidgetCreateBody({ ...EMPTY_WIDGET_FORM, name: "N" }, false);
    expect(body["contactConfig"]).toBeNull();
    expect("credits" in body).toBe(false);
  });

  it("never sends an enabled credits blob without both label and URL", () => {
    const empty = buildWidgetCreateBody({ ...EMPTY_WIDGET_FORM, name: "N" });
    expect(empty["credits"]).toBeNull();
    const hidden = buildWidgetCreateBody({
      ...EMPTY_WIDGET_FORM,
      name: "N",
      creditsEnabled: false,
    });
    expect(hidden["credits"]).toEqual({ enabled: false, label: "", url: "" });
    const full = buildWidgetCreateBody({
      ...EMPTY_WIDGET_FORM,
      name: "N",
      creditsLabel: "Simmetric",
      creditsUrl: "https://simmetric.example",
    });
    expect(full["credits"]).toEqual({
      enabled: true,
      label: "Simmetric",
      url: "https://simmetric.example",
    });
  });

  it("drops an invalid colour instead of sending it", () => {
    const body = buildWidgetCreateBody({ ...EMPTY_WIDGET_FORM, name: "N", primaryColor: "rosso" });
    expect("primaryColor" in body).toBe(false);
  });

  it("sends a valid colour and a positive delay", () => {
    const body = buildWidgetCreateBody({
      ...EMPTY_WIDGET_FORM,
      name: "N",
      primaryColor: "#a1b2c3",
      autoOpenDelay: "15",
    });
    expect(body["primaryColor"]).toBe("#a1b2c3");
    expect(body["autoOpenDelay"]).toBe(15);
  });
});

describe("buildWidgetUpdateBody", () => {
  it("carries the active switch", () => {
    expect(buildWidgetUpdateBody({ ...EMPTY_WIDGET_FORM, name: "N" }, false)["isActive"]).toBe(
      false,
    );
  });

  it("drops empty localized texts and questions", () => {
    const body = buildWidgetUpdateBody(
      {
        ...EMPTY_WIDGET_FORM,
        name: "N",
        localizedTexts: {
          it: { ...EMPTY_LOCALE_TEXTS, welcomeMessage: "Ciao" },
          en: { ...EMPTY_LOCALE_TEXTS },
        },
        suggestedQuestions: { it: ["  ", "Come funziona?"] },
      },
      true,
    );
    expect(body["localizedTexts"]).toEqual({ it: { welcomeMessage: "Ciao" } });
    expect(body["suggestedQuestions"]).toEqual({ it: ["Come funziona?"] });
  });
});

describe("formProblem", () => {
  it("names the first blocking field", () => {
    expect(formProblem(EMPTY_WIDGET_FORM)).toBe("name");
    expect(formProblem({ ...EMPTY_WIDGET_FORM, name: "N", primaryColor: "x" })).toBe("color");
    expect(formProblem({ ...EMPTY_WIDGET_FORM, name: "N", autoOpenDelay: "0" })).toBe("delay");
    expect(formProblem({ ...EMPTY_WIDGET_FORM, name: "N" })).toBeNull();
  });
});

describe("normalizeWidgetWorkspaceIds", () => {
  it("reads both the flat and the nested row shape", () => {
    expect(normalizeWidgetWorkspaceIds([{ workspaceId: "a" }, { workspace: { id: "b" } }])).toEqual(
      ["a", "b"],
    );
  });

  it("returns null when the body is not a list", () => {
    expect(normalizeWidgetWorkspaceIds({ workspaces: [] })).toBeNull();
  });
});

// ─── Quick 261116-prz — configurable chat-memory window ─────────────────────
describe("chat-memory pair (261116-prz)", () => {
  it("reads the stored pair and falls back to days/null for a row that predates the columns", () => {
    const legacy = normalizeWidgetDetail(ROW);
    expect(legacy?.chatMemoryMode).toBe("days");
    expect(legacy?.chatMemoryValue).toBeNull();

    const configured = normalizeWidgetDetail({ ...ROW, chatMemoryMode: "hours", chatMemoryValue: 12 });
    expect(configured?.chatMemoryMode).toBe("hours");
    expect(configured?.chatMemoryValue).toBe(12);

    const unknown = normalizeWidgetDetail({ ...ROW, chatMemoryMode: "forever" });
    expect(unknown?.chatMemoryMode).toBe("days");
  });

  it("formFromWidgetDetail shows 1 for hours/days with no count and an empty value otherwise", () => {
    const noCount = formFromWidgetDetail(normalizeWidgetDetail({ ...ROW, chatMemoryMode: "hours" })!);
    expect(noCount.chatMemoryMode).toBe("hours");
    expect(noCount.chatMemoryValue).toBe("1");

    const never = formFromWidgetDetail(normalizeWidgetDetail({ ...ROW, chatMemoryMode: "never" })!);
    expect(never.chatMemoryMode).toBe("never");
    expect(never.chatMemoryValue).toBe("");
  });

  it("the bodies carry the pair and formProblem bounds the count", () => {
    const hours = buildWidgetUpdateBody(
      { ...EMPTY_WIDGET_FORM, name: "N", chatMemoryMode: "hours", chatMemoryValue: "12" },
      true,
    );
    expect(hours["chatMemoryMode"]).toBe("hours");
    expect(hours["chatMemoryValue"]).toBe(12);

    const never = buildWidgetUpdateBody(
      { ...EMPTY_WIDGET_FORM, name: "N", chatMemoryMode: "never", chatMemoryValue: "99" },
      true,
    );
    expect(never["chatMemoryMode"]).toBe("never");
    expect(never["chatMemoryValue"]).toBeNull();

    // The unconfigured form (and therefore a create) carries the default pair.
    const created = buildWidgetCreateBody({ ...EMPTY_WIDGET_FORM, name: "N" });
    expect(created["chatMemoryMode"]).toBe("days");
    expect(created["chatMemoryValue"]).toBe(1);

    expect(
      formProblem({ ...EMPTY_WIDGET_FORM, name: "N", chatMemoryMode: "hours", chatMemoryValue: "" }),
    ).toBe("chatMemory");
    expect(
      formProblem({ ...EMPTY_WIDGET_FORM, name: "N", chatMemoryMode: "hours", chatMemoryValue: "721" }),
    ).toBe("chatMemory");
    expect(
      formProblem({ ...EMPTY_WIDGET_FORM, name: "N", chatMemoryMode: "days", chatMemoryValue: "1.5" }),
    ).toBe("chatMemory");
    expect(
      formProblem({ ...EMPTY_WIDGET_FORM, name: "N", chatMemoryMode: "hours", chatMemoryValue: "720" }),
    ).toBeNull();
    expect(
      formProblem({ ...EMPTY_WIDGET_FORM, name: "N", chatMemoryMode: "never" }),
    ).toBeNull();
  });
});
