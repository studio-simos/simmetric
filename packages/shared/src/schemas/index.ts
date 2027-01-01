// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export { loginSchema, registerSchema, adminRegisterSchema, adminResetPasswordSchema, changePasswordSchema, setInitialPasswordSchema, updateUserSchema } from "./auth.schema";
export type { LoginInput, RegisterInput } from "./auth.schema";

// Phase 249 (LOCK-03/WR-04): SLUG_PATTERN/SLUG_MESSAGE are the one page-slug
// charset contract — the barrel is the only import path server code has
// (the package export map exposes just `.`), so they must cross here or every
// sink re-declares the literal.
export { SLUG_PATTERN, SLUG_MESSAGE, createArchiveSchema, updateArchiveSchema, createPageSchema, updatePageSchema, archiveSearchQuerySchema, archiveConfigSchema, archiveSchemaTemplateSchema, copyToArchiveRequestSchema, copyToArchiveBatchRequestSchema, createFromTemplateSchema } from "./archive.schema";
export type { CreateArchiveInput, UpdateArchiveInput, CreatePageInput, UpdatePageInput, ArchiveSearchQuery, ArchiveConfigInput, ArchiveSchemaTemplateInput, ArchiveLocalLLMConfig } from "./archive.schema";

// Phase 252 (S-251-14): HTML snippet contracts moved out of the route so the
// admin surface validates against the shared barrel.
export { htmlSnippetCreateSchema, htmlSnippetUpdateSchema } from "./htmlSnippet.schema";

export { createProjectSchema, updateProjectSchema } from "./project.schema";
export type { CreateProjectInput } from "./project.schema";

// Phase 207 (CLOUD-03/04/06) — quota engine contracts
export { quotaKindSchema, QUOTA_BREACH_KINDS, quotaBreachKindSchema, quotaBreachPayloadSchema, quotaCostBreachPayloadSchema, costQuotaPresetSchema, quotaTierNameSchema, quotaTierCatalogSchema, quotaTierEntrySchema, updateQuotaInputSchema, manualResetSchema, quotaPresetSchema, quotaUsageSchema, quotaBreach, isQuotaBreachPayload } from "./quota.schema";
export type { QuotaTierEntry } from "./quota.schema";
export type { UpdateQuotaInput, QuotaUsage } from "./quota.schema";
export type { QuotaBreachPayload } from "./quota.schema";

// Phase 208 (AUTH-01/02, CLOUD-05) — auth lifecycle contracts
export { forgotPasswordSchema, resetPasswordSchema, mailTestSchema } from "./authLifecycle.schema";

export { createWorkspaceSchema, updateWorkspaceSchema, permanentDeleteWorkspacesSchema } from "./workspace.schema";

export { chatRequestSchema, renameChatSchema, updateChatModelSchema, linkArchiveSchema, widgetLinkArchiveBodySchema, createFolderSchema, updateFolderSchema, moveChatSchema, editMessageSchema, chatImportPreviewSchema, chatListQuerySchema, messagesQuerySchema, chatSearchQuerySchema, chatSearchResultSchema, chatSearchResponseSchema } from "./chat.schema";
export type { AgentPlan, ChatSearchResult, ChatSearchResponse } from "./chat.schema";

// Phase 190 (SKIL-01..05) — custom prompt-template skill contracts +
// the skillCall transport schema consumed by chat.schema.ts. The
// skill-internal schemas (promptSkillConfigSchema, skillInputSchemaSchema,
// skillScopeSchema, slugSchema, SPOTLIGHT_DELIMITER_MARKERS) and their
// inferred types are NOT re-exported here (knip sweep, quick-260921-o5z):
// they have no consumer outside skill.schema.ts — its own schema
// compositions and z.infer keep them alive in-file. skillCallSchema also
// stays barrel-less: chat.schema.ts imports it directly from the source
// module.
export { createSkillSchema, updateSkillSchema, testSkillSchema, skillIdParamSchema, RESERVED_SLUGS, RESERVED_SLUG_PREFIXES } from "./skill.schema";

// Phase 202 (PLGM-01/03/05) — plugin-manager contracts: the secrets-stripped
// serialized row (pluginRowSchema — licenseKeyEncrypted/packageJson are NEVER
// in this whitelisted surface, P4), the list envelope with the server-owned
// restartMode, the toggle/license bodies, and the :id param guard.
// Consumed by server routes/plugins.ts (202-04) + frontend usePlugins/PluginPage.
export {
  pluginRowSchema,
  pluginListResponseSchema,
  costEnforcementPostureSchema,
  updatePluginSchema,
  setPluginLicenseSchema,
  verifyPluginLicenseSchema,
  pluginIdParamSchema,
} from "./pluginManager.schema";
export type {
  PluginRow,
  PluginListResponse,
  CostEnforcementPosture,
} from "./pluginManager.schema";

export { bulkDeleteDocumentsSchema, updateDocumentTextSchema, documentListQuerySchema, documentAclSchema, documentAclModeSchema, documentAclRoleSchema } from "./document.schema";
export type { DocumentAclMode, DocumentAclRole, DocumentAclInput } from "./document.schema";

export { configKeySchema, bulkSetConfigSchema, orgIdQuerySchema, vectorDbTestSchema, webSearchTestSchema, languagePolicySchema, avatarCapSchema, adminPrivacySettingSchema, adminPrivacyModeSchema, showServerErrorsSettingSchema, resolveShowServerErrors, resolveDlpEnabledValue } from "./config.schema";
export type { ConfigKey, SetConfigInput, LanguagePolicyInput, AvatarCapInput, AdminPrivacySettingInput, AdminPrivacyMode, ShowServerErrorsSettingInput } from "./config.schema";

// Phase 279 (SEC-01..04) — core TOTP MFA request + policy contracts.
export {
  mfaVerifyRequestSchema,
  mfaEnrollStartRequestSchema,
  mfaEnrollConfirmRequestSchema,
  mfaDisableRequestSchema,
  mfaRegenerateRecoveryCodesRequestSchema,
  mfaPolicyRequirementSchema,
  mfaPolicySchema,
} from "./mfa.schema";
export type {
  MfaVerifyRequestInput,
  MfaEnrollStartRequestInput,
  MfaEnrollConfirmRequestInput,
  MfaDisableRequestInput,
  MfaRegenerateRecoveryCodesRequestInput,
  MfaPolicy,
  MfaPolicyRequirement,
} from "./mfa.schema";

// Phase 280 (DLP-01, D-01/D-14) — strict selectable DLP analysis model contracts.
export {
  dlpModelSettingSchema,
  dlpModelTargetSchema,
  dlpModelOptionSchema,
  dlpModelEchoSchema,
  dlpModelStateSchema,
} from "./dlpModel.schema";
export type {
  DlpModelSetting,
  DlpModelTarget,
  DlpModelOption,
  DlpModelEcho,
  DlpModelState,
} from "./dlpModel.schema";

export { chatRetentionSchema } from "./chatRetention.schema";

export { createRoleSchema, updateRoleSchema, roleIdParamSchema, roleSectionVisibilitySchema, assignRoleSchema } from "./role.schema";
/** @latentByDesign — paired type of roleSectionVisibilitySchema (plan 03). */
export type { RoleSectionVisibilityInput } from "./role.schema";
// Phase 206 (AGENCY-01..04 D-07): agency sub-user contracts.
export { createSubUserSchema, resetSubUserPasswordSchema } from "./agency.schema";
/** @latentByDesign — consumer = plan 04 disable/enable lifecycle routes (D-05). */
export { updateSubUserSchema } from "./agency.schema";
/** @latentByDesign — Reset/Update paired types; consumers = plan 04 lifecycle routes. */
export type { ResetSubUserPasswordInput, UpdateSubUserInput } from "./agency.schema";
export type { CreateSubUserInput } from "./agency.schema";

// Phase 189 (WSIS-03, D-18): route-specific workspace-access contracts —
// grant (WITHOUT the optional workspaceId; route takes it from the URL),
// bulk grant, list-entry wire shape, and the revoke path-param guard.
// grantWorkspaceAccessSchema (role.schema's route-agnostic body) is NOT
// re-exported here: its only parse happens inside role.schema.ts itself
// (GrantWorkspaceAccessInput, knip sweep quick-260921-o5z). The
// workspaceAccess.* helper schemas/types are similarly single-file — only
// the two route schemas + their route Input types cross the barrel.
export { grantWorkspaceAccessRouteSchema, bulkGrantWorkspaceAccessSchema, projectAccessBodySchema, breakGlassSchema } from "./workspaceAccess.schema";
export type { BreakGlassInput } from "./workspaceAccess.schema";

// Phase 189 (WSIS-01, D-05): personal-workspace creation body.
export { createPersonalWorkspaceSchema } from "./personalWorkspace.schema";

// Phase 182 (SAAS-01d/D-04) — org membership contracts (roleInOrg tier above the 31-permission RBAC).
// createOrganizationMemberSchema + its Input type are NOT re-exported here:
// the schema composition + z.infer live inside organization.schema.ts and no
// consumer parses this body through the barrel (knip sweep quick-260921-o5z).
export { roleInOrgSchema } from "./organization.schema";



export { licensePayloadSchema, setInstanceLicenseSchema } from "./license.schema";
export type { LicensePayload } from "./license.schema";

export { initializeSchema } from "./system.schema";
export type { InitializeInput } from "./system.schema";

// widgetContactOptionsSchema is NOT re-exported here: its parse happens
// inside widget.schema.ts's own create/update/resolve compositions
// (contactConfig field) and the widget package consumes the inferred
// WidgetContactOptions type (knip sweep quick-260921-o5z).
export { widgetConfigResponseSchema, widgetChatRequestSchema, widgetSessionCreateSchema, createWidgetSchema, updateWidgetSchema, widgetUsersSetSchema, widgetQuotaSetSchema, widgetOwnerUserSearchSchema, widgetSessionIncrementSchema, widgetSearchRequestSchema, widgetLeadSubmitSchema, widgetAnalyticsQuerySchema, widgetWorkspaceArchiveFilterSchema, WIDGET_LOCALES, isHttpUrl, resolveWidgetTexts, resolveSuggestedQuestions, isPlausibleWidgetLocale, CHAT_MEMORY_MODES, CHAT_MEMORY_HOURS_MAX, CHAT_MEMORY_DAYS_MAX, normalizeChatMemoryMode, resolveChatMemoryValue } from "./widget.schema";
export type { WidgetConfigResponse, WidgetConfigResponseInput, WidgetCredits, WidgetContactOptions, WidgetWorkspaceArchiveFilterInput, WidgetSuggestedQuestions, WidgetLocalizedTexts, ChatMemoryMode } from "./widget.schema";

// The resolved loader->browser block (its own module: see the file header for
// why the schema is permissive).
export { widgetBlockSchema, parseWidgetBlock, toWidgetClientPosition } from "./widgetBlock.schema";
export type { WidgetBlock } from "./widgetBlock.schema";

export { createMcpConnectionSchema, updateMcpConnectionSchema, toggleMcpConnectionSchema, mcpConnectionIdParamSchema, mcpCatalogEntryIdParamSchema, installMcpServerSchema, uninstallMcpServerSchema, mcpHeadersSchema, mcpMarketplaceQuerySchema } from "./mcpConnection.schema";
/**
 * @latentByDesign — 195-01 shipped both oauth schemas for the Phase 196 UI
 * ("EXPORTED for the Phase 196 UI badges", mcpConnection.schema.ts); the
 * badges render status inline today — the named schemas await that wiring.
 */
export { oauthStatusSchema, oauthStartResponseSchema } from "./mcpConnection.schema";
/**
 * @latentByDesign — paired inferred types (Phase 196 UI badges).
 */
export type { OauthStatus, OauthStartResponse } from "./mcpConnection.schema";

// Phase 197 (MCPO-03 D-04) — OAuth-capable marketplace catalog entry schemas
// (create-only route consumption; the update schema exists for shape parity).
export { createMcpCatalogEntrySchema } from "./mcpConnection.schema";
export type { CreateMcpCatalogEntryInput } from "./mcpConnection.schema";
/**
 * @latentByDesign — 197-02 shipped the update schema deliberately (own
 * z.object, never .partial(), 15 tests) with NO PUT route: the marketplace
 * is create-only per UI-SPEC §5 (197-VERIFICATION "Latent only — no route
 * consumes updateMcpCatalogEntrySchema today"). It becomes the live gate
 * when the catalog-update route lands.
 */
export { updateMcpCatalogEntrySchema } from "./mcpConnection.schema";
/**
 * @latentByDesign — paired inferred type of updateMcpCatalogEntrySchema
 * (see the schema tag above — 197-02, marketplace is create-only today).
 */
export type { UpdateMcpCatalogEntryInput } from "./mcpConnection.schema";

// Phase 198 (ECCO-01, D-03) — external chat-connector contracts. Only the
// route-consumed schemas ride the barrel: the platform/pollMode enums are
// module-private composition inputs of the create/update/validate schemas
// (the routes never import them directly), and the inferred *Input types
// were never consumed (routes infer inline) — pruned by the knip sweep.
export { createConnectorSchema, updateConnectorSchema, validateTokenSchema, webhookSetupSchema, connectorIdParamSchema } from "./connector.schema";

export { chatIdParamSchema, createMcpPinSchema, mcpPinIdParamSchema } from "./mcpPins.schema";


export { ocrJobApproveSchema, ocrJobRejectSchema, ocrPreviewRequestSchema, ocrPreferencesSchema, OCR_MODE_VALUES, OCR_CUSTOM_INSTRUCTIONS_MAX } from "./ocr.schema";
export type { OcrModelConfig } from "./ocr.schema";

// 260919-kvm — post-job page-repair contracts (re-OCR only [FAILED: pages).
// ocrPageRepairResultSchema + OcrPageRepairResult are NOT re-exported here:
// the schema composes inside ocr.schema.ts (repairOcrPages result shape) and
// the route reads the outcome structurally — no barrel consumer
// (knip sweep quick-260921-o5z).
export { ocrPageRetryRequestSchema } from "./ocr.schema";
export type { OcrPageRetryRequest } from "./ocr.schema";

export { wikiWritePreviewSchema, wikiWriteApproveRejectSchema, wikilinkResolveSchema, wikiDistillSchema, mergePagesSchema } from "./wiki.schema";


export { providerTypeSchema, endpointTypeSchema, createProviderSchema, updateProviderSchema, probeProviderSchema, updateProviderModelSchema, PROVIDER_MODEL_MAX_TOKENS_LIMIT, providerPresetIdParamSchema, installProviderPresetSchema, updateModelPricingSchema } from "./provider.schema";
// Phase 209 (CLOUD-02, COSTS-01/02/03) — per-user model-layer contracts.
export { setCloudModelModeSchema, userModelAccessSchema, setUserModelPricingSchema, copyUserPricingSchema, userProviderKeySchema, perMillionToPerToken } from "./userModels.schema";
/**
 * @latentByDesign — Phase 203 shared cost contract (spec §2.7): the server
 * (providers.ts PUT/GET/RESET + routes/chatCost.ts) validates and builds
 * these shapes inline today; the deferred 203-03/04 UI (Costi tab, chat
 * badge, pricing dialog) is the named consumer
 * (TODO/MODEL_COST_CONTROL_SPEC.md). Time-boxed — remove the tag when the
 * UI wiring lands.
 */
export { costSchema, chatCostResponseSchema, todayCostResponseSchema } from "./provider.schema";
export type { ProviderType, EndpointType } from "./provider.schema";
/**
 * @latentByDesign — paired inferred types of the Phase 203 cost contract
 * (see the costSchema tag above; consumed by the deferred UI query layer).
 */
export type { UpdateModelPricingInput, CostBreakdown, ChatCostResponse, TodayCostResponse } from "./provider.schema";

// Phase 269 (SPEND-VIEW-03) — unified spend view wire contract.
export {
  spendPrincipalTypeSchema,
  spendPrincipalRowSchema,
  spendCurrencyBlockSchema,
  spendOrphanBucketsSchema,
  spendBucketsSchema,
  spendDefaultOrgSchema,
  spendAggregationSchema,
  spendResponseSchema,
} from "./spend.schema";
export type {
  SpendPrincipalType,
  SpendPrincipalRow,
  SpendCurrencyBlock,
  SpendOrphanBuckets,
  SpendBuckets,
  SpendDefaultOrg,
  SpendAggregation,
  SpendResponse,
} from "./spend.schema";




export { synthesisApproveRejectSchema, synthesisTriggerSchema, renameSynthesisRunSchema } from "./synthesis.schema";
export type { SynthesisPreview, SynthesisConfidence } from "./synthesis.schema";

export { IngestResponseSchema, IngestStatusCallbackSchema, ReembedRequestSchema, WikiPagesIngestSchema, workspaceCollectionRenameSchema, IngestQueryRequestSchema, IngestDeleteRequestSchema, IngestUploadBodySchema, RerankRequestSchema, archivePageParseRequestSchema, archivePageParseCallbackSchema, RagMetadataFilterSchema, MAX_RAG_DOCUMENT_IDS } from "./ingest.schema";
export type { HybridSearchFilters } from "./ingest.schema";

export { createUploadDraftSchema, createUploadDraftUrlSchema, assignDraftSchema, cancelDraftLegSchema, renameUploadSchema, DEFAULT_UPLOAD_SIZE_MB, setUploadSizeLimit } from "./uploadDraft.schema";
export type { AssignDraftInput, DraftDestination } from "./uploadDraft.schema";

export { nativeToolCallSchema } from "./toolCall.schema";


// Phase 97 (MEM-01) — per-user-per-workspace Memory request validation.
export { createMemorySchema, updateMemorySchema, memoryIdParamSchema, memoryExportQuerySchema, memoryListQuerySchema } from "./memory.schema";


// Phase 97 (MEM-03) — auto-extraction JSON ops gate (trust boundary between
// extraction LLM output and the Prisma write path).
export { memoryOpsSchema, validateMemoryOperations } from "./memory.schema";
export type { MemoryOp } from "./memory.schema";

// Audit fix — memory semantic index sync (server → collector).
export { memoryIndexSyncSchema } from "./memory.schema";

// Phase 98 (POST-01 D-06) — auto tags + follow-up suggestion LLM JSON validation.
// Phase 157 (CSW-12 D-08) — batched title + tags + follow-up LLM JSON validation.
export { autoTagsSchema, batchedPostProcessingSchema } from "./postProcessing.schema";


// Phase 100 (PLG-01 D-04) — filter plugin admin API request schema.
export { updateFilterSchema } from "./filter.schema";

// Phase 113 (AUTH-01) — Enterprise SSO config write/response contracts.
export { } from "./sso.schema";
/**
 * @enterpriseConsumed — TYPE-imported by the private enterprise repo
 * (services/ssoService.ts) after the admin SSO panel left the core
 * (quick 261026-s7b, TB-11). knip cannot see the private repo.
 */
export type { SaveSsoConfigInput, SsoConfigResponse } from "./sso.schema";

// Quick 260808-p5y — public SSO status response contract (login page).
export type { SsoStatusResponse } from "./sso.schema";

// Phase 143 (D-07) — pure OIDC provider derivation (shared single source of
// truth; community auth.ts imports it, enterprise keeps a local copy for now).
export { getOidcProviderFromDiscoveryUrl } from "./sso.schema";

// Phase 193 (LDAP-01/02, D-03/D-04) — LDAP login + group-map contracts.
// ldapLoginSchema is community-consumed (routes/authLdapComposite.ts) —
// untagged export. The ldapMap* names are enterprise-only (routes/ldapAdmin.ts
// map CRUD safeParse): tagged statement, private-repo allowlist (knip.json
// `tags` — knip cannot see the root link: dep). Tag extraction reads the
// comment directly above each export statement — keep the block adjacent to
// the ldapMap* line only.
export { ldapLoginSchema } from "./sso.schema";
/**
 * @enterpriseConsumed — RUNTIME-imported by the private enterprise repo
 * (routes/ldapAdmin.ts ldapMapRowSchema/ldapMapPutSchema safeParse).
 */
export { ldapMapRowSchema, ldapMapPutSchema } from "./sso.schema";
// The Ldap* Input types are NOT re-exported here: no consumer imports them
// through the barrel — enterprise routes parse with the schemas themselves
// and community code types the flow inline (knip sweep quick-260921-o5z).
// The type exports stay in sso.schema.ts where they are inferred.

// Phase 153 (WIKI-01) — graph-wiki trigger request validation (separate
// endpoint from the LLM synthesis trigger; D-01 + A2).
export { graphWikiTriggerSchema } from "./graphWiki.schema";

// Phase 140 (EPA-01) — Enterprise Plugin Architecture contract.
/**
 * @enterpriseConsumed — RUNTIME-imported by the private enterprise repo
 * (routes/sso.ts safeParse). knip cannot see the root link: dep.
 */
export { saveSsoConfigSchema } from "./sso.schema";
/**
 * @enterpriseConsumed — imported (type) by the private enterprise repo.
 */
export type { EnterprisePlugin, MinimalExpressApp } from "./plugin.schema";
// MinimalLogger is consumed internally (server upgradeDispatcher.ts, web-studio
// spike CORE-01) — no tag: it is live in this repo.
export type { MinimalLogger } from "./plugin.schema";
// Structural interfaces (no express/@prisma/client import — shared zero-dep rule).
// API_VERSION is NOT re-exported here: the loaders hardcode their accepted
// apiVersion lists (enterpriseLoader [1], saasLoader [2]) — importing the
// const would exit(1) real installs (plugin.schema.ts Pitfall 1) — and the
// contract value is asserted by shared's own pluginSchema test
// (knip sweep quick-260921-o5z).
export type { PluginContext, MinimalPrismaClient, PluginScheduler, AuditLog, AuditLogEvent, ConfigKeyValidator } from "./plugin.schema";
// quick 261026-27y (TB-05) — the plugin UI delivery seam. Every name below is
// consumed IN-REPO (server loader/asset route + frontend manifest consumer),
// so no @enterpriseConsumed tag is needed: the seam is additive and optional,
// and `API_VERSION` / the per-loader acceptance lists stay untouched.
export {
  FRONTEND_SLOTS,
  frontendSlotSchema,
  frontendModuleEntrySchema,
  pluginFrontendManifestSchema,
  parsePluginFrontendManifest,
} from "./plugin.schema";
export type { FrontendSlot, FrontendModuleEntry, PluginFrontendManifest } from "./plugin.schema";
// quick 261026-q86 — the per-slot props contract. `FrontendSlotProps` is
// consumed in-repo by the renderer; the two payload shapes are what a sibling
// plugin names when it types its unit, so they carry the tag.
export type { FrontendSlotProps } from "./plugin.schema";
/**
 * @enterpriseConsumed — imported (type) by the private SaaS sibling repo
 * (the panel chunks type their default export against these). knip cannot see
 * the file: sibling.
 */
export type {
  FrontendWidgetFormSectionProps,
  FrontendChatMessageProps,
  FrontendChatCost,
} from "./plugin.schema";
// Phase 186 (SAAS-05) — contract v2: SaaS plugin seam + minimal Part I hook
// interfaces (D-01/D-03/D-04/D-06/D-07). Only SaaSPlugin is enterprise/SaaS-
// sibling-consumed (simmetric-saas/src/index.ts) AND without an in-repo type
// consumer, so only its barrel entry carries the tag; the rest are in-repo
// consumed (server pluginLoaderCore.ts) and stay untagged.
/**
 * @enterpriseConsumed — imported (type) by the private SaaS sibling repo
 * (simmetric-saas/src/index.ts imports SaaSPlugin). knip cannot see the
 * file: sibling.
 */
export type { SaaSPlugin } from "./plugin.schema";
export type {
  SaaSPluginContext,
  BillingProvider,
  CostResolutionInput,
  CostQuotaResolutionInput,
  CostLimitResolution,
  CostQuotaBreach,
  CostReserveVerdict,
  UsageReserveVerdict,
  UsageReserveInput,
  SettleHoldOptions,
  CostBalanceInput,
  CostBalanceResult,
  CostResetInput,
  CostResetResult,
  PendingDocumentHold,
  QuotaEnforcer,
  PlanResolver,
  TenantProvisioner,
  TenantResolver,
  LoginGuard,
  LoginGuardVerdict,
  // Phase 13 GDPR (D-12/D-28): the additive tenant-data purger contract.
  // Types only — no runtime value; `API_VERSION` / the per-loader acceptance
  // lists stay untouched.
  PurgeStepId,
  PurgeStepResult,
  TenantPurgeManifest,
  TenantDataPurger,
} from "./plugin.schema";
// Phase 12 (AUTH-04, R1) — additive login-guard seam + shared asset-credential
// constants. Core mint sites and the plugin's verification redirect import the
// same spellings; `API_VERSION` / the per-loader acceptance lists stay put.
export { PLUGIN_ASSET_COOKIE_NAME, PLUGIN_ASSET_COOKIE_PATH } from "./plugin.schema";
// quick 261026-l47 (TB-02) — the billing-stamp IoC call contract. In-repo
// consumer only (server services/billedCostStamperRegistry.ts + pluginLoaderCore),
// so no @enterpriseConsumed tag: the seam is additive and optional, and
// `API_VERSION` / the per-loader acceptance lists stay untouched.
export type { BilledCostStamper } from "./plugin.schema";

// Phase 1 (web-studio risk spike) — CORE-01 draft seam. `API_VERSION` stays
// unexported and unchanged, exactly like the block above.
export type {
  UpgradeHandler,
  UpgradeMatch,
  WebStudioPluginContext,
  PluginSkillParams,
  PluginSkillResult,
  PluginSkillDefinition,
} from "./plugin.schema";
// Phase 2 (CORE-02) — the v3 contract. `API_VERSION` is still NOT re-exported:
// the webstudio facade hardcodes `acceptedApiVersions: [3]` exactly like the
// two v1/v2 loaders do with their own literals.
/**
 * @enterpriseConsumed — imported (type) by the private web-studio sibling repo
 * (`code-edit/src/index.ts` declares `WebStudioPlugin`). knip cannot see the
 * file: sibling.
 */
export type { WebStudioPlugin } from "./plugin.schema";

// Phase 146 (EPA-06) — backup/restore contracts for the Settings Backup page.
// De-exported by the Phase 180-01 dead-code sweep (4fd76c5f) because knip
// cannot see the private enterprise sibling repo; restored (gap G-186-01,
// Plan 06) for the enterprise backup routes (backupDestinations.ts,
// backupJobs.ts, restore.ts), which import the RUNTIME names listed below.
// Tag format follows the Phase 140 block: one JSDoc tag per export
// statement (knip's tag extraction reads the comment directly above each
// export — a block-level tag above the FIRST statement does not cover the
// statements that follow).
/**
 * @enterpriseConsumed — RUNTIME-imported by the private enterprise repo
 * (routes/backupDestinations.ts, routes/backupJobs.ts, routes/restore.ts
 * safeParse). knip cannot see the private repo. Consumed subset: the 10
 * runtime schema names below; frequencySchema/Frequency and the Input types
 * ride along per the schema-export-pairs-with-its-type convention.
 */
export {
  createBackupDestinationSchema,
  updateBackupDestinationSchema,
  backupDestinationIdParamSchema,
  restoreRequestSchema,
  backupLogIdParamSchema,
  backupLogListQuerySchema,
} from "./backup.schema";
/**
 * @enterpriseConsumed — inferred Input types of the schemas above (shared
 * repo convention: a schema export pairs with its inferred type).
 */
export type {
  CreateBackupDestinationInput,
  UpdateBackupDestinationInput,
  BackupDestinationIdParam,
  RestoreRequestInput,
  BackupLogIdParam,
  BackupLogListQuery,
} from "./backup.schema";
/**
 * @enterpriseConsumed — RUNTIME-imported by the private enterprise repo
 * (routes/backupJobs.ts safeParse): the 4 backup-job CRUD schemas.
 */
export {
  frequencySchema,
  createBackupJobSchema,
  updateBackupJobSchema,
  toggleBackupJobSchema,
  backupJobIdParamSchema,
} from "./backupJob.schema";
/**
 * @enterpriseConsumed — inferred types of the backup-job schemas above
 * (Frequency + 4 Input types, shared repo convention).
 */
export type {
  Frequency,
  CreateBackupJobInput,
  UpdateBackupJobInput,
  ToggleBackupJobInput,
  BackupJobIdParam,
} from "./backupJob.schema";
// Quick 260829-ony — DLP pattern configuration contract (DLP_FEATURES_SPEC §2.3).
export { createDlpPatternSchema, updateDlpPatternSchema, testPatternSchema } from "./dlp.schema";
export type { DlpPatternResponse } from "./dlp.schema";
export { dlpPatternIdParamSchema } from "./dlp.schema";

// Phase 192 (DLP-01..04) — document-pipeline DLP contract vocabulary:
// entity classes, scan-job payload, eval result (discriminated noRun union),
// backfill request/response, preview unmask query.
// NOT re-exported as SCHEMAS (knip sweep quick-260921-o5z — zero consumers
// through the barrel; the schemas compose inside dlpDocumentScan.schema.ts):
// the dlpEval* arm/row internals (dlpEvalClassRowSchema + the noRun/full
// arms, consumed only by dlpEvalResultSchema's union), dlpEntityClassSchema
// (consumed by the scan payload composition), dlpBackfillResponseSchema +
// nerRequestPayloadSchema (single-file compositions). The DlpEvalClassRow
// TYPE stays (server dlpEvalService imports it).
export {
  DLP_ENTITY_CLASSES,
  dlpScanJobPayloadSchema,
  dlpEvalResultSchema,
  dlpEvalRunResponseSchema,
  dlpBackfillRequestSchema,
  dlpUnmaskQuerySchema,
  nerResponseSchema,
} from "./dlpDocumentScan.schema";
export type {
  DlpEntityClass,
  DlpScanJobPayload,
  DlpEvalClassRow,
  DlpEvalResult,
  DlpEvalRunResponse,
  DlpBackfillResponse,
  NerResponse,
} from "./dlpDocumentScan.schema";

// Phase 281 (DLP-02, D-04/D-06) — local-chat secret reveal contract:
// numbered placeholder token source/pattern, strict reveal request/response
// and the response-only revealable-token shape (no plaintext/ciphertext).
export {
  CHAT_SECRET_PLACEHOLDER_SOURCE,
  CHAT_SECRET_PLACEHOLDER_PATTERN,
  chatSecretPlaceholderSchema,
  chatSecretRevealRequestSchema,
  chatSecretRevealResponseSchema,
  chatRevealableSecretSchema,
} from "./chatSecret.schema";
export type {
  ChatSecretRevealRequest,
  ChatSecretRevealResponse,
  ChatRevealableSecret,
} from "./chatSecret.schema";

// Phase 176 (CF-01/D-01) — shared env-config surface (server + collector
// config/env.ts consume these fields; single source kills the "update BOTH"
// duplication). Zero deps beyond zod. Phase 223: milvusUrlSchema (Milvus
// gRPC endpoint, server|collector alias).
export { embeddingProviderSchema, vectorDbProviderSchema, ollamaKeepAliveSchema, milvusUrlSchema } from "./env.schema";

// Phase 213 (VIS-01/02, D-07/D-08) — event-log query contract: the P11
// whitelist sort keys/directions + the scoped query schema. The PRIVATE
// enterprise event-logs route consumes these verbatim (knip cannot see the
// `link:` sibling) — tagged per the knip.json policy.
/** @enterpriseConsumed */
export {
  EVENT_LOG_SORT_KEYS,
  EVENT_LOG_SORT_DIRECTIONS,
  eventLogQuerySchema,
} from "./eventLog.schema";
/** @enterpriseConsumed */
export type { EventLogSortKey, EventLogSortDir, EventLogQuery } from "./eventLog.schema";

// Phase 263 (IMG-01/IMG-02/IMG-06) — image-generation contracts: the request
// body (required chatId), the requestId-only pg-boss payload, the polling
// status response and the cancel response, plus the closed engine/status/
// error-code schemas. Server routes/job and the Phase 264 composer consume
// these through this barrel.
export {
  imageEngineSchema,
  imageJobStatusSchema,
  imageErrorCodeSchema,
  imageRequestSchema,
  imageJobPayloadSchema,
  imageStatusRowSchema,
  imageStatusResponseSchema,
  imageCancelResponseSchema,
  imageModelCatalogEntrySchema,
  imageModelCatalogSchema,
  imageGalleryRowSchema,
  imageGalleryQuotaSchema,
  imageGalleryListResponseSchema,
  imageSettingsSchema,
} from "./image.schema";
export type {
  ImageEngineInput,
  ImageJobStatusValue,
  ImageErrorCodeValue,
  ImageRequest,
  ImageJobPayload,
  ImageStatusRow,
  ImageStatusResponse,
  ImageCancelResponse,
  ImageModelCatalogEntry,
  ImageModelCatalog,
  ImageGalleryRow,
  ImageGalleryQuota,
  ImageGalleryListResponse,
  ImageSettingsInput,
} from "./image.schema";

// Phase 282 (CFG-03, D-04) — 12 promoted runtime-setting descriptors,
// validators and typed DB > ENV > default resolvers.
export {
  RUNTIME_SETTING_KEYS,
  RUNTIME_SETTING_VALIDATORS,
  RUNTIME_SETTING_DEFAULTS,
  isRuntimeSettingKey,
  validateRuntimeSettingValue,
  resolveLlmTimeout,
  resolveChatMaxConcurrentPerUser,
  resolveOcrTimeout,
  resolveOcrNumPredict,
  resolveOcrNumCtx,
  resolvePrivacyLedgerRetentionDays,
  resolveCollectorIngestTimeoutMs,
  resolveWikiEmbedTimeoutMs,
  resolveConnectorPollIntervalMs,
  resolveAllowWebSearch,
  resolveOpenrouterBaseUrl,
  resolveOpenrouterModel,
} from "./runtimeSettings.schema";
export type { RuntimeSettingKey } from "./runtimeSettings.schema";

// Phase 282 (CFG-01, D-03) — single .env key classification, editable
// allowlist, per-key validators and the write/response contracts.
export {
  ENV_EDITOR_CLASSES,
  EDITABLE_ENV_KEYS,
  ENV_ALWAYS_READONLY_KEYS,
  ENV_EDITOR_KEYS,
  ENV_EDITOR_CLASSIFICATION,
  ENV_KEY_VALIDATORS,
  ENV_MASK,
  ENV_EDITOR_ERROR_CODES,
  envUpdateBodySchema,
  isEditableEnvKey,
  validateEditableEnvValue,
  validateEnvUpdateMap,
  isEditorUnavailableReason,
} from "./envEditor.schema";
export type {
  EnvEditorClass,
  EditableEnvKey,
  EnvEditorKey,
  EditorUnavailableReason,
  SystemEnvEntry,
  SystemEnvResponse,
  EnvUpdateResponse,
} from "./envEditor.schema";

