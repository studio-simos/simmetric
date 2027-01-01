/**
 * encrypted-columns.ts — Single source of truth for every column that stores
 * `encryptionService` ciphertext (AES-256-GCM, "iv:authTag:ciphertext").
 *
 * Derivation: every `encrypt(` / `ctx.encrypt(` call site in the server package
 * and every `*Encrypted` column across `packages/server/prisma/*.prisma` (the
 * schema is directory-mode — every fragment in that directory feeds one
 * generated client, including the optional commercial-plugin fragments).
 *
 * This module is DATA ONLY: no Prisma import, no crypto import, no state. Both
 * operator CLIs (`rotate-encryption-key`, `verify-encryption-key`) import the
 * same constant so the rotation sweep and the verification pass cannot drift
 * from each other; keeping it dependency-free preserves their standalone
 * operator-tool isolation.
 *
 * Deliberately absent:
 *  - `mcp_connections.headers` — plaintext `JSON.stringify` output, read via
 *    `JSON.parse`; no `encrypt()`.
 *  - the enterprise `restorePlanToken` — a stateless sealed token, not a column.
 *
 * `id` is the stable `${table}.${column}` key used for per-column summaries and
 * for the rotation resume marker. `model` is the Prisma delegate name, which is
 * not always the same casing as the `table` label (MCPConnection ->
 * `mCPConnection`).
 */

export interface EncryptedColumnSpec {
  id: string;
  table: string;
  column: string;
  model: string;
  includeDeleted: boolean;
  where?: Record<string, unknown>;
  scopeNote?: string;
}

export const ENCRYPTED_COLUMNS: readonly EncryptedColumnSpec[] = [
  // Written by providerService.ts (encrypt); read before every provider call.
  {
    id: "provider.apiKey",
    table: "provider",
    column: "apiKey",
    model: "provider",
    includeDeleted: false,
  },
  // Written by the enterprise backup helper (backupEncryption.ts encryptConfig,
  // wrapping encryptionService.encrypt). Tombstoned destinations still brick a
  // restore, so they stay in scope: includeDeleted + no deletedAt predicate.
  {
    id: "backupDestination.config",
    table: "backupDestination",
    column: "config",
    model: "backupDestination",
    includeDeleted: true,
  },
  // Written by userProviderKeyService.ts (per-user provider keys).
  {
    id: "userProviderKey.apiKeyEncrypted",
    table: "userProviderKey",
    column: "apiKeyEncrypted",
    model: "userProviderKey",
    includeDeleted: false,
  },
  // Written by oauthTokenLifecycle.ts / marketplace install (MCP OAuth blobs).
  {
    id: "mCPConnection.credentialsEncrypted",
    table: "mCPConnection",
    column: "credentialsEncrypted",
    model: "mCPConnection",
    includeDeleted: false,
  },
  // Written by routes/mcp.ts (per-connection OAuth client secret, Phase 293 D-01).
  {
    id: "mCPConnection.oauthClientSecretEncrypted",
    table: "mCPConnection",
    column: "oauthClientSecretEncrypted",
    model: "mCPConnection",
    includeDeleted: false,
  },
  // Written by routes/connectors.ts when a bot token is configured.
  {
    id: "chatConnector.botTokenEncrypted",
    table: "chatConnector",
    column: "botTokenEncrypted",
    model: "chatConnector",
    includeDeleted: false,
  },
  // Written by routes/connectors.ts (per-platform JSON incl. signing secrets).
  {
    id: "chatConnector.configEncrypted",
    table: "chatConnector",
    column: "configEncrypted",
    model: "chatConnector",
    includeDeleted: false,
  },
  // Written by pluginLicenseService.ts (plugin license material).
  {
    id: "pluginInstall.licenseKeyEncrypted",
    table: "pluginInstall",
    column: "licenseKeyEncrypted",
    model: "pluginInstall",
    includeDeleted: false,
  },
  // Written by dlpEntityService.ts (original plaintext of a redacted entity).
  {
    id: "dlpEntity.originalEncrypted",
    table: "dlpEntity",
    column: "originalEncrypted",
    model: "dlpEntity",
    includeDeleted: false,
  },
  // Written by chatSecretService.ts (Phase 281, D-03: original plaintext of a
  // redacted local-chat secret). Same lifecycle as the message (cascade).
  {
    id: "chatSecret.originalEncrypted",
    table: "chatSecret",
    column: "originalEncrypted",
    model: "chatSecret",
    includeDeleted: false,
  },
  // Written by the enterprise SSO service through the core ctx.encrypt delegate
  // — same key, same ciphertext format as the community columns.
  {
    id: "ssoConfig.clientSecretEncrypted",
    table: "ssoConfig",
    column: "clientSecretEncrypted",
    model: "ssoConfig",
    includeDeleted: false,
  },
  // Written by the enterprise SSO service (LDAP bind credentials).
  {
    id: "ssoConfig.ldapBindPasswordEncrypted",
    table: "ssoConfig",
    column: "ldapBindPasswordEncrypted",
    model: "ssoConfig",
    includeDeleted: false,
  },
  // Written by the plugin's MFA service (Phase 12) through
  // ctx.encrypt — same key, same ciphertext format. Both columns were added
  // without a registry entry, so the rotation sweep would have left them
  // decryptable only by the old key after the first rotation.
  {
    id: "mfaCredential.secretEncrypted",
    table: "mfaCredential",
    column: "secretEncrypted",
    model: "mfaCredential",
    includeDeleted: false,
  },
  {
    id: "mfaCredential.pendingSecretEncrypted",
    table: "mfaCredential",
    column: "pendingSecretEncrypted",
    model: "mfaCredential",
    includeDeleted: false,
  },
  // Written by the core TOTP service (Phase 279, D-03) via encryptionService
  // — active and pending TOTP secrets, same key and ciphertext format.
  {
    id: "totpCredential.secretEncrypted",
    table: "totpCredential",
    column: "secretEncrypted",
    model: "totpCredential",
    includeDeleted: false,
  },
  {
    id: "totpCredential.pendingSecretEncrypted",
    table: "totpCredential",
    column: "pendingSecretEncrypted",
    model: "totpCredential",
    includeDeleted: false,
  },
  // The ONLY key-scoped entry: system_config mixes plaintext values with two
  // encrypted ones — SMTP_PASS (systemConfigService.updateSettings) and
  // INSTANCE_LICENSE (routes/license.ts). Every other key, including the
  // encryption_key_rotation_progress marker, is plaintext and must never be
  // decrypted or classified.
  {
    id: "systemConfig.value",
    table: "systemConfig",
    column: "value",
    model: "systemConfig",
    includeDeleted: false,
    where: { key: { in: ["SMTP_PASS", "INSTANCE_LICENSE"] } },
    scopeNote:
      "only SMTP_PASS and INSTANCE_LICENSE hold ciphertext; every other " +
      "system_config value (including encryption_key_rotation_progress) is " +
      "plaintext and excluded from this pass",
  },
];
