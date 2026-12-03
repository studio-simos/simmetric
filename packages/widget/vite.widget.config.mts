import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import cssInjectedByJs from "vite-plugin-css-injected-by-js";
import path from "path";

export default defineConfig({
  plugins: [preact(), cssInjectedByJs()],
  resolve: {
    alias: {
      react: "preact/compat",
      "react-dom": "preact/compat",
    },
  },
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  build: {
    outDir: "dist-widget",
    lib: {
      entry: path.resolve(__dirname, "src/widget/index.tsx"),
      name: "SimmetricChatWidget",
      formats: ["iife"],
      fileName: () => "app.js",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
    // Phase 229 (D-04): the vendored Inter woff2 MUST be inlined into the IIFE
    // (opaque-origin iframe — cross-origin asset fetches are impossible and
    // air-gap posture forbids them); default 4096 would emit standalone asset
    // URLs the embedded page cannot resolve.
    assetsInlineLimit: 1572864,
    // Target modern browsers for smaller bundle
    target: "es2020",
    // Minify for production
    minify: "esbuild",
  },
});