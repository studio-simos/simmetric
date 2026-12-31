// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import PluginFrontendEntry from "@/components/plugin/plugin-frontend-entry";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { findSettingsHostEntry, markPluginEntryFailed } from "@/lib/plugin-manifest";
import type { SettingsPanelProps } from "@/lib/settings-panel-props";
import { useMe } from "@/queries/use-auth";
import { AgentWatchdogPanel } from "./agent-watchdog-panel";
import { ApiKeysPanel } from "./api-keys-panel";
import { ChatRetentionPanel } from "./chat-retention-panel";
import { DiagnosticsSettingsPanel } from "./diagnostics-settings-panel";
import { DlpPanel } from "./dlp-panel";
import { DlpPatternsPanel } from "./dlp-patterns-panel";
import { EmbedPanel } from "./embed-panel";
import { EnvEditorPanel } from "./env-editor-panel";
import { FiltersPanel } from "./filters-panel";
import { HtmlSnippetsPanel } from "./html-snippets-panel";
import { ImagesSettingsPanel } from "./images-settings-panel";
import { InstructionsPanel } from "./instructions-panel";
import { LanguagesSettingsPanel } from "./languages-settings-panel";
import { LicensePanel } from "./license-panel";
import { LlmEmbeddingPanel } from "./llm-embedding-panel";
import { MailRegistrationPanel } from "./mail-registration-panel";
import { MaintenancePanel } from "./maintenance-panel";
import { MfaSettingsPanel } from "./mfa-settings-panel";
import { NonAdminUploadsPanel } from "./non-admin-uploads-panel";
import { OcrPanel } from "./ocr-panel";
import { ProfilePanel } from "./profile-panel";
import { ProviderKeysPanel } from "./provider-keys-panel";
import { ProvidersPanel } from "./providers-panel";
import { PrivacyAdminSettingsPanel } from "./privacy-admin-settings-panel";
import { PrivacyLedgerPanel } from "./privacy-ledger-panel";
import { PushTestPanel } from "./push-test-panel";
import { QuotaPanel } from "./quota-panel";
import { QuotaPresetsPanel } from "./quota-presets-panel";
import { RerankerPanel } from "./reranker-panel";
import { ResetDatabasePanel } from "./reset-database-panel";
import { RolesPanel } from "./roles-panel";
import { RuntimeParamsPanel } from "./runtime-params-panel";
import { TeamPanel } from "./team-panel";
import { TemplatesPanel } from "./templates-panel";
import { TwoFactorPolicySettingsPanel } from "./two-factor-policy-settings-panel";
import { UsersPanel } from "./users-panel";
import { VectorDbPanel } from "./vector-db-panel";
import { WebPushPanel } from "./web-push-panel";
import { WebSearchPanel } from "./web-search-panel";
import { WidgetCostPanel } from "./widget-cost-panel";
import { WorkspaceAccessPanel } from "./workspace-access-panel";
import { AppearancePanel } from "./appearance-panel";
import { LicenseFeatureNotice } from "./license-feature-notice";

/**
 * Only the sections that actually reach the server are rendered. A section
 * with no panel says so instead of showing an invented surface: providers,
 * users and quotas that do not exist would be worse than an honest gap.
 */
const PANELS: Record<string, (props: SettingsPanelProps) => ReactNode> = {
  "informazioni-personali": ProfilePanel,
  sicurezza: MfaSettingsPanel,
  istruzioni: InstructionsPanel,
  lingue: LanguagesSettingsPanel,
  provider: ProvidersPanel,
  "chiavi-provider": ProviderKeysPanel,
  "snippet-html": HtmlSnippetsPanel,
  "web-push": WebPushPanel,
  "ricerca-web": WebSearchPanel,
  filtri: FiltersPanel,
  "log-privacy": PrivacyLedgerPanel,
  "notifiche-push": PushTestPanel,
  "quota-consumo": QuotaPanel,
  "predefiniti-quota": QuotaPresetsPanel,
  "rag-reranker": RerankerPanel,
  "chiavi-api": ApiKeysPanel,
  ocr: OcrPanel,
  "llm-embedding": LlmEmbeddingPanel,
  "database-vettoriale": VectorDbPanel,
  "ruoli-permessi": RolesPanel,
  utenti: UsersPanel,
  "caricamenti-non-admin": NonAdminUploadsPanel,
  "mail-registrazione": MailRegistrationPanel,
  "dati-chat": ChatRetentionPanel,
  immagini: ImagesSettingsPanel,
  "reset-db": ResetDatabasePanel,
  "modelli-settore": TemplatesPanel,
  manutenzione: MaintenancePanel,
  "configurazione-env": EnvEditorPanel,
  "parametri-runtime": RuntimeParamsPanel,
  diagnostica: DiagnosticsSettingsPanel,
  embed: EmbedPanel,
  "spese-widget": WidgetCostPanel,
  dlp: DlpPanel,
  "pattern-dlp": DlpPatternsPanel,
  team: TeamPanel,
  licenza: LicensePanel,
  "accesso-workspace": WorkspaceAccessPanel,
  "privacy-admin": PrivacyAdminSettingsPanel,
  "policy-2fa": TwoFactorPolicySettingsPanel,
  aspetto: AppearancePanel,
  "watchdog-agente": AgentWatchdogPanel,
};

/** The three permissions the server's backup routes are gated by. */
const BACKUP_PERMISSIONS = ["backup:destination:read", "backup:job:read", "backup:log:read"];
const ADMIN_PERMISSION = "admin:settings";

interface PluginHostNoticeBase {
  /** Translation namespace: `hint` plus the keys the `kind` reads. */
  namespace: string;
  /** Which permissions may see the section at all. */
  allows: (permissions: string[]) => boolean;
  /** Message for a profile without those permissions. */
  deniedKey: string;
}

/**
 * A host surfaces a section whose body is not in this build. `license` asks the
 * licence endpoint which of the four states the installation is in; `community`
 * is a static notice — the feature itself is community, only its UI is not.
 */
type PluginHostNotice =
  | (PluginHostNoticeBase & {
      kind: "license";
      /** The licence flag the surface is gated by. */
      flag: string;
    })
  | (PluginHostNoticeBase & {
      kind: "community";
      /** Static notice key (D-09). */
      noticeKey: string;
    });

/**
 * The settings hosts whose body belongs to a plugin. Their page, URL and rail
 * row stay; with no entry the community renders a notice, never a placeholder
 * form or a disabled panel.
 *
 * `backup` and `cronologia-dlp` are plugin-owned hosts. In the community build
 * the plugin is absent, so they render the licence notice after the registry
 * answers — never a placeholder form or a disabled panel. When the enterprise
 * plugin is present it registers its own chunk (`backup-panel.js`,
 * `dlp-history-panel.js`) and this host renders `PluginFrontendEntry` instead
 * (the notice-only shape of D-11 was superseded by Phases 244 and 248).
 * `connettori` is community (D-09): the feature ships in this build, the admin
 * UI does not, so it explains how to configure connectors instead.
 */
const PLUGIN_HOSTS: Record<string, PluginHostNotice> = {
  backup: {
    kind: "license",
    flag: "backup_enabled",
    namespace: "settings.backup",
    allows: (permissions) =>
      BACKUP_PERMISSIONS.some((permission) => permissions.includes(permission)),
    deniedKey: "settings.backup.permission",
  },
  "cronologia-dlp": {
    kind: "license",
    flag: "audit_log_immutable",
    namespace: "settings.dlpAudit",
    allows: (permissions) => permissions.includes(ADMIN_PERMISSION),
    deniedKey: "settings.adminOnly",
  },
  connettori: {
    kind: "community",
    namespace: "settings.connectors",
    noticeKey: "settings.connectors.communityNotice",
    allows: (permissions) => permissions.includes(ADMIN_PERMISSION),
    deniedKey: "settings.adminOnly",
  },
  "prezzi-saas": {
    kind: "license",
    flag: "saas_pricing_markup",
    namespace: "settings.saasPricing",
    allows: (permissions) => permissions.includes(ADMIN_PERMISSION),
    deniedKey: "settings.saasPricing.forbidden",
  },
};

/**
 * The community notice (D-09): two static sentences, no licence read and no
 * feature flag. The permission gate stays — visibility is a render hint and the
 * server remains the authority (T-247-14) — so an unreadable profile fails
 * closed on the denied message rather than showing the notice.
 *
 * An UNREADABLE profile is not a permission denial: it gets its own message and
 * a retry (same shape as LicenseFeatureNotice), because "reserved for
 * administrators" would send an admin looking for a role problem that does not
 * exist. The loading arm renders the section skeleton instead of an empty card.
 */
function CommunityNotice({
  namespace,
  noticeKey,
  allows,
  deniedKey,
}: {
  namespace: string;
  noticeKey: string;
  allows: (permissions: string[]) => boolean;
  deniedKey: string;
}) {
  const { t } = useTranslation();
  const me = useMe();

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t(`${namespace}.sessionError`)}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const permitted = me.isSuccess && allows(me.data.permissions);
  if (!permitted) {
    return <p className="text-sm text-muted-foreground">{t(deniedKey)}</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t(`${namespace}.hint`)}</p>
      <p className="text-sm text-muted-foreground">{t(noticeKey)}</p>
    </div>
  );
}

export function SettingsSectionBody({
  slug,
  oauth,
  onOauthConsumed,
}: { slug: string } & SettingsPanelProps) {
  const { t } = useTranslation();
  const host = PLUGIN_HOSTS[slug];
  const view = usePluginManifest();

  if (host === undefined) {
    const Panel = PANELS[slug];
    if (!Panel) {
      return (
        <p role="status" className="text-sm text-muted-foreground">
          {t("settings.notConnected")}
        </p>
      );
    }
    return <Panel oauth={oauth} onOauthConsumed={onOauthConsumed} />;
  }

  // UI-SPEC §2 / D-09: manifest unknown renders NOTHING inside the card — no
  // skeleton and no flash of the upgrade notice (SSR parity).
  if (view.status === "unknown") return null;

  const entry = findSettingsHostEntry(view, slug);
  if (entry !== undefined) {
    // The server already filtered the entry by licence and permission; the
    // manifest is a render hint, never an authorization decision (T-241-08).
    return <PluginFrontendEntry entry={entry} onFail={markPluginEntryFailed} />;
  }

  if (host.kind === "license") {
    return (
      <LicenseFeatureNotice
        flag={host.flag}
        namespace={host.namespace}
        allows={host.allows}
        deniedKey={host.deniedKey}
      />
    );
  }

  return (
    <CommunityNotice
      namespace={host.namespace}
      noticeKey={host.noticeKey}
      allows={host.allows}
      deniedKey={host.deniedKey}
    />
  );
}
