<!-- generated-by: gsd-doc-writer -->
# OCR Bench — Tesseract air-gapped engine

> Real numbers from an actual in-process run on this machine (2026-09-29), NOT
> estimates. The harness is the test itself: `ocrBenchAdhoc.integration.test.ts`
> was run once to produce these figures (see methodology below) and removed
> after recording — re-run it to reproduce on your hardware.

## Setup

- **Engine:** tesseract.js 7.0.0 in-process (the air-gapped arm)
- **Model:** n/a (CPU) — the Ollama arm's cost is provider-side (vision tokens per page) and is NOT part of this table
- **Page:** 1240×1754 px (A4-raster at ~150 dpi), 22 dense serif text lines (~2.5 KB of prose per page)
- **Egress:** the run executed with `NETWORK_EGRESS_BLOCKED=1` (the CI air-gap proof condition)
- **Command:** `NETWORK_EGRESS_BLOCKED=1 jest --config jest.config.integration-nodb.js -- src/__tests__/ocrBenchAdhoc.integration.test.ts`, run from `packages/server/` (removed after recording; re-create from the methodology below if needed)

## Observed wall times per page (tessdata_fast, dense serif A4)

| Language set | Run 1 | Run 2 | Text matched |
|---|---|---|---|
| eng | 1434 ms | 1429 ms | MATCH |
| ita | 1511 ms | 1514 ms | MATCH |
| eng+ita | 2663 ms | 2640 ms | MATCH |

Observations:
- Single-language pages ≈ **~1.5 s/page** (tessdata_fast, in-process) — vs the Ollama vision arm's per-page LLM latency (seconds, model-dependent) and per-token € cost.
- The dual-language set roughly DOUBLES the per-page time (two model passes) — keep OCR_LANGS narrow.
- CPU-only, no GPU; the resize seam is the pdfjs render scale (PAGE_RENDER_SCALE) — the derkuba 56s→4s-with-resize finding is already the default geometry here (pages render at scale, not full-dpi scans).

## Methodology (reproduce)

```bash
# 1. Fixture: render a dense A4-raster PNG (1240×1754, serif ~22px lines)
#    via sharp; feed it to ocrPageWithTesseract(png, 1, 1, "<langs>");
# 2. Record durationMs per language set; assert the probe phrase matches.
# 3. Document the table above with your machine's numbers.
```

The bench is a DOC artifact (not CI-gating) per the recorded decisions.
