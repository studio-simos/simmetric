// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import type { DlpPattern } from "@/lib/dlp-pattern-normalize";
import { isWasmLoadError } from "@/lib/wasm-normalizers";
import { useMe } from "@/queries/use-auth";
import {
  useCreateDlpPattern,
  useDeleteDlpPattern,
  useDlpPatterns,
  useUpdateDlpPattern,
} from "@/queries/use-dlp-patterns";

const NAME_RE = /^[a-z0-9_]+$/;
const FLAGS_RE = /^[a-z]*$/i;
const DEFAULT_FLAGS = "gu";
const DEFAULT_REPLACEMENT = "[REDACTED]";

function compileError(source: string, flags: string): string | null {
  try {
    new RegExp(source, flags || DEFAULT_FLAGS);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function writeError(error: unknown): "missing" | "server" | "unknown" {
  if (error instanceof ApiError) {
    if (error.status === 404) return "missing";
    if (error.status < 500) return "server";
  }
  return "unknown";
}

export function DlpPatternsPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");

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
        <p className="text-sm text-muted-foreground">{t("settings.dlpPatterns.profileError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  return <DlpPatternsBody />;
}

function DlpPatternsBody() {
  const { t } = useTranslation();
  const query = useDlpPatterns();
  const update = useUpdateDlpPattern();
  const remove = useDeleteDlpPattern();

  const [dialog, setDialog] = useState<{ pattern: DlpPattern | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DlpPattern | null>(null);

  if (query.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (query.isError && query.data === undefined) {
    // A WASM load failure has no TS fallback (Q6=b): show the localized
    // wasm error state instead of the HTTP one — same pattern as DlpWasmStatus.
    const wasmFailed = isWasmLoadError(query.error);
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {wasmFailed ? t("wasm.loadError") : t("settings.dlpPatterns.loadError")}
        </p>
        <Button type="button" size="sm" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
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
        <p className="text-sm text-muted-foreground">{t("settings.dlpPatterns.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const { patterns, skipped } = query.data;

  const toggle = async (pattern: DlpPattern, isEnabled: boolean) => {
    try {
      const updated = await update.mutateAsync({ id: pattern.id, data: { isEnabled } });
      if (updated.id !== pattern.id || updated.isEnabled !== isEnabled) {
        await query.refetch();
        toast.error(t("settings.dlpPatterns.unknown"));
        return;
      }
      toast.success(t("settings.dlpPatterns.saved"));
    } catch (error) {
      const kind = writeError(error);
      if (kind === "missing") {
        await query.refetch();
        toast.error(t("settings.dlpPatterns.missing"));
        return;
      }
      if (kind === "server") {
        toast.error((error as ApiError).message || t("settings.dlpPatterns.saveError"));
        return;
      }
      await query.refetch();
      toast.error(t("settings.dlpPatterns.unknown"));
    }
  };

  const confirmDelete = async () => {
    if (deleteTarget === null) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await remove.mutateAsync(target.id);
      toast.success(t("settings.dlpPatterns.deleted"));
    } catch (error) {
      const kind = writeError(error);
      if (kind === "missing") {
        await query.refetch();
        toast.error(t("settings.dlpPatterns.missing"));
        return;
      }
      if (kind === "server") {
        toast.error((error as ApiError).message || t("settings.dlpPatterns.deleteError"));
        return;
      }
      await query.refetch();
      toast.error(t("settings.dlpPatterns.unknown"));
    }
  };

  const closeDialog = () => {
    setDialog(null);
    void query.refetch();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.dlpPatterns.description")}</p>
        <Button type="button" size="sm" onClick={() => setDialog({ pattern: null })}>
          <Plus className="mr-1 h-4 w-4" />
          {t("settings.dlpPatterns.add")}
        </Button>
      </div>

      {query.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 px-3 py-2"
        >
          <span className="text-sm text-destructive">{t("settings.dlpPatterns.loadError")}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}

      {patterns.length === 0 ? (
        skipped > 0 ? (
          <div className="flex flex-col items-start gap-3">
            <p role="status" className="text-sm text-muted-foreground">
              {t("settings.dlpPatterns.allUnreadable", { count: skipped })}
            </p>
            <Button type="button" size="sm" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.dlpPatterns.empty")}
          </p>
        )
      ) : (
        <ul className="space-y-2">
          {patterns.map((pattern) => (
            <li
              key={pattern.id}
              className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium" title={pattern.displayName}>
                    {pattern.displayName}
                  </span>
                  {pattern.isBuiltIn ? <Badge>{t("settings.dlpPatterns.builtIn")}</Badge> : null}
                </div>
                <p className="truncate font-mono text-xs text-muted-foreground">{pattern.name}</p>
              </div>
              <Switch
                aria-label={t("settings.dlpPatterns.toggle", { name: pattern.displayName })}
                checked={pattern.isEnabled}
                disabled={update.isPending}
                onCheckedChange={(value) => void toggle(pattern, value)}
              />
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("settings.dlpPatterns.edit", { name: pattern.displayName })}
                onClick={() => setDialog({ pattern })}
              >
                <Pencil className="h-4 w-4" />
              </Button>
              {pattern.isBuiltIn ? null : (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t("settings.dlpPatterns.delete", { name: pattern.displayName })}
                  onClick={() => setDeleteTarget(pattern)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {skipped > 0 && patterns.length > 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.dlpPatterns.skipped", { count: skipped })}
        </p>
      ) : null}

      {dialog ? <PatternDialog pattern={dialog.pattern} onClose={closeDialog} /> : null}

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("settings.dlpPatterns.deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("settings.dlpPatterns.deleteBody", { name: deleteTarget?.displayName ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={() => setDeleteTarget(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => void confirmDelete()}
            >
              {t("settings.dlpPatterns.deleteConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PatternDialog({ pattern, onClose }: { pattern: DlpPattern | null; onClose: () => void }) {
  const { t } = useTranslation();
  const create = useCreateDlpPattern();
  const update = useUpdateDlpPattern();
  const builtIn = pattern?.isBuiltIn === true;

  const [name, setName] = useState(pattern?.name ?? "");
  const [displayName, setDisplayName] = useState(pattern?.displayName ?? "");
  const [source, setSource] = useState(pattern?.pattern ?? "");
  const [flags, setFlags] = useState(pattern?.patternFlags ?? DEFAULT_FLAGS);
  const [replacement, setReplacement] = useState(pattern?.replacement ?? DEFAULT_REPLACEMENT);
  const [enabled, setEnabled] = useState(pattern?.isEnabled ?? true);
  const [sample, setSample] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const preview = useMemo(() => {
    if (builtIn || source.trim() === "" || sample === "") return null;
    // The scan loop is global; a pattern without `g` would loop server-side,
    // and previewing it under different flags would show a count the masking
    // does not match. No `g` means no preview and no save.
    if (!flags.includes("g")) return null;
    try {
      const regex = new RegExp(source, flags);
      // matchAll advances by code point over zero-length matches, so an emoji
      // cannot trap the loop; the count and the masking share the same flags.
      const count = [...sample.matchAll(regex)].length;
      const masked = sample.replace(regex, replacement);
      return { count, masked };
    } catch {
      return null;
    }
  }, [builtIn, source, flags, sample, replacement]);

  const pending = create.isPending || update.isPending;

  const submit = async () => {
    if (displayName.trim() === "" || displayName.trim().length > 200) {
      setProblem(t("settings.dlpPatterns.invalidDisplayName"));
      return;
    }
    if (pattern === null && (!NAME_RE.test(name.trim()) || name.trim().length > 100)) {
      setProblem(t("settings.dlpPatterns.invalidName"));
      return;
    }
    if (!builtIn) {
      // Flags first: an invalid flag string must not hide behind V8's regex
      // error, and a global flag is what the backend scan loop requires.
      if (!FLAGS_RE.test(flags) || flags.length > 10 || !flags.includes("g")) {
        setProblem(t("settings.dlpPatterns.invalidFlags"));
        return;
      }
      if (source.trim() === "") {
        setProblem(
          t("settings.dlpPatterns.invalidPattern", {
            message: t("settings.dlpPatterns.patternRequired"),
          }),
        );
        return;
      }
      if (source.length > 2000) {
        setProblem(t("settings.dlpPatterns.patternTooLong"));
        return;
      }
      const error = compileError(source, flags);
      if (error !== null) {
        setProblem(t("settings.dlpPatterns.invalidPattern", { message: error }));
        return;
      }
      if (replacement.length > 100) {
        setProblem(t("settings.dlpPatterns.invalidReplacement"));
        return;
      }
    }

    setProblem(null);
    try {
      if (pattern === null) {
        const created = await create.mutateAsync({
          name: name.trim(),
          displayName: displayName.trim(),
          pattern: source,
          patternFlags: flags,
          replacement,
          isEnabled: enabled,
        });
        if (!created.id) {
          toast.error(t("settings.dlpPatterns.unknown"));
          onClose();
          return;
        }
        toast.success(t("settings.dlpPatterns.created"));
        onClose();
        return;
      }

      const updated = await update.mutateAsync({
        id: pattern.id,
        data: builtIn
          ? { displayName: displayName.trim(), isEnabled: enabled }
          : {
              displayName: displayName.trim(),
              ...(source !== pattern.pattern ? { pattern: source } : {}),
              ...(flags !== pattern.patternFlags ? { patternFlags: flags } : {}),
              ...(replacement !== pattern.replacement ? { replacement } : {}),
              isEnabled: enabled,
            },
      });
      if (updated.id !== pattern.id) {
        toast.error(t("settings.dlpPatterns.unknown"));
        onClose();
        return;
      }
      toast.success(t("settings.dlpPatterns.saved"));
      onClose();
    } catch (error) {
      const kind = writeError(error);
      // A 4xx is the server refusing the write; 5xx, network failures and an
      // unreadable 2xx leave the outcome unknown — close and let the list
      // re-read rather than letting the admin retry over a write that landed.
      if (kind === "server") {
        setProblem((error as ApiError).message || t("settings.dlpPatterns.saveError"));
        return;
      }
      toast.error(
        kind === "missing" ? t("settings.dlpPatterns.missing") : t("settings.dlpPatterns.unknown"),
      );
      onClose();
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-[720px] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {pattern === null
              ? t("settings.dlpPatterns.createTitle")
              : t("settings.dlpPatterns.editTitle")}
          </DialogTitle>
          {builtIn ? (
            <DialogDescription>{t("settings.dlpPatterns.builtInFrozen")}</DialogDescription>
          ) : null}
        </DialogHeader>

        <div className="space-y-3">
          {pattern === null ? (
            <div className="space-y-1.5">
              <Label htmlFor="dlp-pattern-name">{t("settings.dlpPatterns.nameLabel")}</Label>
              <Input
                id="dlp-pattern-name"
                className="font-mono"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={pending}
              />
              <p className="text-xs text-muted-foreground">{t("settings.dlpPatterns.nameHint")}</p>
            </div>
          ) : (
            <p className="font-mono text-xs text-muted-foreground">{pattern.name}</p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="dlp-pattern-display">
              {t("settings.dlpPatterns.displayNameLabel")}
            </Label>
            <Input
              id="dlp-pattern-display"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              disabled={pending}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dlp-pattern-source">{t("settings.dlpPatterns.patternLabel")}</Label>
            <Textarea
              id="dlp-pattern-source"
              className="font-mono"
              rows={2}
              value={source}
              onChange={(event) => setSource(event.target.value)}
              disabled={pending || builtIn}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="dlp-pattern-flags">{t("settings.dlpPatterns.flagsLabel")}</Label>
              <Input
                id="dlp-pattern-flags"
                className="font-mono"
                value={flags}
                onChange={(event) => setFlags(event.target.value)}
                disabled={pending || builtIn}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="dlp-pattern-replacement">
                {t("settings.dlpPatterns.replacementLabel")}
              </Label>
              <Input
                id="dlp-pattern-replacement"
                className="font-mono"
                value={replacement}
                onChange={(event) => setReplacement(event.target.value)}
                disabled={pending || builtIn}
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Switch
              id="dlp-pattern-enabled"
              aria-label={t("settings.dlpPatterns.enabledLabel")}
              checked={enabled}
              disabled={pending}
              onCheckedChange={setEnabled}
            />
            <Label htmlFor="dlp-pattern-enabled">{t("settings.dlpPatterns.enabledLabel")}</Label>
          </div>

          {builtIn ? null : (
            <div className="space-y-2 rounded-xl border p-3">
              <Label htmlFor="dlp-pattern-sample">{t("settings.dlpPatterns.sampleLabel")}</Label>
              <Textarea
                id="dlp-pattern-sample"
                rows={2}
                maxLength={10_000}
                value={sample}
                onChange={(event) => setSample(event.target.value.slice(0, 10_000))}
                disabled={pending}
              />
              {preview ? (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">
                    {t("settings.dlpPatterns.previewCount", { count: preview.count })}
                  </p>
                  <p className="text-xs font-medium">{t("settings.dlpPatterns.previewResult")}</p>
                  <pre className="overflow-x-auto rounded-md bg-muted px-2 py-1 text-xs">
                    {preview.masked}
                  </pre>
                </div>
              ) : null}
            </div>
          )}

          {problem ? (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" size="sm" disabled={pending} onClick={() => void submit()}>
            {pending
              ? t("settings.dlpPatterns.saving")
              : pattern === null
                ? t("settings.dlpPatterns.create")
                : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
