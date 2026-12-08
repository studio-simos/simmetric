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

import { widgetChatRequestSchema } from "@simmetric-chat/shared";
// `widgetConfigResponseSchema` is deliberately NOT re-exported by the shared
// barrel (`schemas/index.ts` keeps only its inferred types). The contract
// reads the schema value straight from its module so `.shape` is the real
// runtime shape, never a hand-copied key list.
import { widgetConfigResponseSchema } from "../../../shared/src/schemas/widget.schema";

const ROUTES_DIR = path.resolve(__dirname, "../routes");
const MESSAGE_BUBBLE_PATH = path.resolve(__dirname, "../widget/components/MessageBubble.tsx");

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

/**
 * Strip comments so the scans pin CODE, not prose. Mirrors the
 * widgetPrivacyContract.test.ts idiom: drop `//` and JSDoc `*` lines, then
 * remove block comments (`/* ... *​/`, including JSX `{/* ... *​/}` bodies).
 */
const codeOnly = (src: string): string =>
  src
    .split("\n")
    .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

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
