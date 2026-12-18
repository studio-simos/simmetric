// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { buildEmbedSnippet, resolveWidgetServiceUrl } from "@/lib/embed-snippet";
import type { WidgetSummary } from "@/lib/widgets-normalize";

const WIDGET: WidgetSummary = {
  id: "w1",
  name: "Supporto",
  isActive: true,
  position: "bottom-left",
  primaryColor: "#123456",
  logoUrl: "https://cdn.example/logo.png",
  botName: "Simmetric",
  costAttributionUserId: null,
};

describe("resolveWidgetServiceUrl", () => {
  it("un override non vuoto vince e perde gli slash finali", () => {
    expect(resolveWidgetServiceUrl("https://chat.example//", "http://localhost:5173")).toBe(
      "https://chat.example",
    );
  });

  it("senza override usa l'origine della pagina", () => {
    expect(resolveWidgetServiceUrl("", "http://localhost:5173")).toBe("http://localhost:5173");
    expect(resolveWidgetServiceUrl(undefined, "http://localhost:5173")).toBe(
      "http://localhost:5173",
    );
  });
});

describe("buildEmbedSnippet", () => {
  it("l'iframe porta id e colore del widget", () => {
    const snippet = buildEmbedSnippet({
      style: "iframe",
      widget: WIDGET,
      serviceUrl: "https://chat.example",
      appName: "Simmetric",
      fallbackColor: "#973C00",
    });
    expect(snippet).toContain('src="https://chat.example/widget/w1?primaryColor=%23123456"');
    expect(snippet).toContain('title="Simmetric — Supporto"');
    expect(snippet).toContain("<!-- Simmetric widget embed: Supporto -->");
    // The widget sits bottom-left; the snippet must not move it.
    expect(snippet).toContain("left:20px");
    expect(snippet).not.toContain("right:20px");
  });

  it("l'iframe segue la posizione del widget", () => {
    const snippet = buildEmbedSnippet({
      style: "iframe",
      widget: { ...WIDGET, position: "bottom-right" },
      serviceUrl: "https://chat.example",
      appName: null,
      fallbackColor: null,
    });
    expect(snippet).toContain("right:20px");
    expect(snippet).not.toContain("left:20px");
  });

  it("il colore globale è solo un ripiego", () => {
    const snippet = buildEmbedSnippet({
      style: "iframe",
      widget: { ...WIDGET, primaryColor: null },
      serviceUrl: "https://chat.example",
      appName: null,
      fallbackColor: "#973C00",
    });
    expect(snippet).toContain("?primaryColor=%23973C00");
  });

  it("senza alcun colore non inventa un parametro", () => {
    const snippet = buildEmbedSnippet({
      style: "iframe",
      widget: { ...WIDGET, primaryColor: null },
      serviceUrl: "https://chat.example",
      appName: null,
      fallbackColor: null,
    });
    expect(snippet).toContain('src="https://chat.example/widget/w1"');
    expect(snippet).not.toContain("primaryColor");
  });

  it("lo script usa la posizione del widget e il suo branding", () => {
    const snippet = buildEmbedSnippet({
      style: "script",
      widget: WIDGET,
      serviceUrl: "https://chat.example",
      appName: null,
      fallbackColor: "#973C00",
    });
    expect(snippet).toContain('data-widget-id="w1"');
    expect(snippet).toContain('data-primary-color="#123456"');
    expect(snippet).toContain('data-logo-url="https://cdn.example/logo.png"');
    expect(snippet).toContain('data-bot-name="Simmetric"');
    expect(snippet).toContain('data-position="bottom-left"');
    expect(snippet).toContain('src="https://chat.example/widget/w1.js"');
    // G-271-8: the container carries the canonical fixed overlay geometry with
    // the widget's left corner (and never the opposite side).
    expect(snippet).toContain(
      'style="position: fixed; bottom: 0; left: 0; width: min(400px, calc(100% - 40px)); height: min(600px, calc(100% - 96px)); z-index: 9999; border: none; pointer-events: none;"',
    );
    expect(snippet).not.toContain("right: 0");
  });

  it("lo script bottom-right ancora il container a destra con la stessa geometria fissa", () => {
    const snippet = buildEmbedSnippet({
      style: "script",
      widget: { ...WIDGET, position: "bottom-right" },
      serviceUrl: "https://chat.example",
      appName: null,
      fallbackColor: null,
    });
    expect(snippet).toContain(
      'style="position: fixed; bottom: 0; right: 0; width: min(400px, calc(100% - 40px)); height: min(600px, calc(100% - 96px)); z-index: 9999; border: none; pointer-events: none;"',
    );
    expect(snippet).not.toContain("left: 0");
    expect(snippet).toContain("width: min(400px, calc(100% - 40px))");
    expect(snippet).toContain("height: min(600px, calc(100% - 96px))");
    expect(snippet).toContain("z-index: 9999");
    expect(snippet).toContain("border: none");
    expect(snippet).toContain("pointer-events: none");
    expect(snippet).toContain('data-position="bottom-right"');
  });

  it("lo script non stampa il colore globale come se fosse del widget", () => {
    const snippet = buildEmbedSnippet({
      style: "script",
      widget: { ...WIDGET, primaryColor: null },
      serviceUrl: "https://chat.example",
      appName: null,
      fallbackColor: "#973C00",
    });
    expect(snippet).not.toContain("data-primary-color");
    expect(snippet).not.toContain("#973C00");
  });

  it("esporta i valori che romperebbero l'HTML", () => {
    const snippet = buildEmbedSnippet({
      style: "script",
      widget: { ...WIDGET, name: 'X" --> <b>', botName: 'a&"b' },
      serviceUrl: "https://chat.example",
      appName: "A<B",
      fallbackColor: null,
    });
    expect(snippet).not.toContain('X" --> <b>');
    expect(snippet).toContain('data-bot-name="a&amp;&quot;b"');
    expect(snippet).toContain("A&lt;B");
  });
});
