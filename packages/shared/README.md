<!-- generated-by: gsd-doc-writer -->

# @simmetric-chat/shared

Shared kernel for the Simmetric Chat monorepo. Contains TypeScript types, Zod validation schemas, constants, and zero-dependency config loaders used by the server, collector, frontend, and widget packages. Only runtime dependency: `zod`.

Part of the [Simmetric Chat](../../README.md) monorepo.

## API Summary

Everything below is importable from the package barrel (`@simmetric-chat/shared`). The barrel is the only public entry point — `exports` exposes just `"."`.

| Group | What it provides | Example import |
|-------|------------------|----------------|
| Types | Domain interfaces and unions: `Project`, `SourceCitation`/`normalizeSource`, `EntityType`, `LicenseInfo`, `Widget*`, provider types | `import { type Project, normalizeSource } from "@simmetric-chat/shared"` |
| Schemas | 46 Zod schema modules for request/response validation, each typically shipping an inferred `*Input` type | `import { loginSchema, type LoginInput } from "@simmetric-chat/shared"` |
| Constants | RBAC permissions, menu sections, license feature flags, `PROVIDER_PRESETS`, DLP retention, UI-language vocabulary, avatar cap vocabulary, image-generation vocabulary/caps, placeholder-secret guard | `import { PERMISSION_NAMES, UI_LANGUAGE_CODES, DEFAULT_AVATAR_MAX_SIZE_KB, IMAGE_MAX_COUNT } from "@simmetric-chat/shared"` |
| Connectors | Cross-repo connector contract (`PlatformAdapter`, `IncomingMessage`, `PollBatch`, `ConnectorPipelineRow`) | `import { type PlatformAdapter } from "@simmetric-chat/shared"` |
| Utils | `sanitizeFileName`, `deriveDocumentName`, `isLocalDestination` | `import { sanitizeFileName } from "@simmetric-chat/shared"` |
| Config | `loadRootEnv`, `findRepoRoot`, `resolveRootEnvPath` (Node consumers only) | `import { loadRootEnv } from "@simmetric-chat/shared"` |

`FEATURE_FLAGS` itself is declared in `src/constants/license.ts` and is not re-exported through the constants barrel — see [Usage](#usage).

## Directory Structure

```
src/
├── types/          # Shared TypeScript interfaces and type aliases
├── schemas/        # Zod validation schemas and inferred input types
├── connectors/     # Cross-repo connector contract (platformAdapter.ts — PlatformAdapter, IncomingMessage, PollBatch, ConnectorPipelineRow)
├── constants/      # RBAC permissions, license feature flags, provider presets, org constants, config defaults, DLP retention constants, UI-language vocabulary, avatar cap vocabulary, image-generation vocabulary/caps, scaffolding-secret guard
├── config/         # Zero-dependency root .env loader (Node-consumers only)
├── utils/          # Pure read-side helpers (sanitizeFileName, deriveDocumentName, isLocalDestination)
└── index.ts        # Barrel export: re-exports types, schemas, the connector contract, constants, config loaders, and utils
```

### Types (`src/types/`)

Domain interfaces defined in `src/types/index.ts`, `src/types/provider.ts`, and `src/types/license.ts` (the instance-license contract). The barrel exports:

- `Project`
- `SourceCitation`, `normalizeSource`
- `ChunkMetadata`
- `SettingsEntry`
- `EntityType` (25 entity types: chat, project, workspace, document, user, role, mcp_connection, mcp_catalog_entry, dlp, archive, archive_page, archive_import, ocr_job, synthesis_run, wiki_edit, backup_destination, backup_job, provider, memory, skill, upload_draft, chat_connector, widget, quota, system_config)
- `LicenseInfo`, `InstanceLicenseSource`, `InstanceLicenseRejectReason`, `InstanceLicenseStatus`
- `Widget`, `WidgetUserGrant`, `WidgetQuotaRow`, `WidgetLead`, `DailyWidgetAnalytics`, `TopicDistribution`
- `ChatExportData`, `ChatExportItem`, `ChatExportMessage`, `ChatImportPreview`
- `Provider`, `ProviderModel`, `ProviderConfig`, `ProviderPreset` (re-exported from `src/types/provider.ts`)

The file also still declares legacy entity interfaces (`Role`, `RoleWithPermissions`, `User`, `UserWithRoles`, `Workspace`, `Chat`, `ChatMessage`, `ChatMessageMetadata`, `Document`, `DocumentChunk`, `ApiKey`, `SystemConfigEntry`, `EventLog`, `WidgetWorkspace`, `WidgetSession`, `WidgetEvent`, `WidgetAnalyticsResponse`, `BackupDestination`, `BackupJob`, `BackupLog`, and the provider/backup enums), but they are no longer exported from the barrel.

**`SourceCitation`** is the citation supertype shared by chat metadata, SSE `citations` events, and export payloads. Its `source` field is a 6-value producer union — `"rag" | "archive" | "tool" | "web" | "memory" | "workspace"` — where `"workspace"` is a legacy alias retained for backward compatibility with persisted data. The pure read-side helper `normalizeSource()` maps the legacy alias `"workspace"` → canonical `"rag"` at the producer boundary (display/telemetry only; no write-side mutation).

### Schemas (`src/schemas/`)

Zod schemas for request/response validation. Many schema files export both the `z.object()` schema and an inferred `*Input` type (some define their inferred types — and occasionally helper schemas — privately without exporting them). 46 schema files total:

- `agency.schema.ts` — Agency sub-user contracts: `createSubUserSchema`, `resetSubUserPasswordSchema`, `updateSubUserSchema` and their inferred input types
- `archive.schema.ts` — Page-slug contract `SLUG_PATTERN`/`SLUG_MESSAGE` plus `createArchiveSchema`, `updateArchiveSchema`, `createFromTemplateSchema`, `createPageSchema`, `updatePageSchema`, `archiveSearchQuerySchema`, `archiveConfigSchema`, `archiveSchemaTemplateSchema`, `copyToArchiveRequestSchema`, `copyToArchiveBatchRequestSchema`; `updateArchiveConfigSchema` and `archiveLocalLLMConfigSchema` are file-private (the `ArchiveLocalLLMConfig` type is exported)
- `authLifecycle.schema.ts` — Auth lifecycle contracts: `forgotPasswordSchema`, `resetPasswordSchema`, `mailTestSchema` (barrel-exported) and `updateMailConfigSchema` (exported from the source module only, not re-exported through the barrel)
- `auth.schema.ts` — `loginSchema`, `registerSchema`, `adminRegisterSchema`, `adminResetPasswordSchema`, `changePasswordSchema`, `setInitialPasswordSchema`, `updateUserSchema`
- `backup.schema.ts` — Backup destination config schemas (`local`, `s3`, `s3_compatible`, `sftp` exported from the source module; `google_drive`, `dropbox`, `ftp`, and `email` file-private), `createBackupDestinationSchema`, `updateBackupDestinationSchema`, `backupDestinationIdParamSchema`, restore schemas (`restoreRequestSchema` with a `selective: "db" | "files" | "complete"` enum; the response helpers are file-private), and backup-log schemas (`backupLogIdParamSchema`, `backupLogListQuerySchema`; status/response helpers are file-private). The six runtime schemas and their inferred `*Input` types are re-exported through the barrel for the private enterprise repo (`@enterpriseConsumed`)
- `backupJob.schema.ts` — Backup job CRUD split out of `backup.schema.ts`: `frequencySchema` (daily/weekly/monthly/manual), `createBackupJobSchema`, `updateBackupJobSchema`, `toggleBackupJobSchema`, `backupJobIdParamSchema`
- `chat.schema.ts` — `chatRequestSchema`, `chatListQuerySchema`, `messagesQuerySchema`, `renameChatSchema`, `updateChatModelSchema`, `linkArchiveSchema`, `widgetLinkArchiveBodySchema`, `createFolderSchema`, `updateFolderSchema`, `moveChatSchema`, `editMessageSchema`, plus the `AgentPlan` type. `chatRequestSchema` carries the multi-attachment seam: additive-optional `attachedDocumentIds` (max 5 UUIDs, authoritative when present) alongside legacy `attachedDocumentId` (single-id fallback when the array is absent) and `attachedArchiveIds` (max 5). It also exports `createChatSchema`, `sendMessageSchema` and `updateChatSchema`, which are not re-exported through the barrel; `updateWorkspaceAgentConfigSchema`, `agentPlanStepSchema`, `chatExportQuerySchema` and `chatImportPreviewSchema` are file-private
- `chatRetention.schema.ts` — `chatRetentionSchema` (requires `confirmDataLoss: true` for the chat retention write contract)
- `config.schema.ts` — Settings contracts: `configKeySchema` (the settings-key enum), `bulkSetConfigSchema`, `orgIdQuerySchema`, `vectorDbTestSchema`, `languagePolicySchema` (strict global UI-language write contract), `avatarCapSchema` (strict global profile-image cap write contract; `maxSizeKb: null` resets to the ENV/default resolution chain), plus the `ConfigKey`/`SetConfigInput`/`LanguagePolicyInput`/`AvatarCapInput` types (`setConfigSchema` is defined and exported in-file but not re-exported through the barrel)
- `connector.schema.ts` — External chat-connector contracts: `connectorPlatformSchema` (`telegram`/`discord`/`slack`/`whatsapp`), `connectorPollModeSchema` (`polling`/`webhook`), `createConnectorSchema`, `updateConnectorSchema`, `validateTokenSchema`, `webhookSetupSchema`, `connectorIdParamSchema` (both enums are exported from the source module but not re-exported through the barrel)
- `dlp.schema.ts` — DLP pattern configuration: `createDlpPatternSchema`, `updateDlpPatternSchema`, `testPatternSchema`, `dlpPatternIdParamSchema`, plus the `DlpPatternResponse` type
- `dlpDocumentScan.schema.ts` — Document-PII scan/unmask pipeline: `DLP_ENTITY_CLASSES`, `dlpScanJobPayloadSchema`, eval result schemas (`dlpEvalResultSchema`, `dlpEvalRunResponseSchema`; the no-run/full arms are file-private), `dlpBackfillRequestSchema`/`dlpBackfillResponseSchema`, `dlpUnmaskQuerySchema`, `nerResponseSchema`, plus the exported `DlpEntityClass`, `DlpScanJobPayload`, `DlpEvalClassRow`, `DlpEvalResult`, `DlpEvalRunResponse`, `DlpBackfillResponse` and `NerResponse` types (`dlpEntityClassSchema` is exported from the source module but not re-exported through the barrel)
- `document.schema.ts` — `documentTypeSchema`, `uploadDocumentSchema`, `processDocumentSchema`, `youtubeTranscriptSchema`, `bulkDeleteDocumentsSchema`, `updateDocumentTextSchema`, `documentListQuerySchema`
- `env.schema.ts` — Shared env-config surface (server + collector): `embeddingProviderSchema`, `vectorDbProviderSchema`, `ollamaKeepAliveSchema`, `milvusUrlSchema`, plus `EMBEDDING_PROVIDERS` / `VECTOR_DB_PROVIDERS` constant lists
- `eventLog.schema.ts` — Event-log query contract: `EVENT_LOG_SORT_KEYS`, `EVENT_LOG_SORT_DIRECTIONS`, `eventLogQuerySchema` plus the `EventLogSortKey`/`EventLogSortDir`/`EventLogQuery` types (consumed by the private enterprise event-logs route)
- `filter.schema.ts` — `updateFilterSchema` (filter plugin admin API)
- `graphWiki.schema.ts` — `graphWikiTriggerSchema` (POST /api/synthesis/trigger-graph-wiki request shape)
- `htmlSnippet.schema.ts` — HTML snippet contracts: `htmlSnippetCreateSchema` (name 1-100 chars, html up to 20000) and `htmlSnippetUpdateSchema` (the same fields, both optional)
- `image.schema.ts` — Image-generation contracts (Phase 263): the closed vocabularies `imageEngineSchema` (`openai`/`gemini`/`a1111`), `imageJobStatusSchema` (`queued`/`running`/`succeeded`/`failed`/`cancelled`), `imageErrorCodeSchema` (10 typed `image.*` codes), the request body `imageRequestSchema` (required non-empty `chatId`, optional width/height pair bounded to 64-4096, prompt/steps/cfgScale caps), the requestId-only pg-boss payload `imageJobPayloadSchema`, the polling shapes `imageStatusRowSchema`/`imageStatusResponseSchema`/`imageCancelResponseSchema`, the catalog/gallery shapes (`imageModelCatalogEntrySchema`, `imageModelCatalogSchema`, `imageGalleryRowSchema`, `imageGalleryQuotaSchema`, `imageGalleryListResponseSchema`), and `imageSettingsSchema` (`strictObject`: `retentionDays` where `null` = keep forever, `quotaMb` where `null`/`0` = unlimited)
- `ingest.schema.ts` — Collector↔server ingestion contract: `IngestChunkSchema`, `IngestResponseSchema`, `IngestStatusCallbackSchema`, `ReembedRequestSchema`, `WikiPagesIngestSchema`, `RagMetadataFilterSchema` (+ `ragFilterDocumentTypeSchema`, `HybridSearchFilters` type), `IngestQueryRequestSchema`, `RerankRequestSchema`, `IngestDeleteRequestSchema`, `IngestUploadBodySchema`, `archivePageParseRequestSchema`, `archivePageParseCallbackSchema`; the `safeIdSchema` allowlist regex (`A-Za-z0-9_:-`) and `ReembedChunkSchema` are file-private
- `license.schema.ts` — `licensePayloadSchema` (JWT payload shape inside a license token), `setInstanceLicenseSchema`, and the `LicensePayload` type
- `mcpConnection.schema.ts` — `createMcpConnectionSchema`, `updateMcpConnectionSchema`, `toggleMcpConnectionSchema`, `mcpConnectionIdParamSchema`, `mcpCatalogEntryIdParamSchema`, `installMcpServerSchema`, `uninstallMcpServerSchema`, `mcpHeadersSchema`, `mcpMarketplaceQuerySchema` (workspace-scoped `workspaceId` query guard for the marketplace catalog list/detail reads; the workspace id is validated here and authorized in the route before any connection lookup), the OAuth helpers `oauthStatusSchema`/`oauthStartResponseSchema`, and the catalog-entry schemas `createMcpCatalogEntrySchema`/`updateMcpCatalogEntrySchema` (file-private `healthStatusSchema` / `verificationTierSchema` enums)
- `mcpPins.schema.ts` — `createMcpPinSchema`, `chatIdParamSchema`, `mcpPinIdParamSchema`
- `memory.schema.ts` — Per-user-per-workspace memory: `createMemorySchema`, `updateMemorySchema`, `memoryIdParamSchema`, `memoryExportQuerySchema`, `memoryListQuerySchema`, plus the auto-extraction JSON ops gate `memoryOpsSchema` / `validateMemoryOperations` and the `MemoryOp` type. `memoryTypeSchema` (`user` | `context`), `memorySensitivitySchema`, `dottedPathSchema`, and `memoryOpSchema` are file-private
- `ocr.schema.ts` — `ocrJobRequestSchema`, `urlIngestionRequestSchema`, `ocrJobApproveSchema`, `ocrJobRejectSchema`, `ocrPageResultSchema`, `ocrJobResultSchema`, `ocrPreviewRequestSchema`, `ocrPreferencesSchema`, `ocrPageRetryRequestSchema`, `OCR_MODE_VALUES` (`text`/`table`/`figure`/`generic`) and `OCR_CUSTOM_INSTRUCTIONS_MAX` (10_000), plus the `OcrModelConfig`/`OcrPageRetryRequest` types (file-private: `batchOcrJobRequestSchema`, `ocrModelConfigSchema`, `ocrModelCatalogSchema`, `ocrUnknownModelErrorSchema`)
- `organization.schema.ts` — Org membership: `roleInOrgSchema` (owner/admin/member, enum-as-string from `ROLE_IN_ORG_VALUES`); the `RoleInOrg` value type lives in `constants/organization.ts`
- `personalWorkspace.schema.ts` — `createPersonalWorkspaceSchema` (personal workspace provisioning)
- `pluginManager.schema.ts` — Plugin-manager contracts: `pluginRowSchema` (secrets-stripped serialized row — `licenseKeyEncrypted`/`packageJson` are never exposed), `pluginListResponseSchema`, `costEnforcementPostureSchema` (degradation posture only — `mode` `provider`/`community-noop`/`partial`, `providerPresent`, `missingMembers`, `warningLatched`; never an amount, principal, secret or plugin path), `updatePluginSchema`, `setPluginLicenseSchema`, `verifyPluginLicenseSchema`, `pluginIdParamSchema`, plus the `PluginRow`/`PluginListResponse`/`CostEnforcementPosture` types
- `plugin.schema.ts` — Plugin contracts (structural interfaces only — no express/prisma imports, per the zero-dep rule; the only imports are `zod`, in-package vocabularies, and Node builtin *types*). v1/v2 contract: `PluginContext`, `EnterprisePlugin`, `SaaSPluginContext extends PluginContext` and `SaaSPlugin` (`API_VERSION = 2` is the SaaS loader gate; `enterpriseLoader` keeps accepting v1), `AuditLog`, `AuditLogEvent`, `ConfigKeyValidator`, `MinimalPrismaClient`, `MinimalExpressApp`, `MinimalLogger`, `PluginScheduler`, the Part I hook interfaces (`BillingProvider`, `QuotaEnforcer`, `PlanResolver`, `TenantProvisioner`), and the billing-stamp IoC contract `BilledCostStamper`. The `BillingProvider` slot is the cost-enforcement seam: ten optional operations (`getCostTierCatalog`, `resolveCostQuota`, `reserveUsageHold`, `reserveCostQuota`, `settleCostHold`, `resetCostQuota`, `voidExpiredHolds`, `buildCostBalance`, `attachHoldToDocument`, `findPendingHoldByDocumentId`) over structural, Prisma-free input/result contracts (`CostResolutionInput`, `CostQuotaResolutionInput`, `CostLimitResolution`, `CostQuotaBreach`, `CostReserveVerdict`, `UsageReserveVerdict`, `UsageReserveInput`, `SettleHoldOptions`, `CostBalanceInput`/`CostBalanceResult`, `CostResetInput`/`CostResetResult`, `PendingDocumentHold`); a missing member degrades per member to the Community no-op. Additive optional v2 seams (`API_VERSION` stays 2 and no `acceptedApiVersions` list moves): `SaaSPluginContext.prismaUnscoped` (the unextended Prisma singleton for cross-tenant reads — deliberately SaaS-only), `registerTenantResolver?` + the callable `TenantResolver`, `registerLoginGuard?` + `LoginGuard`/`LoginGuardVerdict` (`allow`/`challenge`/`deny`), `getSessionUser?`, and `registerTenantDataPurger?` + the core-owned `TenantDataPurger`/`PurgeStepId`/`PurgeStepResult`/`TenantPurgeManifest` contract. The shared plugin-asset credential spellings `PLUGIN_ASSET_COOKIE_NAME` (`plugin_assets`) and `PLUGIN_ASSET_COOKIE_PATH` (`/api/plugin-assets`) live here too. v3 contract: `WebStudioPlugin` (`apiVersion: 3` literal, deliberately not the shared `API_VERSION`; the facade hardcodes `acceptedApiVersions: [3]`), `WebStudioPluginContext`, `UpgradeHandler`, `UpgradeMatch`, and the plugin-skill seam `PluginSkillParams`/`PluginSkillResult`/`PluginSkillDefinition`. Frontend delivery seam (additive — `API_VERSION` does not move): `FRONTEND_SLOTS`, `frontendSlotSchema`, `frontendModuleEntrySchema`, `pluginFrontendManifestSchema`, `parsePluginFrontendManifest`, `PluginFrontendManifest`, the slot-prop types `FrontendSlotProps` / `FrontendWidgetFormSectionProps` / `FrontendChatMessageProps` / `FrontendChatCost`
- `postProcessing.schema.ts` — `autoTagsSchema` (LLM JSON output validation for auto tags + follow-up suggestions), `batchedPostProcessingSchema`
- `project.schema.ts` — `createProjectSchema`, `updateProjectSchema`
- `provider.schema.ts` — `providerTypeSchema`, `endpointTypeSchema` (`openai`/`anthropic`/`gemini` for generic endpoints), `createProviderSchema`, `updateProviderSchema`, `probeProviderSchema` (authenticated dry-run discovery body; requires a non-empty `apiKey`), `updateProviderModelSchema`, `PROVIDER_MODEL_MAX_TOKENS_LIMIT` (1,000,000 — the per-model output cap enforced by `updateProviderModelSchema`), `updateModelPricingSchema`, `costSchema`, `chatCostResponseSchema`, `todayCostResponseSchema`, `providerPresetIdParamSchema`, `installProviderPresetSchema`, and the `ProviderType`/`EndpointType` types. `resetModelPricingSchema` is exported from the source module only, not re-exported through the barrel; `chatModelOverrideSchema` is file-private
- `quota.schema.ts` — Quota-engine contracts: `quotaKindSchema`, `QUOTA_BREACH_KINDS`, `quotaBreachKindSchema`, `quotaBreachPayloadSchema`, `quotaCostBreachPayloadSchema`, `costQuotaPresetSchema`, `quotaTierNameSchema`, `quotaTierCatalogSchema`, `quotaTierEntrySchema`, `updateQuotaInputSchema`, `manualResetSchema`, `quotaPresetSchema`, `quotaUsageSchema`, plus the `quotaBreach()` constructor and `isQuotaBreachPayload()` guard (and the `QuotaBreachPayload`/`QuotaTierEntry`/`UpdateQuotaInput`/`QuotaUsage` types)
- `role.schema.ts` — `createRoleSchema`, `updateRoleSchema`, `roleIdParamSchema`, `roleSectionVisibilitySchema`, plus the file-level `grantWorkspaceAccessSchema` and `grantProjectAccessSchema` (not barrel-exported and no external consumer — the route-consumed grant bodies live in `workspaceAccess.schema.ts`); `assignRoleSchema` is exported from the source module and re-exported through the barrel
- `skill.schema.ts` — Custom prompt skills: `createSkillSchema`, `updateSkillSchema`, `testSkillSchema`, `skillIdParamSchema`, `RESERVED_SLUGS`, `RESERVED_SLUG_PREFIXES`; `skillCallSchema` is exported from the source module only (imported directly by `chat.schema.ts`), and the slug regex, prompt-template placeholder validation, and tool-call/syntax-marker guards are file-private
- `sso.schema.ts` — Enterprise SSO and LDAP: `saveSsoConfigSchema`, `ssoConfigResponseSchema` (client secret is plaintext on input only; the response exposes `clientSecretConfigured: boolean`), `ldapLoginSchema`, `ldapMapRowSchema`, `ldapMapPutSchema`, the pure `getOidcProviderFromDiscoveryUrl()` helper, and the `SaveSsoConfigInput`/`SsoConfigResponse`/`SsoStatusResponse` types
- `synthesis.schema.ts` — `synthesisApproveRejectSchema`, `synthesisTriggerSchema`, `renameSynthesisRunSchema` and the exported types `SynthesisPreview` / `SynthesisConfidence` (the status/confidence enums are file-private)
- `system.schema.ts` — `initializeSchema`, `InitializeInput`
- `toolCall.schema.ts` — `nativeToolCallSchema` (normalized ollama-js `tool_calls[]` dispatch shape)
- `uploadDraft.schema.ts` — Upload draft pipeline: `createUploadDraftSchema`, `createUploadDraftUrlSchema`, `assignDraftSchema`, `cancelDraftLegSchema`, `renameUploadSchema`, `DEFAULT_UPLOAD_SIZE_MB`, `setUploadSizeLimit`, plus the `AssignDraftInput`/`DraftDestination` types (file-private: `draftDestinationSchema`, `draftMimeTypeSchema`, `UPLOAD_DRAFT_STATUSES`, `uploadDraftStatusSchema`)
- `userModels.schema.ts` — Per-user model-layer contracts: `setCloudModelModeSchema`, `userModelAccessSchema`, `setUserModelPricingSchema`, `copyUserPricingSchema`, `userProviderKeySchema`, `perMillionToPerToken()` and their inferred input types
- `widget.schema.ts` — `createWidgetSchema`, `updateWidgetSchema`, `widgetChatRequestSchema`, `widgetSessionCreateSchema`, `widgetSessionIncrementSchema`, `widgetConfigResponseSchema`, `widgetSessionResponseSchema`, `widgetSearchRequestSchema`, `widgetLeadSubmitSchema`, `widgetAnalyticsQuerySchema`, `widgetWorkspaceArchiveFilterSchema`, `widgetUsersSetSchema`, `widgetQuotaSetSchema`, `widgetOwnerUserSearchSchema`, `widgetCreditsSchema`, `widgetContactOptionsSchema`, `isHttpUrl`, `isPlausibleWidgetLocale`, `WIDGET_LOCALES` (8 locales: en, de, es, fr, it, ru, zh, pt — mirroring the frontend shipped locales in `packages/frontend/src/i18n/resources.ts`) and the pure read-side helpers `resolveWidgetTexts()` / `resolveSuggestedQuestions()` (merge order is `{ ...texts.en, ...texts[fallbackLocale], ...texts[locale] }`, then legacy scalar defaults are applied after the blob — so exact locale > fallbackLocale > en > legacy scalars). The same module owns the client-side chat-memory window vocabulary — `CHAT_MEMORY_MODES` (`never`/`hours`/`days`/`session`), `CHAT_MEMORY_HOURS_MAX` (720), `CHAT_MEMORY_DAYS_MAX` (365), the pure `normalizeChatMemoryMode()` / `resolveChatMemoryValue()` helpers, and the `ChatMemoryMode` type — and the barrel also exposes the derived types `WidgetConfigResponse`, `WidgetConfigResponseInput`, `WidgetCredits`, `WidgetContactOptions`, `WidgetSuggestedQuestions`, `WidgetLocalizedTexts` and `WidgetWorkspaceArchiveFilterInput`. `widgetLocaleSchema`, `widgetTriggerConfigSchema`, `widgetLeadCaptureSchema`, `widgetLeadExportQuerySchema` are file-private
- `widgetBlock.schema.ts` — Loader→browser block contract: `widgetBlockSchema` (deliberately permissive so an old block still parses), `parseWidgetBlock()`, `toWidgetClientPosition()`, and the `WidgetBlock` type
- `wiki.schema.ts` — `wikiWritePreviewSchema`, `wikiWriteApproveRejectSchema`, `wikilinkResolveSchema`, `wikiDistillSchema`, `mergePagesSchema` (file-private `wikiQueryParamsSchema`)
- `workspace.schema.ts` — `createWorkspaceSchema`, `updateWorkspaceSchema`, `permanentDeleteWorkspacesSchema`
- `workspaceAccess.schema.ts` — Workspace access grants: `grantWorkspaceAccessRouteSchema`, `bulkGrantWorkspaceAccessSchema`, `projectAccessBodySchema`

### Constants (`src/constants/`)

- `permissions.ts` — `PERMISSION_NAMES` (**49 RBAC permission strings**; the newest addition is `image:generate`, after `webstudio:read`/`webstudio:write`, `privacy:ledger:read`, `widget:manage`, `eventlog:read` and `analytics:read`), `permissionNameSchema`, `PermissionName` type, `MENU_SECTIONS` (16 sections; `plugins` is the 15th, `webStudio` the 16th and latest), `menuSectionSchema`, `MenuSection` type, `DEFAULT_ROLE_MENU_SECTIONS`, `DEFAULT_ROLES` (bundles the internal admin/user/cloud/agency role definitions), `CONFIG_DEFAULTS` (DB-configurable setting defaults), `SETTINGS_TAB_PERMISSIONS` + the settings sub-section visibility/modify lattice constants (`SETTINGS_SECTION_MODIFY_PERMISSIONS`, `SETTINGS_SUBSECTION_PERMISSIONS`, `SETTINGS_SUBSECTION_PARENT`, `SETTINGS_SUBSECTION_KEYS`, `SETTINGS_SUBSECTION_MODIFY_DOMAIN`, `NON_ADMIN_SETTINGS_READ_KEYS`), and the delegation helpers `DELEGATION_DENYLIST` / `isDelegatable()`
- `license.ts` — `FEATURE_FLAGS` (**16 feature flags**: enterprise-only flags + numeric limits including `max_skills`, `max_users` (seat limit), `saas_pricing_markup`, `web_studio_enabled` (the explicit Web Studio tier gate) and `image_generation` (Phase 263 — Community true by decision); commodity flags were removed) + the regression-pin guard duty in `featureFlags.test.ts`, `FeatureFlag` type, `COMMUNITY_FEATURE_DEFAULTS`, `ENTERPRISE_FEATURE_DEFAULTS`. `LicenseTier` is declared in `src/types/license.ts` and re-exported from the package barrel (`LICENSE_TIERS` does not exist)
- `dlp.ts` — DLP unmask-history retention contract: `DLP_UNMASK_RETENTION_DEFAULT_DAYS` (365), `DLP_UNMASK_RETENTION_MIN_DAYS` (90 — a hard floor with no off-switch; `0` does not mean "never prune"), `DLP_UNMASK_RETENTION_MAX_DAYS` (3650), and the canonical integer parsers `parseCanonicalRetentionDays()` / `parseUnmaskRetentionDays()` shared by the server resolver and the settings panel so their clamp and `min` can never disagree. The setting key `DLP_UNMASK_RETENTION_DAYS` is seeded as an empty sentinel in `CONFIG_DEFAULTS` so a `process.env` override is never shadowed; an empty/non-numeric value resolves to the 365-day default
- `organization.ts` — Default-org tenancy constants: `DEFAULT_ORG_ID` (fixed all-zero UUID, the air-gap tenancy root), `ROLE_IN_ORG_VALUES` (owner/admin/member), `RoleInOrg` type. `DEFAULT_ORG_ID` is re-exported through `constants/index.ts`; `ROLE_IN_ORG_VALUES` is consumed only by `schemas/organization.schema.ts` and is deliberately not in the barrel
- `providerPresets.ts` — `PROVIDER_PRESETS` (18 one-click LLM provider catalog entries: 14 OpenAI-compatible (including Xiaomi MiMo), 1 Local (LM Studio), 1 Native (Gemini), 2 OAuth (manual: GitHub Copilot, Copilot ACP)), `PROVIDER_VERIFICATION_MAX_AGE_DAYS` (90 — how long a probe-verified preset stays verified), and the exported `ProviderPresetCategory` / `ProviderPresetVerification` types (the category list itself is file-private)
- `uiLanguages.ts` — Instance UI-language vocabulary (Phase 255, LANG-01/LANG-03): `UI_LANGUAGE_CODES` (canonical ordered 8-code tuple — `it`, `en`, `es`, `fr`, `de`, `pt`, `ru`, `zh`, the order of the language menu), the fail-open resolvers `resolveUiLanguagePolicy(rawEnabledCsv, rawDefault)` (trim + lowercase forgiving read path) and `normalizeUiLanguagePolicy(rawEnabled, rawDefault)` (defence-in-depth for untrusted client payloads), `formatUiLanguageCsv(codes)` for the write seam, plus the `UiLanguageCode` / `ResolvedUiLanguagePolicy` types. Empty or fully unknown input resolves to all 8 codes; a default outside the enabled set falls back to `it` when enabled, else the first enabled code. The write path is strict (`z.enum(UI_LANGUAGE_CODES)` in the config schema) and rejects uppercase/unknown codes with a 400
- `avatar.ts` — Profile-image size-cap vocabulary (Phase 259, PROF-01): `DEFAULT_AVATAR_MAX_SIZE_KB` (512), `AVATAR_MAX_SIZE_FLOOR_KB` (64), `AVATAR_MAX_SIZE_CEILING_KB` (5120 = 5 MiB), and the one parse/clamp/resolve/bytes chain — `parseAvatarMaxSizeKb(raw)` (canonical decimal integers only, sign accepted so negatives clamp up), `clampAvatarMaxSizeKb(kb)`, `resolveAvatarMaxSizeKb(raw)` (DB > ENV > 512 KB; unparseable → default, out-of-range → clamped), `avatarMaxBytesFromKb(kb)`. The server wall, the public `auth-config` payload and the settings panel read this one source
- `image.ts` — Image-generation vocabulary and caps (Phase 263, IMG-01/IMG-02/IMG-06): the closed families `IMAGE_ENGINES` (`openai`/`gemini`/`a1111`), `IMAGE_JOB_STATUSES` (`queued`/`running`/`succeeded`/`failed`/`cancelled`), `IMAGE_ERROR_CODES` (append-only `image.*` typed family, including `image.quota_exceeded`), the MIME allowlist `IMAGE_ALLOWED_FORMATS` (`image/png`, `image/jpeg`, `image/webp`), the declared `IMAGE_MODERATION_POLICY` (`provider_refusal_only` — no local classifier in v1), and the caps shared by server adapters and composer: `IMAGE_MAX_COUNT` (4), `IMAGE_MAX_PROMPT_CHARS` (4000), `IMAGE_MAX_NEGATIVE_PROMPT_CHARS` (2000), `IMAGE_MAX_RESPONSE_BYTES` (25 MiB), `IMAGE_MAX_DISCOVERED_MODELS` (500), `IMAGE_MAX_PIXELS` (4096 × 4096), `IMAGE_MIN_DIMENSION`/`IMAGE_MAX_DIMENSION` (64/4096), `IMAGE_MAX_STEPS` (150), `IMAGE_MAX_CFG_SCALE` (30)
- `secrets.ts` — Scaffolding-secret guard (SEC-06): `PLACEHOLDER_SECRETS` (the two scaffold values the compose files and `.env.example` ship for `JWT_SECRET`/`COLLECTOR_SECRET`), `isPlaceholderSecret(value)` (whitespace-trimmed membership test), and `allowsPlaceholderSecrets(nodeEnv, allowFlag)` (fail-closed — honours the override only when `NODE_ENV` is explicitly `development` or `test`). Server and collector both import this module and reject the placeholders at boot in production; neither re-declares the set. Browser-safe by design (no Node imports)

### Config loaders (`src/config/`)

- `loadEnv.ts` — Zero-dependency root `.env` loader: `loadRootEnv()`, `findRepoRoot()`, `resolveRootEnvPath()`, `RootEnvResult`. Walks up from the calling directory to the repo root (marker: `pnpm-workspace.yaml`), reads the root `.env` and fills keys absent from `process.env` (precedence: `process.env` > root `.env` > Zod default; presence — never truthiness — defines a key). Uses only `node:fs` + `node:path` — the frontend aliases this barrel's SOURCE into the browser bundle, so a third-party parser import would drag `node:fs` into the browser graph (pinned by a guard test in `loadEnv.test.ts`). Never throws, never exits; a missing marker is a graceful no-op (Tauri packaged layout, containers via compose `env_file`)

### Utils (`src/utils/`)

- `fileName.ts` — `sanitizeFileName(name, fallback?)`: single source of truth for filename sanitization across server, collector, and frontend. Strips spaces, path separators, control characters, non-ASCII characters, and traversal sequences; preserves a lowercase extension; caps at 255 chars.
- `naming.ts` — `deriveDocumentName(source, kind)` (plus `isGenericPlaceholder()`, the `DocumentNameKind` union and `DocumentNameSource`): the single, pure seam for document/page display-name derivation. It covers upload/connector/OCR/URL/synthesis/archive-import kinds, preserves the exact source filename for file-derived documents, rejects generic placeholders, and never calls an LLM (`llmTitle` is caller-supplied only). `sanitizeFileName` remains the authority for path-safety surfaces.
- `localDestination.ts` — `isLocalDestination(url)`: pure, no-DNS destination classifier for the privacy ledger. Loopback, RFC1918, link-local, docker-style single-label service hostnames, `.local` mDNS names and non-http(s) strings are local; everything public is online. Cloud-model awareness (an Ollama `:cloud` model rides the local daemon but relays to the cloud) is a separate ledger concern above this classifier.

### Connectors (`src/connectors/`)

- `platformAdapter.ts` — Cross-repo connector contract shared with the enterprise connectors module: `PlatformAdapter`, `IncomingMessage`, `PollBatch`, `ConnectorPipelineRow`.

## Usage

Import from the package barrel — types, schemas, the connector contract, most constants, the config loaders, and the utils are re-exported from `src/index.ts`. Two caveats:

- `FEATURE_FLAGS` is **not** re-exported through `constants/index.ts`; import it via a relative path to `src/constants/license.ts` within the monorepo. `LicenseTier` is importable from `@simmetric-chat/shared` (declared in `src/types/license.ts`); there is no `LICENSE_TIERS` symbol.
- A few schemas are exported only from their source module and not re-exported through the barrel (for example `setConfigSchema`, `sendMessageSchema`, `createChatSchema`, `updateChatSchema`, `grantWorkspaceAccessSchema`, `grantProjectAccessSchema`). They can be imported from the source file when needed, but the barrel does not expose them. There are no package subpath exports (`exports` exposes only `"."`).

```ts
import { z } from "zod";
import { loginSchema, type LoginInput } from "@simmetric-chat/shared";
import { PERMISSION_NAMES } from "@simmetric-chat/shared";
import { FEATURE_FLAGS } from "../shared/src/constants/license"; // relative path — no subpath export
import { loadRootEnv } from "@simmetric-chat/shared";
import { sanitizeFileName, deriveDocumentName, isLocalDestination } from "@simmetric-chat/shared";

// Validate with safeParse (never parse) so bad input returns 400, not 500
const result = loginSchema.safeParse({ email: "a@b.c", password: "secret" });
if (result.success) {
  const input: LoginInput = result.data;
}
```

`loadRootEnv` / `findRepoRoot` are for Node consumers only (server, collector, widget) — the browser bundle must never value-import them or `node:fs` enters the graph (pinned by a guard test).

## Key Conventions

- **No business logic** — This package contains only types, schemas, constants, and pure helpers. It must never import runtime dependencies other than `zod` (the config loader's `node:fs`/`node:path` are Node builtins, allowed for the `config/` directory only).
- **No circular dependencies** — `shared` is the leaf node in the monorepo dependency graph. It must not import from `server`, `collector`, `frontend`, or `widget`.
- **Barrel exports** — `src/index.ts` re-exports from `types`, `schemas`, `connectors/platformAdapter`, `constants`, `config/loadEnv` (explicit named exports), and the `utils` modules (`fileName`, `naming`, `localDestination`). The `types/`, `schemas/`, and `constants/` subdirectories maintain their own `index.ts` barrel files (`src/utils/` and `src/config/` have none).
- **Schema naming** — Files use `camelCase.schema.ts` (e.g., `auth.schema.ts`). Inferred types use the schema name without "Schema" plus an `Input` suffix (e.g., `loginSchema` -> `LoginInput`).

## How to Add New Shared Types or Schemas

1. Create or edit the relevant file in `src/types/` or `src/schemas/`.
2. Export the schema and its inferred type:
   ```ts
   export const myFeatureSchema = z.object({ name: z.string().min(1) });
   export type MyFeatureInput = z.infer<typeof myFeatureSchema>;
   ```
3. Re-export from the subdirectory `index.ts` (e.g., `src/schemas/index.ts`).
4. Run `pnpm typecheck` and `pnpm test` from the monorepo root to ensure downstream packages compile.
5. If the shared package gained a NEW file, note that sibling `file:` snapshots (simmetric-enterprise, simmetric-saas) can go stale — see the shared `AGENTS.md` gotcha (run `pnpm install` there before starting docker).

## Monorepo Dependency Graph

`shared` is the only cross-package import. All other packages import from it, but never the reverse:

```
shared <- server
shared <- collector
shared <- frontend
shared <- widget
```

The Turborepo build pipeline enforces this: `shared` must build before any consuming package. Server and collector jest configs map `@simmetric-chat/shared` to `shared/dist/index.js`, while the widget's jest config maps to shared **source** (`../shared/src/index.ts`); at runtime, dist resolution happens via `node_modules` (no tsconfig `paths` mapping). **`pnpm --filter @simmetric-chat/shared build` is required** before server/collector build/lint/typecheck/test runs. The frontend aliases shared **source** (`../shared/src/index.ts` in vite + vitest) and does not need the build. Turbo caches downstream tasks on `^build` — after editing `src/`, rebuild shared or run via turbo, or server tests hit a stale `dist/`.

## Build

The package compiles with `tsc` to `dist/` — `target: ES2022`, `module: commonjs`, `strict` plus `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, and `declaration`/`declarationMap`/`sourceMap` enabled (see `tsconfig.json`):

```bash
pnpm --filter @simmetric-chat/shared build      # tsc → dist/
pnpm --filter @simmetric-chat/shared dev        # tsc --watch
pnpm --filter @simmetric-chat/shared typecheck  # tsc --noEmit
pnpm --filter @simmetric-chat/shared lint       # eslint src/
```

`build` emits `dist/index.js` and `dist/index.d.ts`, which `main`/`types` and the single `"."` export point at. Server, collector, and widget consume that `dist/` output; the frontend consumes `src/` through its Vite/vitest aliases and does not need the build.

## Testing

```bash
# Run tests for this package only
pnpm --filter @simmetric-chat/shared test
```

Tests run under Jest 30 with the `@swc/jest` transformer (`jest.config.js`: `testEnvironment: node`, `testMatch: **/__tests__/**/*.test.ts`). They are co-located in `src/__tests__/` (36 test files) — key suites:
- `agencySchema.test.ts` — Agency sub-user schema validation
- `archiveSchemas.test.ts` — Archive schema validation
- `authLifecycleSchemas.test.ts` — Auth lifecycle schema (password reset, mail config) validation
- `avatar.test.ts` — Avatar cap resolver contract (parse/clamp/resolve/bytes bounds, negatives clamp to the floor)
- `chatSchemaAttachedArchives.test.ts` — `chatRequestSchema.attachedArchiveIds` additive-optional transport boundary + the widget structural strip
- `connectorSchema.test.ts` — External connector schema validation
- `dlpDocumentScanSchemas.test.ts` — DLP document-scan/unmask schema validation
- `envSchema.test.ts` — Env schema validation per package
- `featureFlags.test.ts` — `FEATURE_FLAGS` regression guard (removed commodity flags must not reappear)
- `fileName.test.ts` — `sanitizeFileName` contract (traversal neutralization, extension preservation, 255-char cap)
- `ingestSchemas.test.ts` — Ingest contract schema validation (incl. `chunkText` Bug B regression guard)
- `loadEnv.test.ts` — `loadRootEnv()` marker-walk resolution, merge behavior, and the browser-barrel guard
- `localDestination.test.ts` — `isLocalDestination()` classifier (loopback, RFC1918, link-local, single-label service names, `.local`, non-http strings local; public destinations online)
- `mcp-connection-schema.test.ts` — MCP connection schema validation (incl. the write-only static credential arm for `authType: "static"`)
- `mcpHeadersSchema.test.ts` — MCP headers schema validation
- `mcpOauthSchema.test.ts` — MCP OAuth fields/refines and the OAuth status/start response schemas
- `naming.test.ts` — `deriveDocumentName()` seam (kind arms, placeholder rejection, caps)
- `ocrSchemas.test.ts` — OCR schema validation
- `pluginFrontendSchema.test.ts` — Plugin frontend delivery seam: slot vocabulary, per-entry and manifest schemas, lenient `parsePluginFrontendManifest()` behavior, and the `PluginContext`/`API_VERSION` no-move guard
- `pluginSchema.test.ts` — Plugin contracts (`API_VERSION`, `PluginContext` / `EnterprisePlugin` structural interfaces)
- `providerModelBounds.test.ts` — `updateProviderModelSchema.maxTokens` bound (accepts `PROVIDER_MODEL_MAX_TOKENS_LIMIT`, rejects one above, keeps the field optional)
- `providerPresets.test.ts` — Provider preset catalog contract pins
- `providerSchema.test.ts` — Provider schema validation
- `quotaSchema.test.ts` — Quota engine schemas, breach constructor and guard
- `schemas.test.ts` — Core schema validation and shared type assertions
- `skillSchemas.test.ts` — Skill schema validation (slug/prompt-template guards)
- `slugSchemas.test.ts` — the single shared page-slug contract (`SLUG_PATTERN`) across archive create/update and wiki preview: rejects path traversal, path separators, and uppercase
- `sourceCitation.test.ts` — `SourceCitation.source` 6-value union + `normalizeSource()` behavior
- `ssoSchemasLdap.test.ts` — SSO schema additive-widening invariant for the LDAP provider additions
- `uiLanguages.test.ts` — UI-language vocabulary and fail-open resolvers (CSV canonicalization, default fallback, write-seam formatting)
- `userModelsSchemas.test.ts` — Per-user model-layer schemas (mode flag, allowlist, pricing conversion)
- `widget-flags.test.ts` — Widget feature flag validation
- `widget-schemas.test.ts` — Widget schema validation
- `widgetBlock.test.ts` — Loader→browser block contract (permissive parse, position mapping)
- `widgetLocalization.test.ts` — `resolveWidgetTexts()` / `resolveSuggestedQuestions()` resolution chain behavior
- `widgetLocalesParity.test.ts` — `WIDGET_LOCALES` ↔ frontend shipped-locale set-parity guard (reads `packages/frontend/src/i18n/resources.ts` directly)

## License

Dual-licensed: `AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial`. See the repository [LICENSE](../../LICENSE) and [NOTICE](../../NOTICE), and [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md) for the commercial terms.
