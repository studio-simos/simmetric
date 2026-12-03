// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// ===== @simmetric-chat/shared =====
// Shared kernel for types, schemas, and constants.
// Used by both server and collector to ensure validation consistency.

// Types
export * from "./types";

// Schemas
export * from "./schemas";

// quick 260930-l4q (connectors EE move): the PlatformAdapter contract lives
// here (AGPL side) — both the community orchestration and the enterprise
// connectors module consume these types across the package boundary.
export * from "./connectors/platformAdapter";

// Constants
export * from "./constants/index";

// Phase 192 (DLP) — entity-class vocabulary is a constant consumed by
// server/frontend; re-exported explicitly so the class list has exactly one
// canonical entry point alongside the schemas barrel.
export { DLP_ENTITY_CLASSES } from "./schemas/dlpDocumentScan.schema";
export type { DlpEntityClass } from "./schemas/dlpDocumentScan.schema";

// Utils
export * from "./utils/fileName";
export * from "./utils/naming";
// Phase 221 (PRIVLOG-01): the privacy-ledger destination classifier (pure,
// no DNS) — isLocalDestination.
export * from "./utils/localDestination";

// Config loaders (Node-consumers only — server/collector/widget; the browser
// bundle must never value-import this symbol or node:fs enters the graph:
// packages/shared/src/__tests__/loadEnv.test.ts browser-barrel guard pins it)
export { loadRootEnv, findRepoRoot, resolveRootEnvPath } from "./config/loadEnv";
export type { RootEnvResult } from "./config/loadEnv";

