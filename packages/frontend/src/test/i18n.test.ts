// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { i18n } from "@/i18n";
import { toolSections } from "@/lib/tools";

describe("i18n", () => {
  it("defaults to Italian", async () => {
    await i18n.changeLanguage("it");
    expect(i18n.t("login.title")).toBe("Accedi");
  });

  it("has English resources", async () => {
    await i18n.changeLanguage("en");
    expect(i18n.t("login.title")).toBe("Sign in");
  });

  it("has the chat keys in both languages", async () => {
    await i18n.changeLanguage("it");
    expect(i18n.t("chat.loadError")).toBe("Impossibile caricare la conversazione");
    await i18n.changeLanguage("en");
    expect(i18n.t("chat.loadError")).toBe("Could not load the conversation");
  });

  it("has realtime chat keys", async () => {
    await i18n.changeLanguage("it");
    expect(i18n.t("chat.stopped")).toBe("Risposta interrotta.");
    await i18n.changeLanguage("en");
    expect(i18n.t("chat.stopped")).toBe("Response interrupted.");
  });

  it("has the knowledge keys in both languages", async () => {
    await i18n.changeLanguage("it");
    expect(i18n.t("knowledge.documents.title")).toBe("Documenti");
    expect(i18n.t("knowledge.status.completed")).toBe("Pronto");
    await i18n.changeLanguage("en");
    expect(i18n.t("knowledge.documents.title")).toBe("Documents");
    expect(i18n.t("knowledge.status.completed")).toBe("Ready");
  });

  it("names the application in both languages", async () => {
    await i18n.changeLanguage("it");
    expect(i18n.t("app.name")).toBe("Simmetric");
    await i18n.changeLanguage("en");
    expect(i18n.t("app.name")).toBe("Simmetric");
  });

  it("translates every tools card instead of leaking its key", async () => {
    for (const language of ["it", "en"]) {
      await i18n.changeLanguage(language);
      for (const section of toolSections) {
        expect(i18n.t(section.labelKey)).not.toBe(section.labelKey);
        for (const item of section.items) {
          expect(i18n.t(item.labelKey)).not.toBe(item.labelKey);
          const description = i18n.t(item.descriptionKey, { app: "Simmetric" });
          expect(description).not.toBe(item.descriptionKey);
          // The old copy named a product this build no longer ships. The
          // current brand arrives through {{app}} interpolation, so the guard
          // stays on the RETIRED literal, not on the live one.
          expect(description).not.toContain("Nova");
        }
      }
    }
  });

  it("translates the sidebar and welcome copy", async () => {
    const keys = [
      "sidebar.conversations",
      "sidebar.pinned",
      "sidebar.folders",
      "sidebar.empty",
      "sidebar.deleteChat.body",
      "chat.group.today",
      "chat.group.older",
      "chat.welcome.title",
      "chat.welcome.email.prompt",
    ];
    for (const language of ["it", "en"]) {
      await i18n.changeLanguage(language);
      for (const key of keys) {
        expect(i18n.t(key, { name: "Chat" })).not.toBe(key);
      }
    }
  });

  it("serve ogni bundle spedito", async () => {
    const expectations = [
      ["es", "Iniciar sesión"],
      ["fr", "Se connecter"],
      ["de", "Anmelden"],
      ["pt", "Entrar"],
      ["ru", "Войти"],
      ["zh", "登录"],
    ] as const;
    for (const [language, expected] of expectations) {
      await i18n.changeLanguage(language);
      expect(i18n.t("login.title"), language).toBe(expected);
    }
  });

  it("sceglie la forma plurale giusta per il russo", async () => {
    await i18n.changeLanguage("ru");
    expect(i18n.t("knowledge.wiki.pageCount", { count: 1 })).toBe("1 страница");
    expect(i18n.t("knowledge.wiki.pageCount", { count: 3 })).toBe("3 страницы");
    expect(i18n.t("knowledge.wiki.pageCount", { count: 5 })).toBe("5 страниц");
  });
});
