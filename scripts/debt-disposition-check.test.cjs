#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/debt-disposition-check.test.cjs — self-test for the Phase 266
 * disposition gate. Zero dependencies (`node:assert`), auto-discovered by
 * `scripts/run-script-selftests.cjs`.
 */

const assert = require('node:assert');
const { validateDisposition } = require('./debt-disposition-check.cjs');

const COMPLIANT = `---
open: 0
total: 2
---

| Finding | Severity | Disposition | Source |
|---------|----------|-------------|--------|
| WR-01 | warning | fixed | 2026-12-13 — closed by a test |
| IN-01 | info | fixed | 2026-12-13 — closed by a test |
`;

const ONE_OPEN = `---
open: 1
total: 1
---

| Finding | Severity | Disposition | Source |
|---------|----------|-------------|--------|
| FR-01 | warning | open | pending triage |
`;

const COUNTER_MISMATCH = `---
open: 0
total: 2
---

| Finding | Severity | Disposition | Source |
|---------|----------|-------------|--------|
| WR-01 | warning | fixed | 2026-12-13 — ok |
| WR-02 | warning | open | pending triage |
`;

const MISSING_DATE = `---
open: 0
total: 1
---

| Finding | Severity | Disposition | Source |
|---------|----------|-------------|--------|
| WR-01 | warning | fixed | closed without a date |
`;

// A pre-existing fixed row (CR-*) is exempt from the date requirement but
// still needs a non-empty source note.
const CR_EXEMPT = `---
open: 0
total: 1
---

| Finding | Severity | Disposition | Source |
|---------|----------|-------------|--------|
| CR-01 | critical | fixed | commit 6392eec80 — fixed before the gate |
`;

function run() {
  let passed = 0;

  const ok = validateDisposition(COMPLIANT);
  assert.deepStrictEqual(ok.errors, [], 'compliant fixture must have no errors');
  assert.strictEqual(ok.ok, true);
  passed += 1;

  const open = validateDisposition(ONE_OPEN);
  assert.strictEqual(open.ok, false);
  assert.ok(
    open.errors.some((e) => e.includes('FR-01') && e.includes('open')),
    'an open row must fail',
  );
  passed += 1;

  const mismatch = validateDisposition(COUNTER_MISMATCH);
  assert.strictEqual(mismatch.ok, false);
  assert.ok(
    mismatch.errors.some((e) => e.includes('open=0') && e.includes('1 open')),
    'a counter mismatch must fail',
  );
  passed += 1;

  const noDate = validateDisposition(MISSING_DATE);
  assert.strictEqual(noDate.ok, false);
  assert.ok(
    noDate.errors.some((e) => e.includes('dated source note')),
    'a non-open row without a date must fail',
  );
  passed += 1;

  const crExempt = validateDisposition(CR_EXEMPT);
  assert.deepStrictEqual(
    crExempt.errors,
    [],
    'a pre-existing CR-* fixed row is exempt from the date requirement',
  );
  passed += 1;

  console.log(`✓ debt-disposition-check self-test: ${passed} assertions groups passed`);
}

run();
