import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Same build-time constant the app ships (see vite.config.ts). Without it,
// every suite importing `@/lib/app-version` hits an undefined identifier.
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

// Mirrors `sharedSrc` in vite.config.ts. Vitest does not read `tsconfig.paths`,
// so the explicit alias is the only thing that makes the shared source
// resolvable in tests.
const sharedSrc = fileURLToPath(new URL("../shared/src/", import.meta.url)).replace(/\/?$/, "/");

// The wasm-bindgen glue emitted by `pnpm wasm:build` (packages/wasm-core/pkg).
// The .wasm binary itself is NOT bundled: the loader fetches it same-origin.
const wasmCorePkg = fileURLToPath(new URL("../wasm-core/pkg/", import.meta.url)).replace(/\/?$/, "/");

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __SOURCE_CODE_URL__: JSON.stringify("https://github.com/studio-simos/simmetric"),
    __SEARXNG_DOCS_URL__: JSON.stringify(
      "https://github.com/studio-simos/simmetric/blob/main/docs/SEARXNG.md",
    ),
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // i18next and react-i18next hold a module-level singleton. Inlined, they
    // re-evaluate with the rest of the registry, so `vi.resetModules()` really
    // reboots them and the language seeding can be observed.
    server: { deps: { inline: ["i18next", "react-i18next"] } },
  },
  resolve: {
    // `import.meta.dirname` instead of `__dirname`: Vite's native config loader
    // cannot evaluate the CommonJS global.
    // ORDER IS LOAD-BEARING: the subpath regex must precede the exact barrel
    // (a string `find` also matches `find + "/"`); see vite.config.ts.
    alias: [
      { find: "@", replacement: new URL("./src", import.meta.url).pathname },
      { find: /^@simmetric-chat\/shared\/(.+)$/, replacement: `${sharedSrc}$1` },
      { find: "@simmetric-chat/shared", replacement: `${sharedSrc}index.ts` },
      { find: "@wasm-core", replacement: `${wasmCorePkg}simmetric_wasm_core.js` },
    ],
  },
});
