# Ollama integration tests — dated evaluation and app-level opt-in proposal

Dated: 2027-01-01

This is the dated evaluation for RESEARCH-01 (D-01 to D-07): whether the
upstream `ollama/ollama` Go integration suite (`integration/README.md`) can
enter this repository's air-gap CI, and what an app-level opt-in test would
look like instead. The work is documentation-only: it adds no CI job, no live
suite, no test file, no script, no dependency, no compose edit and no
migration (D-07). The dated-report structure follows the
[TYPESCRIPT7_SPIKE.md](TYPESCRIPT7_SPIKE.md) precedent.

## Scope

- **Evaluated upstream**: the `ollama/ollama` Go-tagged integration suite
  described by `integration/README.md` at a pinned upstream ref, together with
  the upstream files that wire its scopes, models and harness.
- **Compared against**: this repository's air-gap CI job `test-airgap` in
  `.github/workflows/ci.yml`, the existing offline/mocked Ollama unit tests,
  and the two existing opt-in Ollama integration suites.
- **Outputs**: an explicit verdict against four ordered criteria (D-05) and a
  documented app-level opt-in proposal against a pinned Ollama image (D-06).
- **Not in scope**: implementation of any proposed test, CI job, dependency,
  compose pin or migration (D-07).

## Sources and provenance

| Item | Value |
|------|-------|
| Upstream repository | `ollama/ollama` |
| Evaluated tag | `v0.40.26` (published 2026-12-24) |
| Evaluated commit | `e26e8ad74e547a85e3c723c7410cee2ffe87cedf` |
| Evaluated file | `integration/README.md` (blob `09cd943c77e06d24a89876aefe0c0927d2489c44`, 45 lines) |
| Consultation date | 2027-01-01 |
| Local evidence | this repository's tree read on 2027-01-01 |

Every upstream fact below carries a pinned-ref attribution in the form
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf <path>:<lines>`.

## Upstream requirements

### Go toolchain and source build

`integration/README.md` does not state the Go version; `go.mod` does:

```text
module github.com/ollama/ollama

go 1.26.12
```

Attribution: `ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf go.mod:1-3`
(no `toolchain` directive in `go.mod`).

The README requires a binary compiled from the top of the source tree:

```text
> [!IMPORTANT]
> Before running the tests locally without the "test existing" setting, compile ollama from the top of the source tree  `go build .` in addition to GPU support with cmake if applicable on your platform.  The integration tests expect to find an ollama binary at the top of the tree.
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/README.md:29-31`.

The harness enforces the binary location next to the source tree:

```text
	CLIName, err := filepath.Abs("../ollama")
...
		return fmt.Errorf("CLI missing, did you forget to 'go build .' first?  %w", err)
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/utils_test.go:210-220`
(abridged around the unrelated Windows `.exe` branch).

### Test scopes (fast / release / library)

The integration suite is opt-in behind the `integration` build tag plus one
scoped tag. Verbatim introduction:

```text
This directory contains integration tests to exercise Ollama end-to-end to verify behavior

By default, these tests are disabled so `go test ./...` will exercise only unit tests. To run integration tests, pass the `integration` tag and one of the scoped tags:
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/README.md:3-5`.

The three scope commands (inside the fenced command block at lines 7-11):

```text
go test -tags=integration,fast -v -count 1 ./integration/
go test -tags=integration,release -v -count 1 -timeout 30m ./integration/
go test -tags=integration,library -v -count 1 -timeout 120m ./integration/
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/README.md:8-10`.

Tag meanings and scope wiring:

```text
Tags:

- `fast`: quick runner/model smoke coverage.
- `release`: release regression coverage.
- `library`: broad library coverage requiring about 2.5 TiB of disk space.

Scope wiring and model selections live in `integration/reg_fast_test.go`, `integration/reg_release_test.go`, and `integration/reg_library_test.go`.
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/README.md:13-19`
(the full scope block spans lines 3-19 of the 45-line file).

### Models, GPU and wall-clock cost

`fast` model selections:

```text
var (
	fastNumPredictModel = "llama3.2:1b"
	fastChatModels      = []integrationModel{
		{Name: "gemma4", MinVRAMGB: 8},
		{Name: "gemma4:12b", MinVRAMGB: 16},
		{Name: "qwen3.5:2b-nvfp4", MinVRAMGB: 4},
	}
	fastEmbedModels       = []string{"qwen3-embedding"}
	fastVisionTextModels  = []string{"gemma4"}
	fastToolsModels       = []string{"qwen3.5:2b"}
	fastToolsStressModels = []string{"lfm2.5"}
	fastAudioModels       = []string{"gemma4:e2b"}
)
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/reg_fast_test.go:5-17`.
The `fast` command in the README has no explicit `-timeout` flag (Go's default
10m test timeout applies), and its models request `MinVRAMGB` values of 4, 8
and 16; `smol` resolves to `llama3.2:1b`
(`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/utils_test.go:39`).

`release` model selections (12 chat models up to 20 GB VRAM):

```text
	releaseChatModels           = []integrationModel{
		{Name: "gemma4", MinVRAMGB: 8},
		{Name: "gemma4:12b", MinVRAMGB: 16},
		{Name: "lfm2.5", MinVRAMGB: 6},
		{Name: "granite4.1:8b", MinVRAMGB: 6},
		{Name: "gpt-oss:20b", MinVRAMGB: 16},
		{Name: "qwen3.6:27b", MinVRAMGB: 20},
		{Name: "qwen3.5:2b", MinVRAMGB: 4},
		{Name: "qwen3.5:2b-nvfp4", MinVRAMGB: 4},
		{Name: "deepseek-r1:8b", MinVRAMGB: 6},
		{Name: "mistral-small3.2:latest", MinVRAMGB: 16},
		{Name: "llama3.2:latest"},
		{Name: "gemma4:e2b-nvfp4", MinVRAMGB: 8},
	}
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/reg_release_test.go:13-26`
(the surrounding var block spans lines 7-31; the same file continues with an
11-entry `releaseEmbedModels` list at lines 27-39 and vision/tools/audio model
lists after line 40). The `release` command in the README runs with
`-timeout 30m` (line 9).

`library` scope:

```text
// Broad public library inventory, roughly newest to oldest from
// https://ollama.com/library?sort=newest. Cloud-only models are omitted;
// models with only very large local tags are kept commented in place.
var libraryModels = []string{
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/reg_library_test.go:5-8`.
The list holds roughly 200 model entries; the README states "about 2.5 TiB of
disk space" (line 17) and the `library` command runs with `-timeout 120m`
(line 10).

Model pull on missing: the harness calls `PullIfMissing`, which checks the
model with `client.Show` and pulls it with `client.Pull` when the model is
absent, and `pullOrSkip` skips the case when the pull fails:

```text
func pullOrSkip(ctx context.Context, t *testing.T, client *api.Client, modelName string) {
	t.Helper()
	if err := PullIfMissing(ctx, client, modelName); err != nil {
		t.Skipf("model %s not available: %v", modelName, err)
	}
}
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/utils_test.go:116-121`.

```text
func PullIfMissing(ctx context.Context, client *api.Client, modelName string) error {
	slog.Info("checking status of model", "model", modelName)
	showReq := &api.ShowRequest{Name: modelName}
...
	_, err := client.Show(showCtx, showReq)
	var statusError api.StatusError
	switch {
	case errors.As(err, &statusError) && statusError.StatusCode == http.StatusNotFound:
		break
	case err != nil:
		return err
	default:
		slog.Info("model already present", "model", modelName)
		return nil
	}
	slog.Info("model missing", "model", modelName)
...
	pullReq := &api.PullRequest{Name: modelName, Stream: &stream}
...
		pullError = client.Pull(ctx, pullReq, fn)
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/utils_test.go:258-305`
(abridged; the pull is a network download from the Ollama registry).

GPU skip behavior is conditional, not a hard hardware requirement:

```text
func skipUnderMinVRAM(t *testing.T, gb uint64) {
	// TODO use info API in the future
	if s := os.Getenv("OLLAMA_MAX_VRAM"); s != "" {
		maxVram, err := strconv.ParseUint(s, 10, 64)
...
		// Don't hammer on small VRAM cards...
		if maxVram < gb*format.GibiByte {
			t.Skip("skipping with small VRAM to avoid timeouts")
		}
	}
}
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/utils_test.go:839-851`
(`skipUnderMinVRAM` is a no-op when `OLLAMA_MAX_VRAM` is unset).

```text
// Skip if the target model isn't X% GPU loaded to avoid excessive runtime
func skipIfNotGPULoaded(ctx context.Context, t *testing.T, client *api.Client, model string, minPercent int) {
	gpuPercent := getGPUPercent(ctx, t, client, model)
	if gpuPercent < minPercent {
		// Unload the model if we're going to skip
		client.Generate(ctx, &api.GenerateRequest{Model: model, KeepAlive: &api.Duration{Duration: 0}}, func(rsp api.GenerateResponse) error { return nil })
		t.Skip(fmt.Sprintf("test requires minimum %d%% GPU load, but model %s only has %d%%", minPercent, model, gpuPercent))
	}
}
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/utils_test.go:853-861`.

Known model/scenario flakes are skipped through `knownIntegrationFlakes`
(entries include tools-stress/multi_turn, vision-text, vision-multiturn and
vision-count):

```text
var knownIntegrationFlakes = []knownIntegrationFlake{
	{
		Scenario: "tools-stress/multi_turn",
		Model:    "gemma4",
		Reason:   "returns an empty response on the agent-style multi-turn tool prompt",
	},
...
```
Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/reg_test.go:105-140`.

Upstream CI at the evaluated tag: none of the 10 workflow files under
`.github/workflows/` at commit
`e26e8ad74e547a85e3c723c7410cee2ffe87cedf` runs `-tags=integration`
(`latest.yaml`, `pr-agent.yaml`, `release.yaml`, `review-gate.yaml`,
`test-full.yaml`, `test-install.yaml`, `test-llamacpp-update.yaml`,
`test-tokenizer.yaml`, `test-xgrammar.yaml`, `test.yaml`; checked 2027-01-01).
Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf .github/workflows/`.

### Execution modes and environment variables

```text
The integration tests have 2 modes of operating.

1. By default, on Unix systems, they will start the server on a random port, run the tests, and then shutdown the server.  On Windows you must ALWAYS run the server on OLLAMA_HOST for the tests to work.
2. If `OLLAMA_TEST_EXISTING` is set to a non-empty string, the tests will run against an existing running server, which can be remote based on your `OLLAMA_HOST` environment variable

Set `OLLAMA_TEST_LOG_SERVER=1` to print the managed server log after each test
run, even when the tests pass. This only applies when the integration test
harness starts the server.
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/README.md:21-28`.

The `OLLAMA_TEST_MODEL` example (inside the fenced block at lines 39-45):

```text
# Build the binary first
go build .

# Run integration tests against it
OLLAMA_TEST_MODEL=mymodel go test -tags=integration,fast -v -count 1 ./integration/
```

Attribution:
`ollama/ollama@e26e8ad74e547a85e3c723c7410cee2ffe87cedf integration/README.md:40-44`.

## Comparison with this repository's air-gap CI

### The `test-airgap` job

`.github/workflows/ci.yml:770-867` defines the `test-airgap` job:
`runs-on: ubuntu-latest`, `timeout-minutes: 30`, and it re-runs the
shared/server/frontend/collector **Postgres-free unit suites** with
`NETWORK_EGRESS_BLOCKED=1` (lines 824-842), plus the named image egress proof
(lines 843-855). [TESTING.md](TESTING.md) describes the same job in its CI
section (`docs/TESTING.md:334`).

Two facts bound what the air-gap job can prove:

- `NETWORK_EGRESS_BLOCKED=1` is an **in-app code guard**, not an OS or network
  firewall. Application code reads it (the image egress guard in
  `packages/server/src/services/images/egressGuard.ts`, cloud provider
  discovery in `providerService.ts` and cloud DLP NER in `dlpNer.ts`); the
  upstream Go tests never read it and would ignore it.
- CI provisions no Ollama container and fetches no models: the unit suites are
  Postgres-free and must make no outbound call under the block, while the
  upstream `fast`/`release`/`library` suites need a running Ollama server, a
  source-built `../ollama` binary and multi-GB model weights.

### Existing offline/mocked Ollama server tests

Eight server unit test files already pin this application's Ollama contract
without a daemon, a model or network access:

| File (under `packages/server/src/`) | What it pins |
|-------------------------------------|--------------|
| `__tests__/ollamaClient.test.ts` | `getOllamaClient()` Map-keyed lazy singleton factory (`host\|timeoutMs\|auth`), real `ollama` import as resolution check |
| `__tests__/ollamaToolCalls.test.ts` | Native tool-calls normalization and the `streamLLM` Ollama branch (`tool_calls[]` to frozen dispatch shape) |
| `__tests__/ollamaTools400Gate.test.ts` | Capability gate for native `tools` and 400 recovery on models without tools support |
| `__tests__/ollamaCatalogSync.test.ts` | Best-effort Ollama catalogue sync: air-gap skip, tenant-scoped query, throttle, single-flight, silent vs explicit error |
| `__tests__/ollamaAutoDetectService.test.ts` | `autoDetectOllama` through the client factory |
| `__tests__/ollamaKeepAliveEnv.test.ts` | `OLLAMA_KEEP_ALIVE` env schema default `"10m"` and override |
| `__tests__/ollamaGuardPolicy.test.ts` | Shared SSRF policy `ollamaGuardOptions` for `/probe-llm` and the wizard seed |
| `ocr/__tests__/ollamaVisionClient.test.ts` | Vision OCR through a mocked `getOllamaClient` (32 tests, frozen behavioral assertions) |

Outside this server list, two collector unit test files
(`packages/collector/src/__tests__/ollamaClient.test.ts`,
`packages/collector/src/__tests__/ollamaKeepAliveEnv.test.ts`) and two frontend
unit test files (`packages/frontend/src/test/ollama-pull.test.ts`,
`packages/frontend/src/test/provider-ollama.test.tsx`) cover the same Ollama
boundary offline.

### Existing opt-in integration suites

Two server integration suites already contact a real Ollama daemon, and both
self-skip when the explicit gate is unset (CI never sets it; `docs/TESTING.md:332`
calls them "the 2 external-LLM-gated suites"):

1. `packages/server/src/__tests__/nativeToolsIntegration.integration.test.ts`:
   gated on `RUN_OLLAMA_INTEGRATION=1` AND a non-empty `OLLAMA_BASE_URL`
   (bare `OLLAMA_BASE_URL` is not an opt-in); run through
   `jest.config.integration.js` (real PostgreSQL with per-file worker DB);
   model `qwen2.5:3b`; 30 s bounded `client.list()` probe and a 45 s per-call
   timeout; opted-in without a daemon or model fails fast inside the probe
   with an `ollama pull qwen2.5:3b` remediation.
2. `packages/server/src/__tests__/ocrReliability.integration.test.ts`: same
   gate (`RUN_OLLAMA_INTEGRATION=1` AND `OLLAMA_BASE_URL`); run through
   `jest.config.integration-nodb.js` with
   `--cacheDirectory .jest-cache/server-nodb` (Postgres-free); model
   `glm-ocr:latest` (override with `OCR_MODEL`); 30 s probe, `OCR_TIMEOUT`
   (default 600000 ms / 600 s, operator-configurable via SystemConfig/env)
   bounding each OCR call, and a 660000 ms per-fixture Jest timeout as the
   hard ceiling. Side effect: the opted-in run rewrites the marker-delimited
   block in [OCR_RELIABILITY.md](OCR_RELIABILITY.md).

### Container image pin state

Both compose files and the deployment guide still use the unpinned tag
`ollama/ollama:latest`: `docker/docker-compose.yml:402`,
`docker/docker-compose.coolify.yml:409` and `docs/DEPLOYMENT.md:60`. This is a
point of attention for the proposal below, and it is not changed in this
phase (D-07).

## Verdict

| # | Criterion | Evidence | Outcome |
|---|-----------|----------|---------|
| 1 | Air-gap/offline (no image or model downloads in CI) | The upstream harness pulls missing models from the Ollama registry via `client.Pull` (`PullIfMissing`, `integration/utils_test.go:258-305`); `NETWORK_EGRESS_BLOCKED` is read only by application code and the Go tests ignore it; model weights are multi-GB | **FAIL** |
| 2 | Time/GPU cost | `fast` has no explicit timeout (Go default 10m) and needs models with `MinVRAMGB` 4-16; `release` runs with `-timeout 30m` and models up to 20 GB VRAM; `library` runs with `-timeout 120m` and about 2.5 TiB of disk; GPU-load skips are conditional (`OLLAMA_MAX_VRAM` unset is a no-op); the runner is CPU-only `ubuntu-latest` | **FAIL** |
| 3 | Go/source-build toolchain | Upstream `go.mod` declares `go 1.26.12`; the README requires `go build .` (plus optional cmake GPU support) and a `../ollama` binary; no Go toolchain exists in this repository's CI and D-07 forbids adding one | **FAIL** |
| 4 | Added value over existing mocked tests | The 8 offline Ollama server test files already pin this application's client/streaming, tool-calls, 400 gate, catalog sync, auto-detect, keep-alive, guard policy and vision contract; the upstream tests assert upstream model behavior with model-specific prompts and known flakes, not this application's contract | **LOW** |

Verdict: do not adopt the upstream Go integration suite (no subset fits the
four ordered criteria); keep the existing offline/mocked suites and use the
app-level opt-in proposal below.

No adoptable subset passes criteria 1-3, which is consistent with the
milestone requirement's Out-of-Scope row that excludes vendoring the Ollama Go
integration suite into CI/air-gap.

## Proposed app-level opt-in test (documented only)

This section is a **proposal only**. No test file, script, suite or CI job is
added in this phase.

- **Gate**: reuse the existing explicit opt-in `RUN_OLLAMA_INTEGRATION=1` AND
  `OLLAMA_BASE_URL` (do not introduce a second environment variable). Bare
  `OLLAMA_BASE_URL` presence is not an opt-in.
- **Target image**: pinned `ollama/ollama:0.40.26`, with the verified digests
  `linux/amd64` `sha256:e9bc8a42cd42adeb2b53c7d8d0da89044b8f70e4a77980a6cf8093d0f61a96d0`
  and `linux/arm64` `sha256:ba838de995923de91839eac2209a38dafe5d72e38802e7de948564c3c4344544`
  (tag last pushed 2026-12-24, verified on Docker Hub 2027-01-01). Pinning the
  compose files is a separate, deferred decision; they remain
  `ollama/ollama:latest`.
- **Objectives**: exercise the real Ollama wire contract for
  client/streaming, tool-calls, the 4xx tools capability gate and vision OCR,
  mapped to the two existing opt-in suites and to the gaps left by the mocked
  unit tests above.
- **Prerequisites**: an Ollama container or daemon on the pinned image, plus
  the required model pulled into it (`qwen2.5:3b` for native tools;
  `glm-ocr:latest` or `OCR_MODEL` for OCR). Model compatibility with the
  pinned `0.40.26` image must be verified at implementation time.
- **Commands** (runbook-like, no secret values):

```bash
# Start the pinned Ollama container on loopback only (never 0.0.0.0 — the
# Ollama daemon has no authentication).
docker run --rm -d --name ollama-optin -p 127.0.0.1:11434:11434 ollama/ollama:0.40.26
# Optional digest pin (linux/amd64):
# docker run --rm -d --name ollama-optin -p 127.0.0.1:11434:11434 \
#   ollama/ollama@sha256:e9bc8a42cd42adeb2b53c7d8d0da89044b8f70e4a77980a6cf8093d0f61a96d0

# Pull the models into the daemon.
docker exec ollama-optin ollama pull qwen2.5:3b
docker exec ollama-optin ollama pull glm-ocr:latest

# Export both gate variables.
export RUN_OLLAMA_INTEGRATION=1
export OLLAMA_BASE_URL=http://127.0.0.1:11434

# Native tool-calls suite (real PostgreSQL via jest.config.integration.js).
pnpm --filter server exec jest --config jest.config.integration.js --forceExit \
  -- src/__tests__/nativeToolsIntegration.integration.test.ts

# OCR reliability suite (Postgres-free, nodb config with explicit cache dir).
pnpm --filter server exec jest --config jest.config.integration-nodb.js \
  --cacheDirectory .jest-cache/server-nodb \
  -- src/__tests__/ocrReliability.integration.test.ts

# Teardown when done (--rm removes the container and releases the port).
docker stop ollama-optin
```

- **Costs and times**: a bounded 30 s daemon probe, 45 s per native-tool
  call, the per-OCR-call bound `OCR_TIMEOUT` (default 600000 ms / 600 s,
  operator-configurable via SystemConfig/env) under the 660000 ms per-fixture
  Jest timeout, plus model download size and disk for the pulled models. One
  default-length OCR arm can consume nearly the whole 660000 ms fixture
  budget, so lower `OCR_TIMEOUT` when sizing the opt-in run. All of it runs
  outside CI.
- **Explicit skip criteria**: both environment variables are required; a
  missing daemon or missing model fails fast after the bounded probe with a
  pull remediation; CI never sets the gate, so both suites self-skip.
- **Side effect**: the opted-in OCR run rewrites the marker block in
  [OCR_RELIABILITY.md](OCR_RELIABILITY.md).
- **Status**: proposal only; no test file, script or suite is committed in
  this phase.

## Out of scope

No CI job, no vendored or live suite, no new test file or script, no new
dependency (including a Go toolchain), no compose image pin change and no
migration (D-07).

---

*Phase 294 (RESEARCH-01) — Dated: 2027-01-01*
