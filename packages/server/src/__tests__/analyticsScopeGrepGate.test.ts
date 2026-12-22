// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 214 (VIS-04/05, D-04) — analytics aggregate scope grep-gate (SC-3):
// enforces the "no aggregate without the visibleSet arm" property across the
// analytics surfaces. The per-user visibleSet does NOT ride scopedPrisma's
// AND-merge (that extension is org-level only; WidgetEvent carries no org
// column at all) — so EVERY read aggregate on WorkspaceTokenUsage or
// WidgetEvent in these files must carry the explicit `userId:{in:...}` /
// `widgetId:{in:...}` arm, proven by a `// visibleSet:` marker comment
// within a small backward window.
//
// Mirrors ssrfProbeGrepGate.test.ts (Phase 154, CSW-08) which mirrors
// wikiGraphCleanRoomGrep.test.ts (D-06). Same @ts-nocheck + fs/path shape.
// The findUnique-gate lineage: 185/Plan 02 (the PK-keyed escape hatch is
// documented; the route-level grep-gate forces the assertion at the site).
//
// Reusability contract (214 CONTEXT D-04 — costly/reversible): this gate is
// THE mechanism Phase 215 (documenti/wiki/chat/progetti scoping) extends —
// extend FILE_PATHS + the model list there; NEVER weaken the marker rule or
// the inventory pins. An aggregate added without its marker fails CI
// (T-214-11); removing a marker from a live site fails CI (T-214-06b).
//
// The gate has three parts:
//   Part A — inventory drift: the expected aggregate call-site counts per
//            file (analytics.ts 3 = 2 findMany + 1 groupBy — debug
//            2026-11-18 moved the /tokens and /cost aggregates to
//            services/tokenUsageAggregationService.$queryRaw, pinned by its
//            own SQL-scoping tests instead of this delegate-op scanner;
//            widgetAnalyticsService.ts 3 findMany + 1 count; widgets.ts 0 —
//            the routes delegate to the service; an inline aggregate in a
//            routes file fails the gate).
//   Part B — the scanner: every aggregate match on the two gated models
//            requires `// visibleSet:` within the 3 preceding non-blank
//            lines, OR the documented `// scope-gate: allow` opt-out with a
//            justification. Exactly ONE allow site exists
//            (recordWidgetEvent's write-path session-count sync — a
//            server-derived-keyed write path, NOT an analytics read).
//   Part C — self-test: synthetic source strings prove the scanner flags a
//            naked aggregate, passes a marked one, passes the allow-marked
//            opt-out, and ignores non-gated ops/models (create/update,
//            prisma.user.findUnique).
//
// Opt-out escape hatch: a line carrying `// scope-gate: allow` within the
// backward window is skipped — last-resort fallback for a documented edge
// case (justification REQUIRED on the same line). The current tree needs
// exactly one (recordWidgetEvent).

import fs from "fs";
import path from "path";
import { describe, it, expect } from "@jest/globals";

const SERVER_SRC = path.resolve(__dirname, "..");

const FILES = {
  analyticsRoutes: path.join(SERVER_SRC, "routes/analytics.ts"),
  widgetsRoutes: path.join(SERVER_SRC, "routes/widgets.ts"),
  widgetAnalyticsService: path.join(SERVER_SRC, "services/widgetAnalyticsService.ts"),
};

// ---------------------------------------------------------------------------
// Phase 215 (VIS-06, D-04) — the 215 extension this file's own reusability
// contract names. A SECOND scanner over the CONTENT models (the 215 call-site
// set): every `findFirst|findMany` on a gated content model in the 215 files
// must carry the `// visibleSet:` marker (the read participates in a scoped
// decision — an in-where creator-in-set arm or a post-fetch widened
// isCreatorInScope/creatorArm comparison) OR the documented
// `// scope-gate: allow` opt-out with a same-line justification (existence
// fetches inside widened resolvers, resolver-delegated reads, admin-terminal
// branches (D-06), create/dedup-time filters, post-dispatch refetches).
// findUnique stays EXCLUDED — the documented tenantScope escape hatch (the
// gate's lineage comment; 185/Plan 02): id-scoped routes assert explicitly.
// The original AGGREGATE_RE and its two models stay untouched for the 214
// surfaces — the 214 pins below are NEVER weakened.
// ---------------------------------------------------------------------------
const FILES_215 = {
  rbac: path.join(SERVER_SRC, "middleware/rbac.ts"),
  projectsRoutes: path.join(SERVER_SRC, "routes/projects.ts"),
  workspacesRoutes: path.join(SERVER_SRC, "routes/workspaces.ts"),
  documentsRoutes: path.join(SERVER_SRC, "routes/documents.ts"),
  uploadsRoutes: path.join(SERVER_SRC, "routes/uploads.ts"),
  mcpPinsRoutes: path.join(SERVER_SRC, "routes/mcpPins.ts"),
  archivesRoutes: path.join(SERVER_SRC, "routes/archives.ts"),
  archiveService: path.join(SERVER_SRC, "services/archiveService.ts"),
  archivePagesRoutes: path.join(SERVER_SRC, "routes/archivePages.ts"),
  wikiChatRoutes: path.join(SERVER_SRC, "routes/wikiChat.ts"),
  wikilinksRoutes: path.join(SERVER_SRC, "routes/wikilinks.ts"),
  archiveExportRoutes: path.join(SERVER_SRC, "routes/archiveExport.ts"),
  archiveImportRoutes: path.join(SERVER_SRC, "routes/archiveImport.ts"),
  archiveSearchRoutes: path.join(SERVER_SRC, "routes/archiveSearch.ts"),
  archiveIndexRoutes: path.join(SERVER_SRC, "routes/archiveIndex.ts"),
  archiveGraphRoutes: path.join(SERVER_SRC, "routes/archiveGraph.ts"),
  archiveConfigRoutes: path.join(SERVER_SRC, "routes/archiveConfig.ts"),
  archiveSchemaTemplatesRoutes: path.join(SERVER_SRC, "routes/archiveSchemaTemplates.ts"),
  archiveImportService: path.join(SERVER_SRC, "services/archiveImportService.ts"),
};

// Read ops on the SIX gated content models (workspace, project, archive,
// document, uploadDraft, wikiEditRun). findUnique intentionally EXCLUDED —
// the documented escape hatch per the gate's own lineage comment.
const CONTENT_RE =
  /\bprisma\.(workspace|project|archive|document|uploadDraft|wikiEditRun)\.(findFirst|findMany)\s*\(/g;

// Read aggregates on the two gated models. The ownership/visibleSet arm is
// REQUIRED at every one of these sites (SC-3: raw aggregates do not ride the
// per-user AND-merge of scopedPrisma).
const AGGREGATE_RE =
  /\bprisma\.(workspaceTokenUsage|widgetEvent)\.(findMany|groupBy|count|aggregate)\s*\(/g;

const MARKER = "// visibleSet:";
const OPT_OUT = "// scope-gate: allow";

/** Lines of `src` split; returns true when ANY of the `window` non-blank
 * lines strictly above `lineIdx` contains `needle`. */
function linesAboveContain(allLines: string[], lineIdx: number, needle: string, window = 3): boolean {
  let seen = 0;
  for (let i = lineIdx - 1; i >= 0 && seen < window; i--) {
    if (allLines[i].trim() === "") continue;
    seen++;
    if (allLines[i].includes(needle)) return true;
  }
  return false;
}

/** Scan one source string against `gateRe`; returns the unmarked call sites. */
function findViolations(source: string, gateRe: RegExp = AGGREGATE_RE): string[] {
  const lines = source.split("\n");
  const violations: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    gateRe.lastIndex = 0;
    if (gateRe.test(line)) {
      const marked = linesAboveContain(lines, i, MARKER);
      const allowed = linesAboveContain(lines, i, OPT_OUT);
      if (!marked && !allowed) {
        violations.push(`line ${i + 1}: ${line.trim()}`);
      }
    }
  }
  return violations;
}

/** All gated matches in one file (for the Part A inventory pins). */
function findMatches(source: string, gateRe: RegExp = AGGREGATE_RE): Array<{ line: number; text: string }> {
  const lines = source.split("\n");
  const out: Array<{ line: number; text: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    gateRe.lastIndex = 0;
    if (gateRe.test(lines[i])) out.push({ line: i + 1, text: lines[i].trim() });
  }
  return out;
}

function read(rel: keyof typeof FILES): string {
  return fs.readFileSync(FILES[rel], "utf8");
}

describe("analyticsScopeGrepGate — Part A: inventory drift (call-site counts are pinned)", () => {
  it("routes/analytics.ts has EXACTLY 3 gated aggregate sites (2 findMany + 1 groupBy)", () => {
    const matches = findMatches(fs.readFileSync(FILES.analyticsRoutes, "utf8"));
    expect(matches).toHaveLength(3);
    expect(matches.filter((m) => m.text.includes(".groupBy("))).toHaveLength(1);
  });

  it("services/widgetAnalyticsService.ts has EXACTLY 3 findMany + 1 count (the single allow site)", () => {
    const matches = findMatches(fs.readFileSync(FILES.widgetAnalyticsService, "utf8"));
    expect(matches).toHaveLength(4);
    expect(matches.filter((m) => m.text.includes(".findMany("))).toHaveLength(3);
    expect(matches.filter((m) => m.text.includes(".count("))).toHaveLength(1);
  });

  it("routes/widgets.ts has ZERO gated aggregate sites (routes delegate to the service — an inline aggregate fails the gate)", () => {
    const matches = findMatches(fs.readFileSync(FILES.widgetsRoutes, "utf8"));
    expect(matches).toHaveLength(0);
  });

  it("every gated site in the three files carries a marker or the documented opt-out (Part B over the live tree)", () => {
    for (const rel of Object.keys(FILES) as Array<keyof typeof FILES>) {
      const violations = findViolations(fs.readFileSync(FILES[rel], "utf8"));
      expect(`${rel}: ${JSON.stringify(violations)}`).toEqual(`${rel}: []`);
    }
  });
});

describe("analyticsScopeGrepGate — Part B: the single documented opt-out", () => {
  it("widgetAnalyticsService.ts carries exactly ONE scope-gate allow (recordWidgetEvent)", () => {
    const source = fs.readFileSync(FILES.widgetAnalyticsService, "utf8");
    expect(source.split(OPT_OUT).length - 1).toBe(1);
    expect(source).toMatch(/scope-gate: allow \(Phase 214 D-04 — write-path session-count sync/);
  });

  it("routes/analytics.ts carries NO opt-out (every site is properly marked)", () => {
    const source = fs.readFileSync(FILES.analyticsRoutes, "utf8");
    expect(source.includes(OPT_OUT)).toBe(false);
  });
});

describe("analyticsScopeGrepGate — Part C: scanner self-test (synthetic sources)", () => {
  it("flags a NAKED aggregate on a gated model", () => {
    const src = `
      const events = await prisma.widgetEvent.count({
        where: { sessionId: "s" },
      });
    `;
    expect(findViolations(src)).toHaveLength(1);
  });

  it("passes a properly MARKED findMany", () => {
    const src = `
      // visibleSet: widgetId in visible widgets (Phase 214 D-04 — grep-gate site)
      const events = await prisma.widgetEvent.findMany({ where });
    `;
    expect(findViolations(src)).toEqual([]);
  });

  it("passes the allow-marked count (documented opt-out)", () => {
    const src = `
      // scope-gate: allow (write-path sync — not an analytics read)
      const count = await prisma.widgetEvent.count({ where: { sessionId } });
    `;
    expect(findViolations(src)).toEqual([]);
  });

  it("ignores non-gated ops and other models (create/update/user.findUnique)", () => {
    const src = `
      const ev = await prisma.widgetEvent.create({ data });
      const u = await prisma.user.findUnique({ where: { id } });
      const w = await prisma.widget.findMany({ where: { createdBy: { in: ids } } });
    `;
    expect(findViolations(src)).toEqual([]);
  });

  it("a marker OLDER than the 3-line window does NOT satisfy the gate (distance pin)", () => {
    const src = `
      // visibleSet: widgetId in visible widgets (Phase 214 D-04 — grep-gate site)

      // an unrelated comment line
      // another one
      // yet another filler comment

      const events = await prisma.widgetEvent.findMany({ where });
    `;
    // marker is >3 non-blank lines above → violation
    expect(findViolations(src).length).toBe(1);
  });
});
// ===========================================================================
// Phase 215 (VIS-06, D-04) — the content-model extension. Part A-215: the
// per-file gated read inventory for the 215 call-site set (counts computed
// AFTER plans 01-06 laid their markers — deliberate pins, checker I2).
// Part B-215: the CONTENT_RE scanner over the 19 files (marker-or-allow on
// every site). Part C-215: the content-model self-test cases. The 214
// originals above are NEVER weakened.
// ===========================================================================

// Part A-215 — expected CONTENT-model read counts per file (Phase 215 D-04;
// audited post-marker 2026-09-28, plan 06 task 3). A NEW read on a gated
// content model in these files without a marker/allow fails Part B-215, and
// a count drift fails these pins — both route the author back to the
// discipline (the marker cites the plan-decision; the allow carries a
// same-line justification).
const EXPECTED_CONTENT_READS: Record<string, number> = {
  rbac: 3, // existence fetches inside the three widened resolvers (allow-marked)
  projectsRoutes: 10, // 1 marked list arm + admin terminal branch + 7 behind requireProjectAccess (allows) + 1 marked manager-arm fetch (Phase 215-07 CR-03)
  workspacesRoutes: 9, // 1 marked list arm + admin terminal branch + create-gate + 4 grantor arms (marked) + 1 behind requireWorkspaceAccess (allow) + 1 break-glass existence fetch (Phase 277 D-02, allow-marked)
  documentsRoutes: 4, // Phase 274 (plan 07): 6 document-access reads moved into accessService.ts; remaining = 1 marked list findMany + upload workspace fetch (marked) + bulk-delete findMany (marked) + the cost-enforcement attribution lookup (allow-marked)
  uploadsRoutes: 2, // assertWorkspaceAccess fetch (marked) + the marked /pending arm
  mcpPinsRoutes: 3, // the three inline-replica workspace fetches (marked)
  archivesRoutes: 0, // the list/detail delegate to archiveService (service sites are pinned there)
  archiveService: 4, // getArchive + getArchives (marked) + update/delete existence fetches (allows behind the route's scoped guard)
  archivePagesRoutes: 5, // the five D-04b scoped archive resolves (marked)
  wikiChatRoutes: 7, // run arms + archive resolves (marked, plans 01/05)
  wikilinksRoutes: 7, // run arms + archive resolves (marked, plans 01/05)
  archiveExportRoutes: 1, // the widened scoped resolve (marked)
  archiveImportRoutes: 1, // the start route's D-04b scoped resolve (marked)
  archiveSearchRoutes: 1, // the scopeToOrg resolve with the per-user arm (marked)
  archiveIndexRoutes: 1, // the widened scoped resolve (marked)
  archiveGraphRoutes: 1, // the D-04b scoped resolve (marked)
  archiveConfigRoutes: 3, // GET/PUT/DELETE scoped resolves (marked)
  archiveSchemaTemplatesRoutes: 1, // the apply route's D-04b resolve (marked; catalog GETs un-scoped)
  archiveImportService: 1, // the post-dispatch worker refetch (allow) — the legacy source-document helper retired in Phase 278
};

describe("analyticsScopeGrepGate — Part A-215: content-model inventory drift (Phase 215 call-site counts are pinned)", () => {
  it("every 215 file's gated content-model read count matches the audited pin", () => {
    for (const rel of Object.keys(EXPECTED_CONTENT_READS) as Array<keyof typeof FILES_215>) {
      const matches = findMatches(fs.readFileSync(FILES_215[rel], "utf8"), CONTENT_RE);
      expect(`${rel}: ${matches.length}`).toEqual(`${rel}: ${EXPECTED_CONTENT_READS[rel]}`);
    }
  });

  it("the 215 files carry ZERO gated aggregate (214-model) reads — the phase added no widgetEvent/workspaceTokenUsage surface", () => {
    for (const rel of Object.keys(FILES_215) as Array<keyof typeof FILES_215>) {
      expect(findMatches(fs.readFileSync(FILES_215[rel], "utf8"), AGGREGATE_RE)).toHaveLength(0);
    }
  });
});

describe("analyticsScopeGrepGate — Part B-215: every content-model read in the 215 files carries a marker or a justified allow", () => {
  it("scanner over the 19 files → zero violations", () => {
    for (const rel of Object.keys(FILES_215) as Array<keyof typeof FILES_215>) {
      const violations = findViolations(fs.readFileSync(FILES_215[rel], "utf8"), CONTENT_RE);
      expect(`${rel}: ${JSON.stringify(violations)}`).toEqual(`${rel}: []`);
    }
  });

  it("the 17 sweep allows are pinned (each carries a same-line justification — the pre-existing recordWidgetEvent allow lives OUTSIDE the 215 set)", () => {
    for (const [rel, expected] of Object.entries({
      rbac: 3, // requireProjectAccess / resolveWorkspaceRole / requireWorkspaceAccess existence fetches
      projectsRoutes: 8, // admin terminal branch + 7 reads behind requireProjectAccess
      workspacesRoutes: 3, // admin terminal branch + the detail read behind requireWorkspaceAccess + the break-glass existence fetch
      archiveService: 2, // update/delete existence fetches behind the route's scoped getArchive guard
      archiveImportService: 1, // the post-dispatch job-worker refetch
    })) {
      const source = fs.readFileSync(FILES_215[rel as keyof typeof FILES_215], "utf8");
      expect(`${rel}: ${source.split(OPT_OUT).length - 1}`).toEqual(`${rel}: ${expected}`);
    }
  });
});

describe("analyticsScopeGrepGate — Part C-215: content-model scanner self-test (synthetic sources)", () => {
  it("flags a NAKED findFirst on a gated content model", () => {
    const src = `
      const archive = await prisma.archive.findFirst({
        where: { id, deletedAt: null },
      });
    `;
    expect(findViolations(src, CONTENT_RE)).toHaveLength(1);
  });

  it("passes a MARKED content-model read (the marker within the 3-line window)", () => {
    const src = `
      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const archive = await prisma.archive.findFirst({ where });
    `;
    expect(findViolations(src, CONTENT_RE)).toEqual([]);
  });

  it("passes the allow-marked content-model read (existence fetch inside a widened resolver)", () => {
    const src = `
      // scope-gate: allow — existence fetch inside requireProjectAccess; the access decision rides the widened isCreatorInScope/grant arms below (Phase 215 D-02)
      const project = await prisma.project.findFirst({ where });
    `;
    expect(findViolations(src, CONTENT_RE)).toEqual([]);
  });

  it("findUnique stays EXCLUDED (the documented escape hatch) and non-gated models/ops are ignored", () => {
    const src = `
      const byPk = await prisma.archive.findUnique({ where: { id } });
      const page = await prisma.archivePage.findFirst({ where });
      const doc = await prisma.document.create({ data });
      const u = await prisma.user.findFirst({ where });
    `;
    expect(findViolations(src, CONTENT_RE)).toEqual([]);
  });
});
