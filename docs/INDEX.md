<!-- generated-by: gsd-doc-writer -->

# Simmetric Chat Documentation

Welcome to the Simmetric Chat documentation. This is a local-first, privacy-first AI chat workspace with RAG, RBAC, and full air-gap capability.

This index is the hub for the project documentation: the 9 canonical docs (README, CONTRIBUTING, ARCHITECTURE, GETTING_STARTED, DEVELOPMENT, TESTING, CONFIGURATION, API, DEPLOYMENT), the WIDGET integration guide, and the reference, operations, and user-guide pages listed below. Ten documents link back here from a closing footer (GETTING_STARTED, DEVELOPMENT, WIDGET, ENTERPRISE_PLUGIN, CONNECTORS, MCP_MARKETPLACE, DEPENDENCIES, SEARXNG, README, CONTRIBUTING); the others cross-reference each other inline. User guides are listed separately below.

---

## Getting Started

| Document | Description |
|----------|-------------|
| [GETTING_STARTED.md](GETTING_STARTED.md) | Install, configure, first run, seeding, first-time setup paths |

---

## Development

| Document | Description |
|----------|-------------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | System overview, component diagram, data flow, key architectural patterns |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Local development setup, monorepo workflow, code style, adding routes/packages |
| [TESTING.md](TESTING.md) | Test framework, commands, integration harness, E2E, CI pipeline |
| [CONFIGURATION.md](CONFIGURATION.md) | Full environment variable reference, LLM/embedding/vector providers, license, SSO, rate limits |
| [OXLINT_MIGRATION.md](OXLINT_MIGRATION.md) | Dated oxlint migration evidence: tech-adoption gate, rule parity, deferred React Compiler rules, pnpm catalog centralization |

---

## Reference

| Document | Description |
|----------|-------------|
| [API.md](API.md) | REST API reference: authentication, workspaces, chat/SSE, widgets, MCP, connectors, error shapes, pagination, rate limits |
| [RBAC_AUDIT.md](RBAC_AUDIT.md) | v0.41 RBAC boundary audit: 19 new endpoints, guard classes, negative-test evidence, static inventory gate |
| [CONNECTORS.md](CONNECTORS.md) | Connector setup guide: Drive/Graph/Gmail tools, chat connectors (Telegram/Discord/Slack/WhatsApp), air-gap matrix |
| [DEPENDENCIES.md](DEPENDENCIES.md) | Dependency upgrade cadence: Renovate cohorts, exclusions, 24h release-age, how to disable |
| [WIDGET.md](WIDGET.md) | Embeddable chat widget integration guide + `simmetric:*` postMessage protocol reference |
| [SCALING.md](SCALING.md) | Horizontal scaling: Redis layer, SSE fan-out, pg-boss, provider topologies, Milvus §8 |
| [REPO_BOUNDARIES.md](REPO_BOUNDARIES.md) | The 4-repo boundary map (AGPL core vs private plugins) — CI-enforced |
| [TYPESCRIPT7_SPIKE.md](TYPESCRIPT7_SPIKE.md) | TypeScript 7.1.2 compatibility spike: per-tool matrix, failing evidence and dated verdict |
| [OLLAMA_INTEGRATION_TESTS.md](OLLAMA_INTEGRATION_TESTS.md) | Dated evaluation of Ollama's upstream integration tests vs the air-gap CI, with verdict and opt-in proposal |

---

## Enterprise

| Document | Description |
|----------|-------------|
| [ENTERPRISE_PLUGIN.md](ENTERPRISE_PLUGIN.md) | Enterprise plugin model, PluginContext contract, extraction history, air-gap install runbook, tarball delivery, license JWT shape |
| [ENTERPRISE_LAUNCH.md](ENTERPRISE_LAUNCH.md) | Step-by-step: enable Enterprise with pnpm (local) or Docker (compose) — build, license, mount, verify |

---

## Operations

| Document | Description |
|----------|-------------|
| [DEPLOYMENT.md](DEPLOYMENT.md) | Multi-container & single-container Docker deployment, TLS, backups, air-gap notes |
| [SEARXNG.md](SEARXNG.md) | Internal SearXNG deployment, secret, admin test, error codes, backup and upgrade runbook |
| [TAURI_DESKTOP.md](TAURI_DESKTOP.md) | Standalone Linux, Windows and macOS desktop app: `.deb`/AppImage, NSIS and `.dmg`/`.app` install, data dir, backup, manual update, limits |
| [COOLIFY.md](COOLIFY.md) | Coolify runbook (Enterprise/SaaS mount, quadruple NODE_PATH, INSTLIC paste-slot) |
| [COOLIFY_TEMPLATE.md](COOLIFY_TEMPLATE.md) | Coolify Service template: six-service Community stack, magic-variable zero-config, wizard first run, provider setup, UAT checklist |
| [COOLIFY_SUBMISSION.md](COOLIFY_SUBMISSION.md) | Coolify catalog submission readiness: dated official rules vs observed repo state, metadata checklist, external blockers, owner checklist |
| [SERVICES.md](SERVICES.md) | Server service layer map — domains, singletons, cron schedulers |
| [QUOTAS.md](QUOTAS.md) | Usage & cost quota engines: token quotas, hold-and-settle cost quota, tier catalog, token-kind metering wall |
| [MODEL_COSTS.md](MODEL_COSTS.md) | Per-model pricing doctrine (Phase 203), Decimal snapshots, explicit $0.00 local models |
| [PROVIDER_CATALOG.md](PROVIDER_CATALOG.md) | Provider preset catalog: dated first-party verifications, retired slugs and manual orphan cleanup, installed-flag-by-name rule |
| [PRIVACY_LEDGER.md](PRIVACY_LEDGER.md) | The online/local request ledger: choke-point, DLP-masked payloads, retention, surfaces |
| OCR_RELIABILITY.md / OCR-BENCH.md | Vision-OCR reliability runbook + benchmark records |
| DLP_DOCUMENT_PIPELINE.md / DLP_EVAL.md | Document-PII masking pipeline + eval harness |
| PLUGINS.md | Managed-plugin install/load/licensing vertical |
| WORKSPACE_ACCESS.md / WIKI_SCHEMA_LAYER.md | Workspace grants / wiki schema layer operational guides |

---

## Contributing

| Document | Description |
|----------|-------------|
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Coding standards, monorepo conventions, PR guidelines, CI pipeline |

---

## User Guides

Guides for end users and administrators. These are NOT part of the 9 canonical dev docs but are still useful.

| Document | Description |
|----------|-------------|
| [USAGE.md](USAGE.md) | Feature guide: chat, documents, widgets, MCP, settings, analytics |
| [ADMIN.md](ADMIN.md) | RBAC, roles, license management, and admin tasks |
| [MCP_MARKETPLACE.md](MCP_MARKETPLACE.md) | MCP Marketplace: browse, install, and manage MCP servers |

---

## External Resources

- **API Documentation**: Swagger UI served at `/api-docs` when the server is running
- **OpenAPI Spec**: `/api-docs/json` for raw OpenAPI 3.0 JSON
- **GitHub**: Source code and issues

---

## See also

- [README.md](../README.md) — project overview, quick start, tech stack
- [CONTRIBUTING.md](../CONTRIBUTING.md) — how to contribute