// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import type { PrivacyLedgerRow } from "@/lib/privacy-ledger-normalize";
import { useMe } from "@/queries/use-auth";
import { usePrivacyLedger } from "@/queries/use-privacy-ledger";
import { NativeSelect } from "@/components/ui/native-select";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

const PERMISSION = "privacy:ledger:read";
const PAGE_SIZE = 20;

/**
 * The pipelines the server can record (`privacyLedgerService.ts`). Used only to
 * decide whether `settings.privacyLedger.fn.*` can label a row: anything
 * outside this set falls back to the raw tag instead of an empty cell.
 */
const PIPELINE_TAGS = new Set<string>([
  "chat",
  "widget",
  "ocr",
  "synthesis",
  "wiki",
  "title",
  "tags",
  "followups",
  "embed",
  "ner",
  "topic",
  "memory",
  "plan",
  "other",
]);

function formatDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(locale || "it-IT", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type DirectionFilter = "all" | "online" | "local";
type PipelineFilter = "all" | "chat" | "ocr" | "embed" | "other";

function PipelineGroup(pipeline: string): PipelineFilter {
  if (pipeline === "chat" || pipeline === "widget") return "chat";
  if (pipeline === "ocr") return "ocr";
  if (pipeline === "embed") return "embed";
  return "other";
}

/**
 * The admin privacy ledger: every model request with its direction (online or
 * local), origin, volume and — for online calls — the server-masked payload,
 * shown verbatim. Filters apply to the fetched page; the panel says so.
 */
export function PrivacyLedgerPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const canRead = (me.data?.permissions ?? []).includes(PERMISSION);
  const [page, setPage] = useState(1);
  const offset = (page - 1) * PAGE_SIZE;
  const query = usePrivacyLedger(canRead, offset);
  const [direction, setDirection] = useState<DirectionFilter>("all");
  const [pipeline, setPipeline] = useState<PipelineFilter>("all");
  const [chatId, setChatId] = useState("");
  const [user, setUser] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  // The ledger can shrink between pages (the prune job): a page past the new
  // total would otherwise show a filter-blamed empty screen with "Pagina 2 di
  // 1". Pull the page back inside the range once the server's total is known.
  const totalPages = query.data ? Math.max(1, Math.ceil(query.data.total / PAGE_SIZE)) : 1;
  useKeyedReset(`${query.data?.total ?? "none"}|${totalPages}|${page}`, () => {
    if (query.data && page > totalPages) setPage(totalPages);
  });

  if (me.isLoading || (canRead && query.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.privacyLedger.profileError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!canRead) {
    return <p className="text-sm text-muted-foreground">{t("settings.privacyLedger.forbidden")}</p>;
  }

  if (query.isError && query.data === undefined) {
    const forbidden = query.error?.status === 403;
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {forbidden
            ? t("settings.privacyLedger.forbidden")
            : t("settings.privacyLedger.loadError")}
        </p>
        {forbidden ? null : (
          <Button type="button" size="sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        )}
      </div>
    );
  }

  if (query.data === undefined) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (query.data === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.privacyLedger.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const { logs, skipped, total } = query.data;

  const filtered = logs.filter((log) => {
    if (direction !== "all" && log.kind !== direction) return false;
    if (pipeline !== "all" && PipelineGroup(log.pipeline) !== pipeline) return false;
    if (chatId && !(log.chatId ?? "").toLowerCase().includes(chatId.toLowerCase())) return false;
    if (user && !(log.userId ?? "").toLowerCase().includes(user.toLowerCase())) return false;
    return true;
  });

  const filtersActive = direction !== "all" || pipeline !== "all" || chatId !== "" || user !== "";

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("settings.privacyLedger.description")}</p>

      {query.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 px-3 py-2"
        >
          <span className="text-sm text-destructive">{t("settings.privacyLedger.stale")}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1">
          <Label htmlFor="ledger-direction">{t("settings.privacyLedger.filterDirection")}</Label>
          <NativeSelect
            id="ledger-direction"
            value={direction}
            onChange={(event) => setDirection(event.target.value as DirectionFilter)}
            className="w-full rounded-lg border px-3 py-2 text-sm"
          >
            <option value="all">{t("settings.privacyLedger.allDirections")}</option>
            <option value="online">{t("settings.privacyLedger.onlyOnline")}</option>
            <option value="local">{t("settings.privacyLedger.onlyLocal")}</option>
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor="ledger-pipeline">{t("settings.privacyLedger.filterPipeline")}</Label>
          <NativeSelect
            id="ledger-pipeline"
            value={pipeline}
            onChange={(event) => setPipeline(event.target.value as PipelineFilter)}
            className="w-full rounded-lg border px-3 py-2 text-sm"
          >
            <option value="all">{t("settings.privacyLedger.allOrigins")}</option>
            <option value="chat">{t("settings.privacyLedger.originChat")}</option>
            <option value="ocr">{t("settings.privacyLedger.originOcr")}</option>
            <option value="embed">{t("settings.privacyLedger.originIngest")}</option>
            <option value="other">{t("settings.privacyLedger.originOther")}</option>
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor="ledger-chat">{t("settings.privacyLedger.filterChatId")}</Label>
          <Input
            id="ledger-chat"
            value={chatId}
            onChange={(event) => setChatId(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ledger-user">{t("settings.privacyLedger.filterUser")}</Label>
          <Input id="ledger-user" value={user} onChange={(event) => setUser(event.target.value)} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t("settings.privacyLedger.filtersHint")}</p>

      {total === 0 ? (
        <div>
          <p className="text-sm font-medium">{t("settings.privacyLedger.emptyTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("settings.privacyLedger.emptyDesc")}</p>
        </div>
      ) : filtered.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {filtersActive
            ? t("settings.privacyLedger.noMatches")
            : t("settings.privacyLedger.pageUnreadable")}
        </p>
      ) : (
        <ul className="space-y-2">
          {filtered.map((log) => (
            <LedgerRow
              key={log.id}
              log={log}
              expanded={expanded === log.id}
              onToggle={() => setExpanded((current) => (current === log.id ? null : log.id))}
            />
          ))}
        </ul>
      )}

      {skipped > 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.privacyLedger.skipped", { count: skipped })}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-3 border-t pt-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => setPage((current) => Math.max(1, current - 1))}
        >
          {t("settings.privacyLedger.previous")}
        </Button>
        <p className="text-xs text-muted-foreground">
          {t("settings.privacyLedger.page", { current: page, total: totalPages })}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={page >= totalPages}
          onClick={() => setPage((current) => Math.min(current + 1, totalPages))}
        >
          {t("settings.privacyLedger.next")}
        </Button>
      </div>
    </div>
  );
}

function LedgerRow({
  log,
  expanded,
  onToggle,
}: {
  log: PrivacyLedgerRow;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t, i18n } = useTranslation();
  const pipelineLabel = PIPELINE_TAGS.has(log.pipeline)
    ? t(`settings.privacyLedger.fn.${log.pipeline}`)
    : log.pipeline;
  return (
    <li className="rounded-lg border px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="w-40 shrink-0">{formatDate(log.createdAt, i18n.language)}</span>
        <span className="w-36 shrink-0 truncate" title={log.pipeline}>
          {pipelineLabel}
        </span>
        <Badge variant="outline">
          {log.kind === "online"
            ? t("settings.privacyLedger.online")
            : t("settings.privacyLedger.local")}
        </Badge>
        <span className="w-20 shrink-0 text-right font-mono">{formatBytes(log.bytes)}</span>
        <Button
          type="button"
          size="sm"
          variant="link"
          className="ml-auto h-7 px-0 text-xs"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded
            ? t("settings.privacyLedger.hidePayload")
            : t("settings.privacyLedger.viewPayload")}
          {expanded ? (
            <ChevronDown className="ml-1 h-3 w-3" />
          ) : (
            <ChevronRight className="ml-1 h-3 w-3" />
          )}
        </Button>
      </div>

      {expanded ? (
        <div className="mt-2 space-y-2 border-t pt-2 text-xs">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
            <Detail
              label={t("settings.privacyLedger.user")}
              value={log.userId ?? t("settings.privacyLedger.system")}
            />
            <Detail label={t("settings.privacyLedger.technicalOrigin")} value={log.origin} />
            {log.providerId ? (
              <Detail label={t("settings.privacyLedger.provider")} value={log.providerId} />
            ) : null}
            {log.model ? (
              <Detail label={t("settings.privacyLedger.model")} value={log.model} />
            ) : null}
            {log.chatId ? (
              <Detail label={t("settings.privacyLedger.chat")} value={log.chatId} />
            ) : null}
            {log.documentId ? (
              <Detail label={t("settings.privacyLedger.document")} value={log.documentId} />
            ) : null}
            {log.statusCode !== null ? (
              <Detail label={t("settings.privacyLedger.status")} value={String(log.statusCode)} />
            ) : null}
            {log.bytes !== null ? (
              <Detail label={t("settings.privacyLedger.bytes")} value={formatBytes(log.bytes)} />
            ) : null}
          </dl>

          {log.kind === "local" ? (
            <p className="text-muted-foreground">{t("settings.privacyLedger.metadataOnly")}</p>
          ) : log.payload !== null ? (
            <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
              {log.payload}
            </pre>
          ) : (
            <p className="text-muted-foreground">
              {t("settings.privacyLedger.payloadUnavailable")}
            </p>
          )}
        </div>
      ) : null}
    </li>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate font-mono" title={value}>
        {value}
      </dd>
    </div>
  );
}
