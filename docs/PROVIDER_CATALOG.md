# Provider catalog

The provider catalog is the constant `PROVIDER_PRESETS` in
`packages/shared/src/constants/providerPresets.ts`. It is seeded into the
`provider_presets` table by the two twin seeders — `seedProviderPresets()` in
`packages/server/src/services/seedService.ts` on every boot, and the CLI twin
in `packages/server/prisma/seed.ts` on demand — and served to the Settings →
Providers catalog by `GET /api/provider-presets`. The verification metadata
(`date`, `source`, `method`) and the `supported` flag live in the constant and
are joined by slug to the database rows, so there is no Prisma column to
migrate.

## Verification

Every preset carries a dated, first-party verification of its `baseUrl`,
`docsUrl` and `authMethod`. The table below is derived from the constant; if
it and the constant diverge, the document is wrong, not the constant.

| Preset | baseUrl | defaultModel | authMethod | docsUrl | Source | Method | Verified |
|---|---|---|---|---|---|---|---|
| `deepseek` | `https://api.deepseek.com` | `deepseek-v4-pro` | `bearer` | `https://api-docs.deepseek.com/` | `https://api-docs.deepseek.com/quick_start/pricing` | `doc` | 2026-11-27 |
| `mistral` | `https://api.mistral.ai/v1` | `mistral-large-latest` | `bearer` | `https://docs.mistral.ai/` | `https://docs.mistral.ai/api/endpoint/chat` | `doc` | 2026-11-27 |
| `kimi-moonshot` | `https://api.moonshot.ai/v1` | `kimi-k3` | `bearer` | `https://platform.kimi.ai/docs` | `https://platform.kimi.ai/docs/api/chat` | `doc` | 2026-11-27 |
| `nvidia-nim` | `https://integrate.api.nvidia.com/v1` | `nvidia/nemotron-3-ultra-550b-a55b` | `bearer` | `https://docs.nvidia.com/nim/large-language-models/get-started/index` | `https://integrate.api.nvidia.com/v1/models` | `probe` | 2026-11-28 |
| `opencode` | `https://opencode.ai/inference/openai/v1` | `deepseek-v4.1-flash` | `bearer` | `https://opencode.ai/docs/console/api/inference/` | `https://opencode.ai/inference/openai/v1/models` | `probe` | 2026-11-28 |
| `openai-codex` | `https://api.openai.com/v1` | — | `bearer` | `https://developers.openai.com/api/reference/overview` | `https://developers.openai.com/codex/cli` | `doc` | 2026-11-27 |
| `qwen-apikey` | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | `bearer` | `https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope` | `https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope` | `doc` | 2026-11-27 |
| `xai-apikey` | `https://api.x.ai/v1` | `grok-4.7` | `bearer` | `https://docs.x.ai/developers/models` | `https://docs.x.ai/overview` | `doc` | 2026-11-27 |
| `zai-glm` | `https://open.bigmodel.cn/api/paas/v4` | `glm-5.3` | `bearer` | `https://docs.bigmodel.cn/cn/api/introduction` | `https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3` | `doc` | 2026-11-27 |
| `nous-portal` | `https://inference-api.nousresearch.com/v1` | — | `bearer` | `https://hermes-agent.nousresearch.com/docs/integrations/nous-portal` | `https://hermes-agent.nousresearch.com/docs/integrations/nous-portal` | `doc` | 2026-11-27 |
| `minimax` | `https://api.minimax.io/v1` | `MiniMax-M3` | `bearer` | `https://platform.minimax.io/docs/api-reference/text-openai-api` | `https://platform.minimax.io/docs/api-reference/text-openai-api` | `doc` | 2026-11-27 |
| `minimax-china` | `https://api.minimax.cn/v1` | `MiniMax-M3` | `bearer` | `https://platform.minimax.cn/docs/api-reference/text-openai-api` | `https://platform.minimax.cn/docs/api-reference/text-openai-api` | `doc` | 2026-11-27 |
| `uncensuredai` | `https://uncensuredai.com/v1` | — | `bearer` | `https://uncensuredai.com/en/api` | `https://uncensuredai.com/v1/models` | `probe` | 2026-11-28 |
| `lm-studio` | `http://llmster:1234/v1` | — | `none` | `https://lmstudio.ai/docs/developer/openai-compat` | `https://lmstudio.ai/docs/developer/openai-compat` | `doc` | 2026-11-27 |
| `gemini` | `https://generativelanguage.googleapis.com` | `gemini-3.8-flash` | `x-api-key` | `https://ai.google.dev/gemini-api/docs` | `https://aistudio.google.com/api-reference` | `doc` | 2026-11-27 |
| `xiaomi-mimo` | `https://api.xiaomimimo.com/v1` | `mimo-v2.6-pro` | `bearer` | `https://mimo.mi.com/docs/quick-start/first-api-call` | `https://mimo.mi.com/docs/en-US/api/chat/openai-api-post` | `doc` | 2026-11-27 |
| `github-copilot` | — | — | `oauth` | `https://docs.github.com/en/copilot` | `https://docs.github.com/en/copilot` | `doc` | 2026-11-27 |
| `copilot-acp` | — | — | `oauth` | `https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server` | `https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server` | `doc` | 2026-11-27 |

The verification metadata (`date`, `source`, `method`) lives in the
`PROVIDER_PRESETS` constant, the single source: this table is derived from it,
so a row that disagrees with the constant is the document's error.
`probe` means a discovery call was executed on the preset's recorded
`verification.date` — with an already-existing credential when the endpoint
requires one, or as a keyless model-catalogue read for a keyless preset — and
returned green. For `probe` presets the source is exactly the endpoint the
type's discovery branch calls (`openai`/`openrouter` → `<baseUrl without a
trailing /v1>/v1/models`; `gemini` → `<baseUrl>/v1beta/models`), not a single
formula applied to every type. `doc` means a static citation of first-party
vendor documentation.

Only first-party sources count (D-05): a blog, guide or article is not a
verification. A verification ages out after `PROVIDER_VERIFICATION_MAX_AGE_DAYS`
(90 days, D-02); past that threshold the preset card shows «Needs
re-verification» instead of a green date, and a boot log line names the stale
presets. The one declared exception to the vendor-domain rule is `lm-studio`:
its host `http://llmster:1234/v1` is a compose-network convention, not a vendor
endpoint, and its source cites the vendor page for the OpenAI-compatible shape.

The catalog serves 18 presets. `openai-codex`, `nous-portal` and `copilot-acp`
are visible but marked unsupported: no first-party source verifies a compatible
install path for them, so the install route rejects them with a 422.

`uncensuredai` closed with `method: "probe"` on 2026-11-28: a live
`POST /api/providers/probe` run with a real `UNCENSURED_API_KEY` (endpoint
OpenAI, base `https://uncensuredai.com/v1`) answered `{ ok: true }` with seven
models, so the row is verified against `https://uncensuredai.com/v1/models`.
The vendor API page remains the first-party source for the base URL, the
`Authorization: Bearer` scheme and the «do not append /v1 a second time» rule.
`defaultModel` stays `null`: the live list proves models exist, not which one a
new install should default to. The promotion needs no migration — the constant
is upserted by slug on the next seed run.

## Retired presets and orphan rows

Four slugs left the constant in Phase 257 because a correct replacement
exists: `opencode-go` and `opencode-zen` (replaced by `opencode`), `qwen-oauth`
(replaced by `qwen-apikey`) and `xai-grok-oauth` (replaced by `xai-apikey`).
They no longer appear in the catalog because the constant is what the API
serves. Their `provider_presets` rows remain in the database as a trace: the
phase performs no automatic `DELETE`, and no row in `providers` is touched by
the cleanup below.

Removing the orphan preset rows is a manual operator action. This statement
touches `provider_presets` only:

```sql
DELETE FROM provider_presets
WHERE slug IN ('opencode-go', 'opencode-zen', 'qwen-oauth', 'xai-grok-oauth');
```

## Installed flags are matched by name

`isInstalled` compares `Provider.name` with `ProviderPreset.name`, and that is
the whole rule (D-10). Renaming a preset does not migrate an existing
installation, and no heuristic pretends otherwise. An operator who installed
«OpenCode Go» or «OpenCode Zen» sees the new «OpenCode» preset as not
installed; the existing provider remains their resource.

### Repairing a `xiaomi-mimo` row installed before the type change

The `xiaomi-mimo` preset kept the name «Xiaomi MiMo» while its `type` became
`openai` (Phase 257). Install detection matches on the name (see above), so
re-installing the corrected preset against a row created from the old preset
answers `409 Conflict`: the row is already «installed» and its stored type is
still the retired native `xiaomi`. The stored type is editable in the provider
dialog only while the provider has no models.

To repair the row, open Settings → Providers, edit it and:

1. if it has zero models, switch its type to `openai` and save;
2. run a model refresh from the provider row.

If existing models lock the type, choose one of these instead: remove those
models first (models are the provider's, so re-add them after the switch), or
rename the row and install the corrected preset again under the freed name. The
`409` name gate and the preset name are unchanged by design; this note is the
supported repair path, not a waiver.

## Fixing a provider installed from a retired preset

A `providers` row created from a retired OpenCode preset is an admin resource,
not a preset, so Phase 257 leaves it untouched (D-14). To bring it back to a
working state, open Settings → Providers, edit the provider and:

1. set its base URL to `https://opencode.ai/inference/openai/v1`;
2. set its default model to an id the catalogue serves, for example `deepseek-v4.1-flash`;
3. clear `lastError` and `lastSyncAt`;
4. run a model refresh from the provider row.

The encrypted API key stays valid: OpenCode Console keys do not depend on the
old preset. As a shortcut for the base URL and the error columns, the same
three fields can be reset with SQL (the model and the refresh still go through
the panel):

```sql
UPDATE providers
SET "baseUrl" = 'https://opencode.ai/inference/openai/v1',
    "lastError" = NULL,
    "lastSyncAt" = NULL
WHERE name IN ('OpenCode Go', 'OpenCode Zen');
```

## `zai-glm` path prefix — debt closed in Phase 258

The PROV-05 debt tracked by Phase 257 is closed by the single URL rule
`buildProviderUrl` (D-04/D-05). For a base URL that ends in a version segment,
such as `zai-glm` with `/api/paas/v4`, the helper appends only the endpoint:
the composed path is `/api/paas/v4/chat/completions`, with no `/v1` added a
second time and no non-version prefix lost. The documented preset value stays
the vendor's `/api/paas/v4`, and a failed request on this path is no longer
evidence of a builder defect.
