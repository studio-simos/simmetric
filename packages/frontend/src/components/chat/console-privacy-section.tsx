// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { Globe, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api";
import type { ChatPrivacyTarget } from "@/lib/console-privacy-window";
import { formatBytes } from "@/lib/format-bytes";
import type { PrivacyLedgerRead, PrivacyLedgerRow } from "@/lib/privacy-ledger-normalize";
import { cn } from "@/lib/utils";

/** The shipped `ChatPrivacyBadge` recipe, reused for the row and verdict badges. */
const BADGE_CLASS =
  "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] leading-none";
const ONLINE_CLASS = "border-brand/30 bg-brand/10 text-brand";
const NEUTRAL_CLASS = "border-border bg-surface text-muted-foreground";

const ROW_CLASS = "rounded-md border border-border bg-card/40 overflow-hidden";
const PRE_CLASS =
  "max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-b-md bg-muted px-2 py-1.5 font-mono text-[11px] leading-snug";

interface ConsolePrivacySectionProps {
  target: ChatPrivacyTarget | null;
  query: UseQueryResult<PrivacyLedgerRead | null, ApiError>;
  /** Null means no workspace is resolved: the ledger read is disabled. */
  workspaceId: string | null;
  /** Whether the selected turn — not just some run — is still in flight. */
  targetIsLive: boolean;
  /** The resolved i18n language — row times follow it, never the machine locale. */
  language: string;
}

function formatTime(iso: string, locale: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleTimeString(locale || "it-IT", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function KindBadge({ kind }: { kind: PrivacyLedgerRow["kind"] }) {
  const { t } = useTranslation();
  const online = kind === "online";
  return (
    <span className={cn(BADGE_CLASS, online ? ONLINE_CLASS : NEUTRAL_CLASS)}>
      {online ? (
        <Globe className="h-2.5 w-2.5" aria-hidden="true" />
      ) : (
        <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
      )}
      <span>{online ? t("chat.privacy.online") : t("chat.privacy.local")}</span>
    </span>
  );
}

/**
 * The request-level verdict: one extra badge. It follows the message's own
 * `privacy.online` aggregate when present, so a truncated set of rows can never
 * contradict the badge on the message itself. `origin` records which process
 * made the call, not whether bytes left the machine, so it is never promoted
 * into a state.
 */
function Verdict({ online }: { online: boolean }) {
  const { t } = useTranslation();
  return (
    <span className={cn(BADGE_CLASS, online ? ONLINE_CLASS : NEUTRAL_CLASS)}>
      {online ? (
        <Globe className="h-2.5 w-2.5" aria-hidden="true" />
      ) : (
        <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
      )}
      <span>{online ? t("chat.privacy.online") : t("chat.privacy.airGapped")}</span>
    </span>
  );
}

/**
 * One ledger row: the full D-09 metadata set in the header, and the
 * server-masked payload as a child text node of a bounded `<pre>`. The payload
 * is never re-masked, re-parsed or rendered as markup.
 */
function PrivacyRow({
  row,
  expanded,
  onToggle,
  language,
}: {
  row: PrivacyLedgerRow;
  expanded: boolean;
  onToggle: () => void;
  language: string;
}) {
  const { t } = useTranslation();
  const payloadId = `chat-privacy-payload-${row.id}`;
  const toggleId = `chat-privacy-payload-toggle-${row.id}`;
  const meta = [
    row.origin,
    row.pipeline,
    row.providerId,
    row.model,
    row.statusCode === null ? null : `HTTP ${row.statusCode}`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  // A local call never carries a server-masked body: metadata only.
  const showPayload = row.kind !== "local" && row.payload !== null;

  return (
    <li className={ROW_CLASS}>
      <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-[11px]">
        <time
          dateTime={row.createdAt}
          suppressHydrationWarning
          className="font-mono tabular-nums"
        >
          {formatTime(row.createdAt, language)}
        </time>
        <KindBadge kind={row.kind} />
        <span className="min-w-0 truncate text-muted-foreground">{meta}</span>
        <span className="ml-auto font-mono tabular-nums">
          {row.bytes === null ? "—" : formatBytes(row.bytes)}
        </span>
        {showPayload ? (
          <button
            id={toggleId}
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            // The IDREF resolves only while the panel it controls is mounted.
            aria-controls={expanded ? payloadId : undefined}
            className="min-h-11 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring sm:min-h-0"
          >
            {expanded ? t("chat.privacy.hidePayload") : t("chat.privacy.showPayload")}
          </button>
        ) : null}
      </div>
      {expanded && showPayload ? (
        <div
          id={payloadId}
          role="group"
          aria-labelledby={toggleId}
          className="border-t px-2 py-1.5"
        >
          <p className="text-[11px] text-muted-foreground">{t("chat.console.privacy.masked")}</p>
          <pre className={PRE_CLASS}>{row.payload}</pre>
        </div>
      ) : null}
    </li>
  );
}

/**
 * The Console's Privacy body. Five facts, never collapsed: **no target**
 * (hint, no request) · **loading** · **HTTP error** (a 403/404 is an error, not
 * an empty list) · **unreadable** (`normalizePrivacyLedger` returned `null`) ·
 * **readable** (empty or populated).
 */
export function ConsolePrivacySection({
  target,
  query,
  workspaceId,
  targetIsLive,
  language,
}: ConsolePrivacySectionProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string[]>([]);

  // No workspace means the ledger read is disabled (`data` stays `undefined`,
  // `isLoading` false): state the fact instead of spinning a skeleton forever.
  if (workspaceId === null) {
    return <p className="pt-3 text-sm text-muted-foreground">{t("chat.console.noWorkspace")}</p>;
  }

  if (target === null) {
    return <p className="pt-3 text-sm text-muted-foreground">{t("chat.console.privacy.hint")}</p>;
  }

  if (query.isLoading) {
    return (
      <div role="status" aria-busy="true" className="space-y-2 pt-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-2 pt-3">
        <p className="text-sm text-muted-foreground">{t("chat.privacy.panelError")}</p>
        <Button type="button" size="sm" variant="ghost" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (query.data === null) {
    return (
      <div className="flex flex-col items-start gap-2 pt-3">
        <p className="text-sm text-muted-foreground">{t("chat.console.token.unreadable")}</p>
        <Button type="button" size="sm" variant="ghost" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (query.data === undefined) {
    return (
      <div role="status" aria-busy="true" className="space-y-2 pt-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  const rows = query.data.logs.slice(0, 20);
  // The notice follows the selected turn: a historical badge is complete even
  // while another answer streams. It also renders *above* the empty branch so
  // an in-flight run with no rows yet is not reported as the settled empty fact.
  const partialNotice = targetIsLive ? (
    <p className="rounded-md bg-muted px-2 py-1 text-[11px] text-muted-foreground">
      {t("chat.privacy.panelRunning")}
    </p>
  ) : null;

  if (rows.length === 0) {
    // A non-zero `total` (or a dropped raw row) means the reply named rows but
    // every one failed normalization: "unreadable" is not "no records".
    if (query.data.total > 0 || query.data.skipped > 0) {
      return (
        <div className="flex flex-col items-start gap-2 pt-3">
          <p className="text-sm text-muted-foreground">{t("chat.console.token.unreadable")}</p>
          <Button type="button" size="sm" variant="ghost" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }
    return (
      <div className="space-y-2 pt-3">
        {partialNotice}
        <p className="text-sm text-muted-foreground">{t("chat.privacy.panelEmpty")}</p>
      </div>
    );
  }

  const toggle = (id: string) =>
    setExpanded((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );

  // The verdict is the message's own aggregate: the newest 20 rows are a
  // truncated view and must never contradict the badge on the message.
  const verdictOnline = target.online ?? rows.some((row) => row.kind === "online");

  return (
    <div className="space-y-2 pt-3">
      {partialNotice}
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {t("chat.privacy.panelTitle")}
      </p>
      {query.data.total > rows.length ? (
        <p className="text-[11px] text-muted-foreground">
          {t("chat.privacy.panelShowing", { shown: rows.length, total: query.data.total })}
        </p>
      ) : null}
      <Verdict online={verdictOnline} />
      <ul className="space-y-2">
        {rows.map((row) => (
          <PrivacyRow
            key={row.id}
            row={row}
            expanded={expanded.includes(row.id)}
            onToggle={() => toggle(row.id)}
            language={language}
          />
        ))}
      </ul>
    </div>
  );
}
