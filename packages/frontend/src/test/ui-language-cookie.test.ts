// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  UI_LANGUAGE_COOKIE_NAME,
  buildLanguageCookie,
  parseCookieHeader,
  readUiLanguageCookie,
  writeUiLanguageCookie,
} from "@/lib/ui-language-cookie";

function clearCookies(): void {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name) document.cookie = `${name}=; Max-Age=0; Path=/`;
  }
}

beforeEach(() => {
  clearCookies();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseCookieHeader", () => {
  it("restituisce una mappa vuota per un header assente", () => {
    expect(parseCookieHeader(null)).toEqual({});
    expect(parseCookieHeader("")).toEqual({});
  });

  it("parsa più cookie separati da punto e virgola", () => {
    expect(parseCookieHeader("a=1; b=2; c=3")).toEqual({ a: "1", b: "2", c: "3" });
  });

  it("decodifica un valore URL-encoded", () => {
    expect(parseCookieHeader("simmetric-language=fr%2DCA")["simmetric-language"]).toBe("fr-CA");
  });

  it("non lancia su una sequenza percentuale malformata e conserva il valore grezzo", () => {
    expect(() => parseCookieHeader("x=%E0%A4%A")).not.toThrow();
    expect(parseCookieHeader("x=%E0%A4%A")["x"]).toBe("%E0%A4%A");
  });

  it("ignora i frammenti senza nome o senza `=`", () => {
    expect(parseCookieHeader("; ; =orphan; ok=1")).toEqual({ ok: "1" });
  });
});

describe("readUiLanguageCookie", () => {
  it("restituisce il valore della chiave dedicata", () => {
    expect(readUiLanguageCookie("other=1; simmetric-language=de")).toBe("de");
  });

  it("restituisce null quando la chiave è assente", () => {
    expect(readUiLanguageCookie("other=1")).toBeNull();
    expect(readUiLanguageCookie(null)).toBeNull();
  });
});

describe("buildLanguageCookie", () => {
  it("inizia con il nome dedicato e porta gli attributi attesi", () => {
    const cookie = buildLanguageCookie("en");
    expect(cookie.startsWith(`${UI_LANGUAGE_COOKIE_NAME}=`)).toBe(true);
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=31536000");
  });

  it("codifica il valore", () => {
    expect(buildLanguageCookie("a b")).toContain(`${UI_LANGUAGE_COOKIE_NAME}=a%20b`);
  });
});

describe("writeUiLanguageCookie", () => {
  it("scrive il cookie sul documento", () => {
    writeUiLanguageCookie("fr");
    expect(document.cookie).toContain(`${UI_LANGUAGE_COOKIE_NAME}=fr`);
  });

  it("non lancia quando `document` non esiste", () => {
    vi.stubGlobal("document", undefined);
    expect(() => writeUiLanguageCookie("en")).not.toThrow();
  });

  it("non lancia quando la scrittura del cookie è negata", () => {
    vi.stubGlobal("document", {
      get cookie() {
        return "";
      },
      set cookie(_value: string) {
        throw new Error("accesso negato");
      },
    });
    expect(() => writeUiLanguageCookie("en")).not.toThrow();
  });
});
