// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Global declarations only — no imports: this file must stay a global script
// so `__APP_VERSION__` is visible to every module without an import.

declare const __APP_VERSION__: string;
declare const __SOURCE_CODE_URL__: string;
declare const __SEARXNG_DOCS_URL__: string;

interface Window {
  __APP_VERSION__?: string;
}
