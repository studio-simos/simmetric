// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Type declarations for `airgap-check.mjs`.
 *
 * `allowJs` is off, so TypeScript resolves this `.d.mts` next to the `.mjs`
 * module when the vitest suite imports `../../scripts/airgap-check.mjs`.
 */

export interface AirgapHit {
  /** Package-relative path of the offending file. */
  file: string;
  /** 1-based line number. */
  line: number;
  /** Which loading construct matched (`css-import`, `css-url`, `attr-*`). */
  pattern: string;
  /** Trimmed, length-capped source line. */
  text: string;
}

export interface AirgapScanResult {
  hits: AirgapHit[];
  /** Number of textual, non-test files actually read. */
  scanned: number;
}

export function findRemoteResources(relPath: string, content: string): AirgapHit[];

export function scan(packageRoot: string): AirgapScanResult;
