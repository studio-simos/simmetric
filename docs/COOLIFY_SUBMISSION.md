# Coolify catalog submission readiness

This document answers one question: **what would it take to enter the Coolify
catalog?** It is deliberately separate from the deployment runbook in
[`COOLIFY_TEMPLATE.md`](COOLIFY_TEMPLATE.md). That document explains *how you
deploy*; this one records *what the catalog requires*, where the published rules
and the observed repositories disagree, and what remains outside this project's
control.

The submission is an **owner gesture**, not a repository automation. Nothing
here prepares a pull request, a fork, a PR body, or a documentation page. The
repository ships the artifact and this dated record; a maintainer decides when
to submit.

## Status at a glance

- **Artifact state:** the six-service template at
  [`templates/compose/simmetric-chat.yaml`](../templates/compose/simmetric-chat.yaml)
  is complete and gated by `scripts/coolify-template-check.cjs` and
  `scripts/postgres-image-pin-check.cjs`.
- **Submission state:** **blocked outside this repository.** The catalog
  requires at least 1,000 GitHub stars on the service repository, and external
  contributions are paused with no ETA. Neither condition is reachable by code.
- **Rule freshness:** every rule below is a dated snapshot taken on
  `2026-12-09` and re-verified on `2026-12-10`; the review-by date is
  `2027-03-10`.
- **This document is not:** a PR template, a fork, a `.mdx` page, or an
  automated push. It only records the rules and the gaps.

## Official rules (verified 2026-12-09)

Each row separates what the published guide says from what the repositories
actually show. A row with only a documented side is a rule that has no
machine-observable counterpart; a row with both sides is a rule the observed
state either confirms or contradicts.

| Rule | Documented | Observed at 2026-12-09 |
|---|---|---|
| Template layout | `templates/compose/<service>.yaml` plus `svgs/<service>.svg`, with the `logo` metadata pointing at the same SVG path. [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | The repository carries `templates/compose/simmetric-chat.yaml` and `svgs/simmetric-chat.svg`, and the template's `# logo` names the SVG. [observed: studio-simos/simmetric@main, 2026-12-09] |
| Required metadata | `documentation`, `slogan`, `category`, `tags`, `logo`, `port`. The guide states: **"Always specify a port."** [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | The template header carries all six keys, including `# port: 8080`. [observed: studio-simos/simmetric@main, 2026-12-09] |
| Concrete image pin | "Do not use `latest` or other floating tags. Pin the image to a specific version." [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | All six images carry concrete tags; the four project images are pinned to the current release and the two infrastructure images to concrete upstream versions. [observed: studio-simos/simmetric@main, 2026-12-09] |
| Fresh-instance test | "Test from a fresh Docker Compose Empty resource, not only an already-running local container." [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | The AC-6 verifier exists and the two-run plan is recorded in [`COOLIFY_TEMPLATE.md`](COOLIFY_TEMPLATE.md); the owner runs it on a scratch instance. [observed: studio-simos/simmetric@main, 2026-12-09] |
| Template PR target | "Open the template pull request against the Coolify repository's current `release/v4.x` branch" (the guide's example is `release/v4.5` while production is `4.4.x`). [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | `coollabsio/coolify` exposes `main`, `next`, `v5.x` and `v5-progress`; **no `release/*` branch exists today**. The target must be re-checked at submission time. [observed: coollabsio/coolify@next, 2026-12-09] |
| Matching docs PR | "Open the matching service docs pull request in this repository; it is required before the template PR can be merged." [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | The docs repository's `CLAUDE.md` requires pull requests against `next`, not `main`, and its `enforce-pr-standards.yml` retargets them. [observed: coollabsio/coolify-docs@next, 2026-12-09] |
| Docs repository layout | The current docs site is Fumadocs; service pages live under `content/docs/services/*.mdx` and logos under `public/images/services/`. [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | The old VitePress `docs/services/*.md` layout no longer exists; `content/docs/services/` and `public/images/services/` are present, and `bun run generate:services` regenerates `src/generated/services.json` and `content/docs/services/all.mdx`. [observed: coollabsio/coolify-docs@next, 2026-12-09] |
| Generated catalog | Do not edit `templates/service-templates.json` by hand; it is generated. [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | The generator is `app/Console/Commands/Generate/Services.php`; it reads the `# key: value` header comments. [observed: coollabsio/coolify@next, 2026-12-09] |
| Config Coolify owns | Omit `container_name` and `restart`; omit the default network; empty named volumes may be omitted because Coolify declares them. [documented: https://coolify.io/docs/contribute/service, 2026-12-09] | The template omits `container_name`, `restart` and the default network, and declares its six named volumes explicitly. [observed: studio-simos/simmetric@main, 2026-12-09] |
| PR title and commit | "Commit messages and pull request titles should start with an action and category" (for example `feat(service):`, `fix(api):`). [documented: https://coolify.io/docs/contribute/guidelines, 2026-12-09] | This repository already uses Conventional Commits with a scope; a submission would use `feat(service):`. [observed: studio-simos/simmetric@main, 2026-12-09] |
| One PR per change | "One pull request per logical change." [documented: https://coolify.io/docs/contribute/guidelines, 2026-12-09] | Nothing in the repository prepares a PR; the owner creates the logical change at submission time. [observed: studio-simos/simmetric@main, 2026-12-09] |
| Reproducible testing steps | "Include detailed testing steps so maintainers can reproduce the result." [documented: https://coolify.io/docs/contribute/guidelines, 2026-12-09] | The AC-6 checklist and its machine verifier give the maintainer a reproducible run. [observed: studio-simos/simmetric@main, 2026-12-09] |
| Contributor agreement | "Keep the contributor agreement in the pull request description." [documented: https://coolify.io/docs/contribute/guidelines, 2026-12-09] | The owner carries it into the PR description at submission time. [observed: studio-simos/simmetric@main, 2026-12-09] |
| AI-usage disclosure | "AI tools are allowed, but you must disclose AI usage in the pull request description." [documented: https://coolify.io/docs/contribute/guidelines, 2026-12-09] | The owner checklist below includes the disclosure; this repository does not hide its AI-assisted development. [observed: studio-simos/simmetric@main, 2026-12-09] |

### Re-review 2026-12-10

Re-checked against the upstream sources: external contributions are **still
paused with no ETA**; the 1,000-star threshold is unchanged; `coollabsio/coolify`
still exposes `main`, `next`, `v5.x` and `v5-progress` (plus `v5.x-feat/*` topic
branches) and **no `release/*` branch**; `coollabsio/coolify-docs` still requires
`next` and keeps `content/docs/services/*.mdx` with logos under
`public/images/services/`; `studio-simos/simmetric` still has **2 stars**. No rule
changed; only the observation dates moved.

## Metadata checklist

The header of the template carries one comment per metadata key. The "Current
template" column confirms what the artifact already ships.

| Key | Requirement | Current template |
|---|---|---|
| `documentation` | Project documentation URL | `# documentation: https://github.com/studio-simos/simmetric` |
| `slogan` | One-line description | `# slogan: Privacy-first AI chat workspace with hybrid RAG` |
| `category` | Catalog category | `# category: ai` |
| `tags` | Comma-separated tags | `# tags: ai,chat,rag,llm,self-hosted` |
| `logo` | SVG path in `svgs/` | `# logo: svgs/simmetric-chat.svg` |
| `port` | **"Always specify a port."** | `# port: 8080` — present |
| `amd_only` | Not mentioned by the services page, but the upstream generator reads it | `# amd_only: true` — present; a reviewer may ask why it is set, so be ready to justify the AMD-only image choice |

Both `# port: 8080` and `# amd_only: true` are already in the artifact. The
`amd_only` key is the one metadata field the published page omits while the
generator consumes it; it is documented here so the owner is not surprised by a
reviewer question.

## Target branches: documented vs observed

The template PR and its companion docs PR do not share a target, and the
documented target for the template PR does not exist today. Record the
discrepancy rather than picking a side:

- **Template repository:** the guide says `release/v4.x`; the observed branches
  are `main`, `next`, `v5.x` and `v5-progress`, and there is no `release/*`.
  Re-check the current target at submission time; the defensible default is the
  branch the maintainers name in the reopened contribution guide.
- **Docs repository:** the guide does not name a branch; the repository's own
  `CLAUDE.md` requires `next`. Treat `next` as the docs target unless the
  repository's rules change.
- **Generated catalog:** both repositories generate their catalogs. Never hand
  edit the generated JSON or the `all.mdx` aggregate.

## External blockers

Two blockers sit outside this repository and outside any code path:

1. **The 1,000-star threshold.** The service repository must have at least
   **1,000 GitHub stars**. The public `studio-simos/simmetric` repository had
   **2 stars** on 2026-12-09 and still **2** on 2026-12-10. This is a reach
   threshold, not a quality gate.
2. **External contributions are paused.** The contribution guide states that
   external contributions are **paused** because of low-quality PR spam, and it
   gives **no ETA** for resuming. Until the pause lifts, no template PR can be
   opened at all.

Neither blocker is actionable by automation, and neither should be worked
around. The submission remains an owner gesture when contributions reopen and
the star threshold is met.

## Open questions

These are recorded as unresolved; they do not block the artifact, but they must
be answered before a submission.

- **License and trademark for the template and the logo.** The contribution
  pages do not state what license the template file or the Simmetric logo must
  carry, or whether a trademark attribution is required. The template is
  AGPL-3.0-or-later like the rest of the project; a reviewer may still ask for a
  licensing statement in the PR. Verify before submitting.
- **`build:` inside a Service template.** The documentation distinguishes
  Applications from Services but does not explicitly forbid a `build:` key in a
  Service template. This artifact contains no `build:` context, so the question
  has no impact on the current template; it matters only if a future change
  needs one.

## Owner checklist

Run these steps in order at submission time. They are a human checklist; no
script in this repository performs them.

1. **Fork** the target Coolify repository under the owner's GitHub account.
2. **Verify the target branch on both repositories** before opening anything:
   the template repository and the docs repository may have moved since
   2026-12-09.
3. **Use an action-and-category title and commit**, for example
   `feat(service): add Simmetric Chat one-click template`.
4. **Keep the contributor agreement** in the pull request description.
5. **Run the AC-6 verifier against the deployed Service** and record its output
   in the internal UAT registry:
   `node scripts/coolify-ac6-check.cjs --domain <domain> --phase pre|post`.
   The `pre` run happens before the administrator is created, the `post` run
   after it; both produce one named line per check.
6. **Include reproducible testing steps** so a maintainer can repeat the run.
7. **Disclose AI usage** in the pull request description, as the guidelines
   require.
8. **Open the companion docs PR against `next`** with the `.mdx` page and the
   logo under `public/images/services/`, then run the generator rather than
   editing the generated catalog.

## Re-review policy

- Last reviewed: 2026-12-10
- Review by: 2027-03-10 (90 days)
- Trigger: re-check the rules above **before every submission**, even inside
  the 90-day window, because both upstream repositories drift independently of
  this document.

This is a dated reminder, not a build gate. No CI job enforces these dates; a
stale document is corrected by the owner, not by a failing build.

## Sources

All sources were read or observed on 2026-12-09 and re-verified on 2026-12-10.

- <https://coolify.io/docs/contribute/service> — template layout, required
  metadata, concrete pin rule, fresh-instance testing, PR target, star
  threshold, contribution pause.
- <https://coolify.io/docs/contribute/guidelines> — PR conventions, title and
  commit form, reproducible testing steps, contributor agreement, AI-usage
  disclosure.
- <https://coolify.io/docs/services> — Service versus Application semantics and
  template-copy behaviour on deploy.
- <https://coolify.io/docs/services/configuration/docker-compose> — magic
  variables, required variables, volumes and healthchecks.
- `coollabsio/coolify@next` — observed branches, `release.json`, and the
  services generator at `app/Console/Commands/Generate/Services.php`.
- `coollabsio/coolify-docs@next` — `CLAUDE.md`, `templates/service.mdx`,
  `content/docs/services/n8n.mdx`, `public/images/services/` and
  `bun run generate:services`.
- `studio-simos/simmetric@main` — the template header, its pins and the
  repository's star count.
