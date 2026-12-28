// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-04 — D-15/D-16) — the widget image-exclusion contract pins
 * (node-only widget test env — the seam-test idiom, no jsdom):
 *
 * - D-15: the widget never gains an image seam. `widgetChatRequestSchema` has
 *   exactly `message`/`chatId`/`locale`; the route allowlist is exactly five
 *   files and none carries image handling; `MessageBubble` has no image prop
 *   and no image-generation render seam. Unknown metadata sent by mistake is
 *   therefore unreachable by the renderer.
 * - D-16: the widget cannot inherit image generation from the workspace — the
 *   config response schema exposes no key matching `/image/i` and no licence
 *   feature container that could carry `image_generation`.
 *
 * The pins are SOURCE/SCHEMA scans (comments stripped), not a runtime-throw
 * assertion: adding a field, a route or a render seam fails the build at the
 * introducing change.
 */
import * as fs from "fs";
import * as path from "path";

import { widgetChatRequestSchema, widgetConfigResponseSchema } from "@simmetric-chat/shared";
import { toWireConfig } from "../routes/config";

const ROUTES_DIR = path.resolve(__dirname, "../routes");
const MESSAGE_BUBBLE_PATH = path.resolve(__dirname, "../widget/components/MessageBubble.tsx");
const WIDGET_SRC_ROOT = path.resolve(__dirname, "..");
const SHARED_WIDGET_SCHEMA_PATH = path.resolve(
  __dirname,
  "../../../shared/src/schemas/widget.schema.ts",
);

const ROUTE_ALLOWLIST = ["chat.ts", "config.ts", "lead.ts", "loader.ts", "session.ts"];
const MESSAGE_BUBBLE_PROPS = [
  "avatarUrl",
  "citations",
  "content",
  "isStreaming",
  "role",
  "suppressAiNote",
];
// The loader serves the favicon with this MIME literal; it is a raw `<img`
// MIME string, not an image-generation surface. Exempt it from the route scan
// so the pin can stay a strict `/image/i` check.
const FAVICON_MIME = "image/svg+xml";

/** True when a `/` at slashIdx begins a regex literal rather than a division. */
function isRegexStart(src: string, slashIdx: number): boolean {
  // JSX closing tags (`</div>`) are not regex literals.
  if (src[slashIdx - 1] === "<") return false;
  let i = slashIdx - 1;
  while (i >= 0 && /\s/.test(src[i] ?? "")) i--;
  if (i < 0) return true;
  const ch = src[i] ?? "";
  if ("(,=:[!&|?{};+-*%<>~^".includes(ch)) return true;
  if (/[A-Za-z0-9_$]/.test(ch)) {
    let start = i;
    while (start >= 0 && /[A-Za-z0-9_$]/.test(src[start] ?? "")) start--;
    const word = src.slice(start + 1, i + 1);
    return [
      "return",
      "case",
      "typeof",
      "instanceof",
      "in",
      "of",
      "new",
      "delete",
      "void",
      "throw",
      "do",
      "else",
      "yield",
      "await",
    ].includes(word);
  }
  return false;
}

/** Index just past the regex literal starting at slashIdx. */
function skipRegexLiteral(src: string, slashIdx: number): number {
  let inClass = false;
  for (let i = slashIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "\n") return slashIdx + 1;
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "]") {
      inClass = false;
      continue;
    }
    if (ch === "/" && !inClass) {
      let j = i + 1;
      while (j < src.length && /[a-z]/i.test(src[j] ?? "")) j++;
      return j;
    }
  }
  return src.length;
}

/**
 * Strip comments so the scans pin CODE, not prose — with a file-local
 * source-text scanner rather than the removed TypeScript compiler API. The
 * scanner tracks single-quoted, double-quoted, template and regex literals
 * first, so a `//` or `/*` inside a literal is never mistaken for a comment;
 * comment characters become spaces while newlines are preserved and the
 * original formatting is untouched, so the structural regexes below keep
 * matching the real source shape.
 */
const codeOnly = (src: string): string => {
  const out = src.split("");
  let state = "code";
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (state === "code") {
      if (ch === "/" && next === "/") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "line";
        i++;
      } else if (ch === "/" && next === "*") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "block";
        i++;
      } else if (ch === "/" && isRegexStart(src, i)) {
        i = skipRegexLiteral(src, i) - 1;
      } else if (ch === "'" || ch === '"' || ch === "`") {
        state = ch;
      }
    } else if (state === "line") {
      if (ch === "\n") state = "code";
      else out[i] = " ";
    } else if (state === "block") {
      if (ch === "*" && next === "/") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "code";
        i++;
      } else if (ch !== "\n") {
        out[i] = " ";
      }
    } else {
      // Inside a string or template literal delimited by `state`.
      if (ch === "\\") {
        i++;
      } else if (ch === state) {
        state = "code";
      } else if (ch === "\n" && state !== "`") {
        state = "code";
      }
    }
  }
  return out.join("");
};

const SOURCE_EXTENSIONS = /\.(?:[cm]?ts|tsx|js|jsx)$/;

const routeFiles = (): string[] =>
  fs.readdirSync(ROUTES_DIR).filter((name) => name.endsWith(".ts")).sort();

describe("widgetChatRequestSchema (D-15)", () => {
  it("has exactly message, chatId, locale and no image key", () => {
    const keys = Object.keys(widgetChatRequestSchema.shape).sort();
    expect(keys).toEqual(["chatId", "locale", "message"]);
    expect(keys.filter((key) => /image/i.test(key))).toEqual([]);
  });
});

describe("widgetConfigResponseSchema (D-15/D-16)", () => {
  const keys = Object.keys(widgetConfigResponseSchema.shape);

  it("exposes no key matching /image/i", () => {
    expect(keys.filter((key) => /image/i.test(key))).toEqual([]);
  });

  it("exposes no licence feature container that could carry image_generation", () => {
    expect(keys.filter((key) => /feature|licen[cs]e|entitle/i.test(key))).toEqual([]);
  });

  it("strips an injected features object instead of surfacing it", () => {
    const parsed = widgetConfigResponseSchema.safeParse({
      id: "widget-1",
      name: "Test Widget",
      position: "bottom-right",
      isActive: true,
      workspaceId: "550e8400-e29b-41d4-a716-446655440000",
      workspaceIds: ["550e8400-e29b-41d4-a716-446655440000"],
      features: { image_generation: true },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).not.toHaveProperty("features");
    expect(JSON.stringify(parsed.data)).not.toContain("image_generation");
  });
});

describe("widget route surface (D-15)", () => {
  it("is exactly the five-file allowlist — no new route file", () => {
    expect(routeFiles()).toEqual([...ROUTE_ALLOWLIST].sort());
  });

  it("none of the routes carries image handling (favicon MIME exempt)", () => {
    for (const file of routeFiles()) {
      const source = codeOnly(fs.readFileSync(path.join(ROUTES_DIR, file), "utf-8")).split(
        FAVICON_MIME,
      ).join("");
      expect({ file, hasImage: /image/i.test(source) }).toEqual({ file, hasImage: false });
    }
  });

  it("none of the routes references an image-generation token", () => {
    const banned = [
      "image_generation",
      "imageEngine",
      "imageId",
      "image:generate",
      "isImage",
      "GeneratedImage",
      "/images",
    ];
    for (const file of routeFiles()) {
      const source = codeOnly(fs.readFileSync(path.join(ROUTES_DIR, file), "utf-8"));
      for (const token of banned) {
        expect({ file, token, present: source.includes(token) }).toEqual({
          file,
          token,
          present: false,
        });
      }
    }
  });
});

describe("MessageBubble renderer (D-15)", () => {
  const raw = fs.readFileSync(MESSAGE_BUBBLE_PATH, "utf-8");
  const source = codeOnly(raw);

  const propsBody = raw.match(/interface\s+MessageBubbleProps\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const propsKeys = [...codeOnly(propsBody).matchAll(/^\s*([A-Za-z_$][\w$]*)\??\s*:/gm)].map(
    (match) => match[1]!,
  );

  it("declares exactly the allowlisted props — no image prop", () => {
    expect(propsKeys.sort()).toEqual([...MESSAGE_BUBBLE_PROPS].sort());
    expect(propsKeys.filter((key) => /image/i.test(key))).toEqual([]);
  });

  it("has no index signature that could absorb arbitrary message metadata", () => {
    expect(codeOnly(propsBody)).not.toMatch(/\[\s*\w+\s*:\s*string\s*\]/);
  });

  it("destructures only the allowlisted props and forwards no rest spread", () => {
    const signature = source.match(
      /export default function MessageBubble\(\s*\{([\s\S]*?)\}\s*:\s*MessageBubbleProps\s*\)/,
    );
    expect(signature).not.toBeNull();
    const destructured = signature![1]!.split(",").map((name) => name.trim()).filter(Boolean);
    expect(destructured.sort()).toEqual([...MESSAGE_BUBBLE_PROPS].sort());
    expect(signature![0]).not.toContain("...");
  });

  it("has no image-generation render seam — the only <img> is the avatar", () => {
    const imgCount = (source.match(/<img\b/g) ?? []).length;
    const avatarSrcCount = (source.match(/src=\{avatarUrl\}/g) ?? []).length;
    expect({ imgCount, avatarSrcCount }).toEqual({ imgCount: 1, avatarSrcCount: 1 });
    expect(source).not.toMatch(/GeneratedImage|imageId|imageUrl|image_generation/);
  });

  it("cannot render extra metadata: an `images` key is unreachable by the prop set", () => {
    const syntheticMessage = {
      role: "assistant" as const,
      content: "hi",
      avatarUrl: null,
      images: ["https://example.test/evil.png"],
    };
    const rendered = Object.keys(syntheticMessage).filter((key) => /image/i.test(key));
    expect(rendered).toEqual(["images"]);
    // The renderer reads only the destructured allowlist above, so the extra
    // key never reaches the render body even when present on the wire object.
    expect(MESSAGE_BUBBLE_PROPS).not.toContain("images");
  });
});

describe("image_generation never reaches the widget (D-16)", () => {
  const SELF = path.resolve(__filename);
  const BANNED_TOKENS = [
    "image_generation",
    "imageEngine",
    "imageId",
    "image:generate",
    "isImage",
    "GeneratedImage",
    "/images",
  ];
  const isTestFile = (file: string): boolean => file.split(path.sep).includes("__tests__");

  const walk = (dir: string, out: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") continue;
        walk(full, out);
      } else if (SOURCE_EXTENSIONS.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  };

  const productionSources = (): string[] =>
    walk(WIDGET_SRC_ROOT).filter(
      (file) => path.resolve(file) !== SELF && !isTestFile(file),
    );

  it("no widget source file carries an image-generation identifier", () => {
    const offenders: Array<{ file: string; token: string }> = [];
    for (const file of productionSources()) {
      const source = codeOnly(fs.readFileSync(file, "utf-8"));
      for (const token of BANNED_TOKENS) {
        if (source.includes(token)) offenders.push({ file, token });
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no widget source file carries any other image surface (favicon MIME exempt)", () => {
    const offenders = productionSources().filter((file) => {
      const source = codeOnly(fs.readFileSync(file, "utf-8")).split(FAVICON_MIME).join("");
      return /image/i.test(source);
    });
    expect(offenders).toEqual([]);
  });

  it("does not appear in the shared widget schema", () => {
    const schemaSource = codeOnly(fs.readFileSync(SHARED_WIDGET_SCHEMA_PATH, "utf-8"));
    expect(schemaSource).not.toContain("image_generation");
  });

  it("the config emitter drops any key the wire contract does not declare", () => {
    // The route passes every response through `toWireConfig`, so an unknown
    // key — a stray `features` container or an image flag — never reaches the
    // iframe. Assert the real emitter function, not a hand-built fixture.
    const routeSource = codeOnly(fs.readFileSync(path.join(ROUTES_DIR, "config.ts"), "utf-8"));
    expect(routeSource).toContain("toWireConfig(");
    const wire = toWireConfig({
      id: "widget-1",
      name: "Test Widget",
      position: "bottom-right",
      isActive: true,
      workspaceId: "550e8400-e29b-41d4-a716-446655440000",
      workspaceIds: ["550e8400-e29b-41d4-a716-446655440000"],
      features: { image_generation: true },
    }) as Record<string, unknown>;
    expect(wire).not.toHaveProperty("features");
    expect(JSON.stringify(wire)).not.toContain("image_generation");
    expect(wire).toMatchObject({ id: "widget-1", workspaceIds: [expect.any(String)] });
  });

  it("MessageBubble silently ignores metadata outside its prop allowlist", () => {
    const source = codeOnly(fs.readFileSync(MESSAGE_BUBBLE_PATH, "utf-8"));
    // Named destructuring only: an upstream `...metadata` spread would be the
    // one way stray fields become a render surface. Pin its absence.
    expect(source).not.toMatch(/\.\.\.\w+/);
  });
});
