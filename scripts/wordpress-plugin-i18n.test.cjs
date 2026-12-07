#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/wordpress-plugin-i18n.test.cjs — catalogo `.pot` contro il sorgente.
 *
 * This file is a REPO script (AGPL-3.0-or-later); the plugin it inspects is
 * GPL-2.0-or-later and deliberately carries no AGPL identifier. Plain Node
 * script (no framework): `node --test` runs it as one test file.
 *
 * Contract pinned here (Phase 261, WP-05, D-15):
 *   - every literal passed to a gettext function in PHP/JS is a `msgid` in
 *     `languages/simmetric-chat.pot`;
 *   - a translation call never takes a non-literal argument and never a text
 *     domain other than `simmetric-chat`;
 *   - no `.po`/`.mo` ships with the plugin;
 *   - the main PHP header declares `Domain Path: /languages` and the POT header
 *     declares `X-Domain: simmetric-chat`.
 *
 * The extractor covers the gettext family actually used by the plugin, both the
 * returning (`__`, `esc_html__`, `esc_attr__`, `_x`) and the echoing forms
 * (`_e`, `esc_html_e`, `esc_attr_e`, `_ex`): a string that only appears inside
 * an echo helper is still a translatable string WordPress expects in the POT.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PLUGIN_DIR = path.join(__dirname, '..', 'wordpress-plugin');
const POT_PATH = path.join(PLUGIN_DIR, 'languages', 'simmetric-chat.pot');

// ── helpers ─────────────────────────────────────────────────────────────────

/** Remove whole comments so prose can neither satisfy nor trip the scan. */
function stripComments(text) {
  const withoutBlocks = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlocks
    .split('\n')
    .filter((line) => !/^\s*(\*|\/\/|#)/.test(line))
    .join('\n');
}

/** Every file under `dir`, as POSIX relative paths, sorted. */
function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        out.push(path.relative(dir, abs).split(path.sep).join('/'));
      }
    }
  };
  walk(dir);
  return out.sort();
}

// Gettext functions used by the plugin. Longer names first so the single-call
// regex cannot match `__` inside `esc_html__`.
const GETTEXT_FUNCS = [
  'esc_html__',
  'esc_html_e',
  'esc_attr__',
  'esc_attr_e',
  '__',
  '_e',
  '_x',
  '_ex',
];
const GETTEXT_CALL = new RegExp(
  `\\b(${GETTEXT_FUNCS.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s*\\(`,
  'g'
);

/**
 * Read a PHP/JS string literal starting at `start` (`'` or `"`).
 * Returns `{ value, end }`, or null when the argument is not a literal.
 * Single quotes honour only `\\` and `\'` (PHP rules, also safe for JS here);
 * double quotes additionally honour `\n`, `\t`, `\r` and `\$`.
 */
function readQuoted(source, start) {
  const quote = source[start];
  if (quote !== "'" && quote !== '"') return null;

  let value = '';
  let i = start + 1;
  while (i < source.length) {
    const char = source[i];
    if (char === '\\') {
      const next = source[i + 1];
      if (next === '\\') { value += '\\'; i += 2; continue; }
      if (next === quote) { value += quote; i += 2; continue; }
      if (quote === '"' && next === 'n') { value += '\n'; i += 2; continue; }
      if (quote === '"' && next === 't') { value += '\t'; i += 2; continue; }
      if (quote === '"' && next === 'r') { value += '\r'; i += 2; continue; }
      if (quote === '"' && next === '$') { value += '$'; i += 2; continue; }
      value += char + (next === undefined ? '' : next);
      i += 2;
      continue;
    }
    if (char === quote) return { value, end: i + 1 };
    value += char;
    i += 1;
  }
  return null;
}

function skipWhitespace(source, index) {
  let i = index;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  return i;
}

/** Parse the argument list of a gettext call. Non-literal args become `<expr>`. */
function parseCall(source, openParen) {
  const args = [];
  let i = openParen + 1;
  while (i < source.length) {
    i = skipWhitespace(source, i);
    const literal = readQuoted(source, i);
    if (literal) {
      args.push({ kind: 'string', value: literal.value });
      i = literal.end;
    } else {
      let depth = 0;
      const from = i;
      while (i < source.length) {
        const char = source[i];
        if (char === '(' || char === '[') depth += 1;
        else if (char === ')') { if (depth === 0) break; depth -= 1; }
        else if (char === ']') depth -= 1;
        else if (char === ',' && depth === 0) break;
        i += 1;
      }
      args.push({ kind: 'expr', value: source.slice(from, i).trim() });
    }
    i = skipWhitespace(source, i);
    if (source[i] === ',') { i += 1; continue; }
    if (source[i] === ')') return { args };
    break;
  }
  return { args };
}

/** The text-domain argument position for each function. */
function domainIndex(func) {
  if (func === '_x' || func === '_ex') return 2;
  return 1;
}

/**
 * Extract every gettext call from a plugin tree.
 * @returns {Array<{file:string,line:number,func:string,args:Array}>}
 */
function extractTranslations(dir = PLUGIN_DIR) {
  const records = [];
  for (const rel of listFiles(dir)) {
    if (!/\.(php|js)$/.test(rel)) continue;
    const source = stripComments(fs.readFileSync(path.join(dir, rel), 'utf8'));
    GETTEXT_CALL.lastIndex = 0;
    let match;
    while ((match = GETTEXT_CALL.exec(source)) !== null) {
      const line = source.slice(0, match.index).split('\n').length;
      const { args } = parseCall(source, match.index + match[0].length - 1);
      records.push({ file: rel, line, func: match[1], args });
    }
  }
  return records;
}

/** Decode a POT quoted string (`\"`, `\\`, `\n`, `\t`, `\r`). */
function decodePotString(escaped) {
  return escaped.replace(/\\(["\\ntr])/g, (whole, code) => {
    switch (code) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      default: return code;
    }
  });
}

/** The msgid set of a POT file, header's empty msgid excluded. */
function potMsgids(potText) {
  const ids = new Set();
  const re = /^msgid "((?:[^"\\]|\\.)*)"$/gm;
  let match;
  while ((match = re.exec(potText)) !== null) {
    if (match[1] !== '') ids.add(decodePotString(match[1]));
  }
  return ids;
}

/** Calls whose first argument is not a literal. */
function findNonLiteralArguments(records) {
  return records.filter((record) => !record.args[0] || record.args[0].kind !== 'string');
}

/** Calls whose text domain is missing, non-literal or not `simmetric-chat`. */
function findForeignTextDomain(records) {
  return records.filter((record) => {
    const domain = record.args[domainIndex(record.func)];
    return !domain || domain.kind !== 'string' || domain.value !== 'simmetric-chat';
  });
}

/** Literals that have no `msgid` in the POT. */
function findUncatalogued(records, msgids) {
  return records.filter((record) => {
    const literal = record.args[0];
    return literal && literal.kind === 'string' && !msgids.has(literal.value);
  });
}

// ── real tree ───────────────────────────────────────────────────────────────

const potText = fs.readFileSync(POT_PATH, 'utf8');
const records = extractTranslations(PLUGIN_DIR);

assert.ok(records.length >= 35, `expected at least 35 gettext calls, found ${records.length}`);

// The POT header is the single text domain and the project version.
assert.match(
  potText,
  /^"X-Domain: simmetric-chat\\n"$/m,
  'the POT header must declare X-Domain: simmetric-chat'
);
assert.match(
  potText,
  /^"Project-Id-Version: Simmetric Chat 1\.0\.0\\n"$/m,
  'the POT header must declare the project version'
);
assert.match(
  potText,
  /^"Content-Type: text\/plain; charset=UTF-8\\n"$/m,
  'the POT header must declare UTF-8'
);

// The main PHP header points WordPress at the catalog directory.
const mainPhp = fs.readFileSync(path.join(PLUGIN_DIR, 'simmetric-chat.php'), 'utf8');
assert.match(
  mainPhp,
  /^\s*\*\s*Domain Path:\s+\/languages\s*$/m,
  'the plugin header must declare Domain Path: /languages'
);

// Every literal is catalogued, every call has the one text domain and a
// literal first argument.
const nonLiteral = findNonLiteralArguments(records);
assert.deepStrictEqual(
  nonLiteral,
  [],
  `gettext calls must take literal strings: ${JSON.stringify(nonLiteral)}`
);

const foreignDomain = findForeignTextDomain(records);
assert.deepStrictEqual(
  foreignDomain,
  [],
  `gettext calls must use the simmetric-chat domain: ${JSON.stringify(foreignDomain)}`
);

const msgids = potMsgids(potText);
const uncatalogued = findUncatalogued(records, msgids);
assert.deepStrictEqual(
  uncatalogued.map((record) => `${record.file}:${record.line} ${record.args[0].value}`),
  [],
  'every translatable literal must be a msgid in languages/simmetric-chat.pot'
);

// No compiled translation ships: GlotPress owns the .po/.mo files (D-15).
const compiled = listFiles(PLUGIN_DIR).filter((rel) => /\.(po|mo)$/i.test(rel));
assert.deepStrictEqual(compiled, [], 'the plugin must not ship .po or .mo files');

// ── negative fixtures: every detector must be able to fail ────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-i18n-'));
try {
  fs.writeFileSync(
    path.join(tmp, 'sample.php'),
    [
      "<?php",
      "defined( 'ABSPATH' ) || exit;",
      "__( 'Uncatalogued fixture string', 'simmetric-chat' );",
      "__( 'Foreign domain string', 'other-domain' );",
      "__( $dynamic, 'simmetric-chat' );",
      "esc_html_e( 'Catalogued fixture string', 'simmetric-chat' );",
      '',
    ].join('\n')
  );

  const fixturePot = [
    'msgid ""',
    'msgstr ""',
    '"X-Domain: simmetric-chat\\n"',
    '',
    'msgid "Catalogued fixture string"',
    'msgstr ""',
    '',
    'msgid "Foreign domain string"',
    'msgstr ""',
    '',
  ].join('\n');
  const fixtureRecords = extractTranslations(tmp);
  const fixtureMsgids = potMsgids(fixturePot);

  assert.strictEqual(fixtureRecords.length, 4, 'the fixture must expose all four calls');

  const fixtureUncatalogued = findUncatalogued(fixtureRecords, fixtureMsgids);
  assert.strictEqual(fixtureUncatalogued.length, 1, 'exactly one fixture literal is uncatalogued');
  assert.strictEqual(
    fixtureUncatalogued[0].args[0].value,
    'Uncatalogued fixture string',
    'the uncatalogued detector reports the missing literal by value'
  );

  const fixtureForeign = findForeignTextDomain(fixtureRecords);
  assert.strictEqual(fixtureForeign.length, 1, 'exactly one fixture call uses a foreign domain');
  assert.strictEqual(
    fixtureForeign[0].args[1].value,
    'other-domain',
    'the foreign-domain detector reports the offending domain'
  );

  const fixtureNonLiteral = findNonLiteralArguments(fixtureRecords);
  assert.strictEqual(fixtureNonLiteral.length, 1, 'exactly one fixture call has a non-literal argument');
  assert.strictEqual(
    fixtureNonLiteral[0].args[0].value,
    '$dynamic',
    'the non-literal detector reports the offending expression'
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

module.exports = {
  extractTranslations,
  potMsgids,
  findUncatalogued,
  findForeignTextDomain,
  findNonLiteralArguments,
  stripComments,
};

console.log('Self-Check: PASSED');
