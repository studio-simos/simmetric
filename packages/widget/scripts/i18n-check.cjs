#!/usr/bin/env node
/**
 * i18n-check.cjs — widget locale parity gate (D-05, Option B).
 *
 * Mirrors packages/frontend/scripts/i18n-check.cjs for the widget's own
 * locale resources at packages/widget/src/widget/i18n/:
 *   - en.json is the source of truth; every other locale must have the
 *     EXACT same flat key set (no missing, no extra keys).
 *   - Additionally fails when ANY key value in ANY of the 8 files is an
 *     empty string (ROADMAP SC4 "no blank strings").
 *
 * Exits 0 on parity + non-empty, exits 1 with per-locale listings otherwise.
 *
 * Usage:
 *   node scripts/i18n-check.cjs
 */
const fs = require("fs");
const path = require("path");

const LOCALES = ["en", "it", "ru", "de", "es", "fr", "zh", "pt"];
const BASE_DIR = path.join(__dirname, "..", "src", "widget", "i18n");

function flattenKeys(obj, prefix = "") {
  const keys = [];
  for (const key of Object.keys(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (obj[key] !== null && typeof obj[key] === "object" && !Array.isArray(obj[key])) {
      keys.push(...flattenKeys(obj[key], full));
    } else {
      keys.push(full);
    }
  }
  return keys;
}

function findEmptyValues(obj, prefix = "") {
  const empty = [];
  for (const key of Object.keys(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (obj[key] !== null && typeof obj[key] === "object" && !Array.isArray(obj[key])) {
      empty.push(...findEmptyValues(obj[key], full));
    } else if (typeof obj[key] === "string" && obj[key].trim() === "") {
      empty.push(full);
    }
  }
  return empty;
}

/**
 * Remove `//` line comments and `/* ... *\/` block comments, but only when they
 * are OUTSIDE a string literal, so a URL (`https://…`, `http://www.w3.org/…`)
 * does not swallow the rest of the line — including a `t("key")` that follows.
 *
 * A small state machine, not a full JS lexer: single-quoted, double-quoted and
 * template strings are tracked with backslash escapes, and removed characters
 * become spaces (newlines are preserved) so the scan stays positionally
 * faithful. Deliberate bias: a regex literal containing `//` is still a known
 * gap — it degrades to over-counting, which is acceptable. Under-counting a
 * rendered key is the harmful direction (it advises deleting a live string).
 */
function stripComments(source) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        if (i + 1 < source.length) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < source.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Collect every key a `t(...)` call uses, plus the template-literal prefixes
 * (`t(`ns.${x}`)`) that mark a whole namespace dynamic. Shared by the walk and
 * the `--self-test`.
 */
function collectUsedKeys(code) {
  const used = new Set();
  const prefixes = new Set();
  let m;
  const dre = /\bt\(\s*`([^`$]*)\$\{/g;
  while ((m = dre.exec(code)) !== null) {
    if (m[1]) prefixes.add(m[1]);
  }
  // Collect EVERY quoted key inside a `t(...)` call, not only the one that
  // starts the argument list. A `t(\s*["\']` regex cannot see the keys of a
  // ternary — `t(isOpen ? "chat.closeLabel" : "chat.openLabel")` counted as
  // unused and the report advised deleting a live string.
  //
  // The scan deliberately errs toward COUNTING: a dotted literal that is a
  // value rather than a key inside the call (e.g. a `{ name }` option) is a
  // false "used", which costs a missed cleanup. The opposite error — a false
  // "unused" — tells someone to delete a key the UI renders.
  const tre = /\bt\(/g;
  while ((m = tre.exec(code)) !== null) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      i++;
    }
    const args = code.slice(start, Math.max(start, i - 1));
    const kre = /["'`]([^"'`$]+)["'`]/g;
    let km;
    while ((km = kre.exec(args)) !== null) {
      if (km[1].includes(".")) used.add(km[1]);
    }
  }
  return { used, prefixes };
}

/**
 * In-memory self-test of the scanner. A detector that cannot fail is a false
 * green: these arms prove a URL no longer hides a following key while real
 * comments are still stripped.
 */
function runSelfTest() {
  const arms = [];
  const check = (name, ok) => arms.push({ name, ok: !!ok });

  const urlLine = '<a href="https://example.com" aria-label={t("chat.link")}>x</a>';
  check("a URL before t() does not hide the key", collectUsedKeys(stripComments(urlLine)).used.has("chat.link"));

  const svgLine = '<svg xmlns="http://www.w3.org/2000/svg" aria-label={t("widget.close")} />';
  check("an xmlns URL before t() does not hide the key", collectUsedKeys(stripComments(svgLine)).used.has("widget.close"));

  const lineComment = '// t("chat.hidden")\nconst x = t("chat.visible");';
  const lineFound = collectUsedKeys(stripComments(lineComment)).used;
  check("a real line comment key is not counted", !lineFound.has("chat.hidden") && lineFound.has("chat.visible"));

  const blockComment = '/* t("chat.blocked") */\nconst y = t("chat.shown");';
  const blockFound = collectUsedKeys(stripComments(blockComment)).used;
  check("a real block comment key is not counted", !blockFound.has("chat.blocked") && blockFound.has("chat.shown"));

  const ternary = 't(isOpen ? "chat.closeLabel" : "chat.openLabel")';
  const ternaryFound = collectUsedKeys(stripComments(ternary)).used;
  check("both ternary keys are counted", ternaryFound.has("chat.closeLabel") && ternaryFound.has("chat.openLabel"));

  for (const arm of arms) console.log(`  ${arm.ok ? "ok  " : "FAIL"} ${arm.name}`);
  const passed = arms.filter((arm) => arm.ok).length;
  if (passed !== arms.length) {
    console.error(`WIDGET_I18N_SELFTEST_FAILED (${passed}/${arms.length} arms)`);
    return 1;
  }
  console.log(`WIDGET_I18N_SELFTEST_OK (${passed}/${arms.length} arms)`);
  return 0;
}

function main() {
  const sourcePath = path.join(BASE_DIR, "en.json");
  const sourceJson = JSON.parse(fs.readFileSync(sourcePath, "utf-8"));
  const sourceKeys = flattenKeys(sourceJson);

  let hasError = false;

  for (const locale of LOCALES) {
    const localePath = path.join(BASE_DIR, `${locale}.json`);
    const localeJson = JSON.parse(fs.readFileSync(localePath, "utf-8"));
    const localeKeys = flattenKeys(localeJson);

    if (locale !== "en") {
      const missing = sourceKeys.filter((k) => !localeKeys.includes(k));
      const extra = localeKeys.filter((k) => !sourceKeys.includes(k));

      if (missing.length > 0) {
        console.error(`\n[${locale}] Missing keys (${missing.length}):`);
        for (const key of missing) {
          console.error(`  - ${key}`);
        }
        hasError = true;
      }

      if (extra.length > 0) {
        console.error(`\n[${locale}] Extra keys not in source (${extra.length}):`);
        for (const key of extra) {
          console.error(`  - ${key}`);
        }
        hasError = true;
      }
    }

    const empty = findEmptyValues(localeJson);
    if (empty.length > 0) {
      console.error(`\n[${locale}] Empty-string values (${empty.length}):`);
      for (const key of empty) {
        console.error(`  - ${key}`);
      }
      hasError = true;
    }
  }

  if (hasError) {
    console.error("\nWidget i18n check FAILED. Fix missing/extra keys or empty values to keep parity.\n");
    process.exit(1);
  }
  console.log("Widget i18n check PASSED. All 8 locales are in parity with non-empty values.");

  // ---- Inverse report (Phase 180 PUB-05): defined-but-never-used keys ----
  // WARNING-ONLY (always exit 0). Deletion churn (8-locale parity) is out of
  // scope; template-literal t(`ns.${x}`) prefixes mark keys under them as
  // dynamically used — verify by hand before deleting reported keys.
  const SRC = path.join(__dirname, "..", "src");
  const used = new Set();
  const prefixes = new Set();
  (function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "__tests__") continue;
        walk(full);
      } else if (entry.isFile() && /\.[jt]sx?$/.test(entry.name)) {
        const code = stripComments(fs.readFileSync(full, "utf-8"));
        const found = collectUsedKeys(code);
        for (const prefix of found.prefixes) prefixes.add(prefix);
        for (const key of found.used) used.add(key);
      }
    }
  })(SRC);
  const unused = sourceKeys.filter((k) => {
    if (used.has(k)) return false;
    for (const p of prefixes) if (k.startsWith(p)) return false;
    return true;
  });
  console.log(
    `i18n inverse report: ${unused.length} defined-but-never-used en key(s) (warning-only — cleanup candidates, NOT deleted here).`
  );
  if (process.env.I18N_UNUSED_VERBOSE === "1") {
    for (const k of unused) console.log(`  - ${k}`);
  }
  process.exit(0);
}

if (process.argv.includes("--self-test")) {
  process.exit(runSelfTest());
}
main();
