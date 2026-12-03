#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/check-doc-links.cjs (run by run-script-selftests.cjs).
 * Synthetic sets only: no dependency on the live tree.
 */

const assert = require('node:assert');
const { findBrokenLinks, maskCode, isPublishedDoc, buildDirectorySet } = require('./check-doc-links.cjs');

const published = new Set(['README.md', 'docs/README.md', 'docs/good.md', 'assets/logo.png']);
const dirs = buildDirectorySet(published);

function check(rel, content) {
  return findBrokenLinks({ rel, content, published, dirs });
}

// 1. A link to a published file resolves (relative to the doc).
assert.deepStrictEqual(check('docs/good.md', '[home](../README.md)'), []);

// 2. A link to a directory resolves.
assert.deepStrictEqual(check('docs/good.md', '[docs](./)'), []);

// 3. A link to a missing file is reported with the right line number.
const broken = check('docs/good.md', 'line one\nline two [x](./missing.md)');
assert.strictEqual(broken.length, 1);
assert.strictEqual(broken[0].file, 'docs/good.md');
assert.strictEqual(broken[0].line, 2);
assert.strictEqual(broken[0].target, './missing.md');

// 4. A link to a file that exists in the dev tree but is NOT published is
//    broken (the class of bug this gate exists for).
assert.strictEqual(check('docs/good.md', '[private](../.planning/STATE.md)').length, 1);

// 5. External URLs, protocol-relative URLs and pure anchors are ignored.
assert.deepStrictEqual(check('docs/good.md', '[web](https://example.com)\n[rel](//cdn.example.com/x)'), []);
assert.deepStrictEqual(check('docs/good.md', '[section](#local-anchor)'), []);

// 6. Inline code spans and fenced blocks do not produce false positives.
assert.deepStrictEqual(check('docs/good.md', '`[example](./missing.md)`'), []);
assert.deepStrictEqual(check('docs/good.md', '```\n[example](./missing.md)\n```'), []);

// 7. Reference definitions are checked too.
assert.strictEqual(check('docs/good.md', '[ref]: ./missing.md').length, 1);
assert.deepStrictEqual(check('docs/good.md', '[ref]: ../README.md'), []);

// 8. Anchors/query strings are stripped before resolution.
assert.deepStrictEqual(check('docs/good.md', '[readme](../README.md#install)'), []);
assert.deepStrictEqual(check('docs/good.md', '[readme](../README.md?x=1)'), []);

// 9. Publication filter: excluded zones are never part of the scan set.
assert.strictEqual(isPublishedDoc('docs/good.md'), true);
assert.strictEqual(isPublishedDoc('docs/good.txt'), false);
assert.strictEqual(isPublishedDoc('.planning/STATE.md'), false);

// 10. maskCode preserves length and newlines (line numbers stay aligned).
const masked = maskCode('a `[x](./y)`\n```\nz\n```');
assert.strictEqual(masked.length, 'a `[x](./y)`\n```\nz\n```'.length);
assert.strictEqual(masked.split('\n').length, 4);

console.log('✓ check-doc-links self-test: 10 cases passed');
