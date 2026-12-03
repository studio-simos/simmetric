#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Plural-aware i18n gate (Phase 238 WS-05 → Phase 239 GATE-03 / D-04).
 *
 * Three rules, all derived at runtime from the shipped catalogues and from
 * `Intl.PluralRules` (never from a hand-copied CLDR table):
 *   1. base-key parity — every English base key (`_(zero|one|two|few|many|other)`
 *      stripped) exists in all eight locales, and no locale invents a base;
 *      plain (non-plural) English keys must still exist verbatim;
 *   2. plural validity — every form the English source defines exists in each
 *      locale, and every extra locale form is a category `Intl.PluralRules`
 *      reports for that locale;
 *   3. usage — every literal `t("…")` / `i18n.t("…")` call resolves against an
 *      English key (or a plural family), and every template prefix matches at
 *      least one key or base. Calls with a safe fallback (`t(key, "text")` or
 *      `t(key, { defaultValue })`) are skipped; fully dynamic calls are counted
 *      and printed, not failed.
 *
 * The TypeScript compiler (already a devDependency) parses the production
 * sources, so strings, comments, JSX and template expressions need no custom
 * lexer.
 *
 * `--self-test` runs five in-memory negative fixtures (missing base, missing
 * plural form, invalid locale form, unresolved literal, unresolved template
 * prefix) plus a positive control, without reading the real tree: a detector
 * that cannot fail is a false green. `pnpm i18n:check` runs it before the gate.
 */

import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import process from "node:process";
import ts from "typescript";

const LOCALES = ["en", "it", "de", "es", "fr", "pt", "ru", "zh"];
const FRONTEND_DIR = join(import.meta.dirname, "..");
const LOCALES_DIR = join(FRONTEND_DIR, "src", "i18n", "locales");
const SOURCES_DIR = join(FRONTEND_DIR, "src");
const TEST_DIR = join(SOURCES_DIR, "test");
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const PLURAL_CATEGORIES = new Set(["zero", "one", "two", "few", "many", "other"]);

function load(locale) {
  const file = join(LOCALES_DIR, `${locale}.json`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`cannot read locale catalogue ${file}: ${error.message}`, { cause: error });
  }
}

const baseKey = (key) => key.replace(PLURAL_SUFFIX, "");

/** Categories `Intl.PluralRules` reports for a locale (the only source of truth). */
function pluralCategories(locale) {
  return new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
}

/** The plural categories actually present for `base` in a flat catalogue. */
function pluralForms(catalogue, base) {
  const forms = new Set();
  for (const key of Object.keys(catalogue)) {
    if (baseKey(key) !== base) continue;
    const match = PLURAL_SUFFIX.exec(key);
    if (match) forms.add(match[1]);
  }
  return forms;
}

/**
 * Pure catalogue analysis — shared by the gate and the self-test.
 * Returns `{ failures, englishBaseCount, pluralFamilyCount }`.
 */
function analyseCatalogues(catalogues) {
  const failures = [];
  const english = catalogues.en;
  const englishKeys = Object.keys(english);
  const englishBases = new Set(englishKeys.map(baseKey));

  for (const locale of LOCALES) {
    const catalogue = catalogues[locale];

    if (!catalogue || typeof catalogue !== "object" || Array.isArray(catalogue)) {
      failures.push(`${locale}: catalogue is not a flat JSON object`);
      continue;
    }

    const localeBases = new Set(Object.keys(catalogue).map(baseKey));
    for (const base of englishBases) {
      if (!localeBases.has(base)) failures.push(`${locale}: missing base key "${base}"`);
    }
    for (const base of localeBases) {
      if (!englishBases.has(base)) failures.push(`${locale}: unexpected base key "${base}"`);
    }

    // Plain keys must exist verbatim; plural keys are covered by the form rule.
    for (const key of englishKeys) {
      if (PLURAL_SUFFIX.test(key)) continue;
      if (!(key in catalogue)) failures.push(`${locale}: missing key "${key}"`);
    }
  }

  const pluralFamilies = new Set(
    englishKeys.filter((key) => PLURAL_SUFFIX.test(key)).map(baseKey),
  );

  for (const base of pluralFamilies) {
    const requiredForms = pluralForms(english, base);
    for (const locale of LOCALES) {
      const catalogue = catalogues[locale];
      if (!catalogue) continue;
      const presentForms = pluralForms(catalogue, base);
      const allowedExtra = new Set(pluralCategories(locale));
      for (const form of requiredForms) {
        if (!presentForms.has(form)) {
          failures.push(`${locale}: missing plural form "${base}_${form}"`);
        }
      }
      for (const form of presentForms) {
        if (!PLURAL_CATEGORIES.has(form)) {
          failures.push(`${locale}: invalid plural suffix "${base}_${form}"`);
        } else if (!requiredForms.has(form) && !allowedExtra.has(form)) {
          failures.push(`${locale}: plural form "${base}_${form}" is not valid for ${locale}`);
        }
      }
    }
  }

  return {
    failures,
    englishBaseCount: englishBases.size,
    pluralFamilyCount: pluralFamilies.size,
  };
}

/** True when a literal call resolves to a verbatim key or a plural family. */
function literalResolves(key, englishKeys) {
  return (
    englishKeys.has(key) ||
    englishKeys.has(`${key}_one`) ||
    englishKeys.has(`${key}_other`)
  );
}

/** True when a template prefix matches at least one key or base key. */
function prefixResolves(prefix, englishKeys, englishBases) {
  if (prefix === "") return true;
  for (const key of englishKeys) if (key.startsWith(prefix)) return true;
  for (const base of englishBases) if (base.startsWith(prefix)) return true;
  return false;
}

/**
 * Extract `t()` / `i18n.t()` usages from one source file.
 * Returns `{ file, literal: string[], template: string[], dynamic: string[] }`.
 */
function extractUsage(sourceText, fileName = "fixture.tsx") {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const usage = { file: fileName, literal: [], template: [], dynamic: [] };

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const isT = ts.isIdentifier(expression) && expression.text === "t";
      const isI18nT =
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "t" &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === "i18n";

      if (isT || isI18nT) {
        const second = node.arguments[1];
        let safeFallback = false;
        if (second) {
          if (ts.isStringLiteralLike(second)) {
            safeFallback = true;
          } else if (ts.isObjectLiteralExpression(second)) {
            safeFallback = second.properties.some(
              (property) =>
                property.name &&
                ts.isIdentifier(property.name) &&
                property.name.text === "defaultValue",
            );
          }
        }

        const first = node.arguments[0];
        if (!safeFallback) {
          if (first && ts.isStringLiteralLike(first)) {
            usage.literal.push(first.text);
          } else if (first && ts.isTemplateExpression(first)) {
            usage.template.push(first.head.text);
          } else {
            usage.dynamic.push(node.getText(sourceFile));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return usage;
}

/**
 * Pure usage analysis — shared by the gate and the self-test.
 * Returns `{ failures, totals }` where totals counts each classification.
 */
function analyseUsage(usages, englishCatalogue) {
  const failures = [];
  const englishKeys = new Set(Object.keys(englishCatalogue));
  const englishBases = new Set([...englishKeys].map(baseKey));
  const totals = { literal: 0, template: 0, dynamic: 0 };

  for (const usage of usages) {
    totals.literal += usage.literal.length;
    totals.template += usage.template.length;
    totals.dynamic += usage.dynamic.length;

    for (const key of usage.literal) {
      if (!literalResolves(key, englishKeys)) {
        failures.push(`${usage.file}: unresolved translation key "${key}"`);
      }
    }
    for (const prefix of usage.template) {
      if (!prefixResolves(prefix, englishKeys, englishBases)) {
        failures.push(`${usage.file}: unresolved template prefix "${prefix}"`);
      }
    }
  }

  return { failures, totals };
}

/** Recursively collect production TypeScript sources under `src/**`. */
function collectSources(dir = SOURCES_DIR) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === TEST_DIR) continue;
      files.push(...collectSources(full));
      continue;
    }
    if (!entry.isFile()) continue;
    if (!full.endsWith(".ts") && !full.endsWith(".tsx")) continue;
    if (full.endsWith(".d.ts")) continue;
    if (/\.(test|spec)\.[^.]+$/.test(basename(full))) continue;
    files.push(full);
  }
  return files;
}

/**
 * Run the five negative arms (plus a positive control) entirely in memory.
 * Returns the list of arms that were NOT detected.
 */
function runSelfTest() {
  const positive = { "app.title": "Title", "items_one": "one", "items_other": "other" };
  const build = (mutate = () => {}) => {
    const catalogues = Object.fromEntries(
      LOCALES.map((locale) => [locale, { ...positive }]),
    );
    mutate(catalogues);
    return catalogues;
  };

  const arms = [];

  // (a) a base key missing from one locale
  {
    const { failures } = analyseCatalogues(build((c) => delete c.de["app.title"]));
    arms.push({ id: "missing-base-key", caught: failures.some((f) => f.includes("missing base key")) });
  }

  // (b) an English plural form missing from one locale
  {
    const { failures } = analyseCatalogues(build((c) => delete c.de["items_one"]));
    arms.push({ id: "missing-plural-form", caught: failures.some((f) => f.includes("missing plural form")) });
  }

  // (c) an extra form that is not a valid Intl category for the locale
  {
    const { failures } = analyseCatalogues(build((c) => (c.de["items_few"] = "few")));
    arms.push({ id: "invalid-locale-form", caught: failures.some((f) => f.includes("not valid for de")) });
  }

  // (d) a literal key that does not exist
  {
    const usage = extractUsage('const rendered = t("nonexistent.key");', "fixture.tsx");
    const { failures } = analyseUsage([usage], positive);
    arms.push({ id: "unresolved-literal", caught: failures.some((f) => f.includes("unresolved translation key")) });
  }

  // (e) a template prefix with no matching key or base
  {
    const usage = extractUsage(
      "const rendered = (name: string) => t(`nope.${name}`);",
      "fixture.tsx",
    );
    const { failures } = analyseUsage([usage], positive);
    arms.push({ id: "unresolved-template-prefix", caught: failures.some((f) => f.includes("unresolved template prefix")) });
  }

  // positive control: a valid tree and a valid usage must produce no failure
  {
    const catalogueFailures = analyseCatalogues(build()).failures;
    const usageFailures = analyseUsage(
      [extractUsage('const a = t("app.title"); const b = t(`items_${a}`);', "fixture.tsx")],
      positive,
    ).failures;
    arms.push({
      id: "positive-control",
      caught: catalogueFailures.length === 0 && usageFailures.length === 0,
    });
  }

  return arms;
}

function selfTestMain() {
  const arms = runSelfTest();
  const missed = arms.filter((arm) => !arm.caught);
  if (missed.length > 0) {
    for (const arm of missed) console.error(`SELF_TEST_FAILED: arm "${arm.id}" was not detected`);
    console.error(`SELF_TEST_FAILED (${missed.length}/${arms.length} arms missed)`);
    return 1;
  }
  console.log(`SELF_TEST_OK (${arms.length}/${arms.length} arms behaved as expected)`);
  return 0;
}

function main() {
  const catalogues = Object.fromEntries(LOCALES.map((locale) => [locale, load(locale)]));
  const catalogueResult = analyseCatalogues(catalogues);
  const failures = [...catalogueResult.failures];

  const sources = collectSources();
  const usages = sources.map((file) =>
    extractUsage(readFileSync(file, "utf8"), relative(FRONTEND_DIR, file)),
  );
  const usageResult = analyseUsage(usages, catalogues.en);
  failures.push(...usageResult.failures);

  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    console.error(`i18n:check FAILED (${failures.length} violation${failures.length === 1 ? "" : "s"})`);
    return 1;
  }

  const totals = usageResult.totals;
  console.log(
    `i18n:check OK (${catalogueResult.englishBaseCount} base keys × ${LOCALES.length} locales, ` +
      `${catalogueResult.pluralFamilyCount} plural families, ${totals.literal} literal, ` +
      `${totals.template} template, ${totals.dynamic} dynamic, 0 missing)`,
  );
  return 0;
}

process.exitCode = process.argv.includes("--self-test") ? selfTestMain() : main();
