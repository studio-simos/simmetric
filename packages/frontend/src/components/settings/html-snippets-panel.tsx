// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { validateSnippetHtml, validateSnippetName } from "@/lib/html-snippet-normalize";
import type { HtmlSnippet } from "@/lib/html-snippet-types";
import { useMe } from "@/queries/use-auth";
import {
  useCreateHtmlSnippet,
  useDeleteHtmlSnippet,
  useHtmlSnippets,
  useUpdateHtmlSnippet,
} from "@/queries/use-html-snippets";

const ADMIN_PERMISSION = "admin:settings";

/** The server's own prose is English: only the cases we can name are shown as they are. */
function saveErrorKey(err: unknown, t: (key: string) => string): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return t("settings.htmlSnippets.notFound");
    if (err.status === 400) return t("settings.htmlSnippets.rejected");
  }
  return t("settings.htmlSnippets.saveError");
}

function formatDate(value: string | null, locale: string): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(value));
}

export function HtmlSnippetsPanel() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const snippetsQuery = useHtmlSnippets(isAdmin);

  const [editing, setEditing] = useState<HtmlSnippet | "new" | null>(null);
  const [pendingDelete, setPendingDelete] = useState<HtmlSnippet | null>(null);

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.htmlSnippets.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  if (snippetsQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (snippetsQuery.isError && snippetsQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.htmlSnippets.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void snippetsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const snippets = snippetsQuery.data ?? [];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={() => setEditing("new")}>
          {t("settings.htmlSnippets.new")}
        </Button>
      </div>

      {snippets.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("settings.htmlSnippets.empty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("settings.htmlSnippets.nameColumn")}</TableHead>
              <TableHead>{t("settings.htmlSnippets.updatedAt")}</TableHead>
              <TableHead className="text-right">{t("settings.htmlSnippets.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {snippets.map((snippet) => (
              <TableRow key={snippet.id}>
                <TableCell className="font-medium">{snippet.name}</TableCell>
                <TableCell className="text-muted-foreground">
                  {formatDate(snippet.updatedAt ?? snippet.createdAt, i18n.language)}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setEditing(snippet)}
                      aria-label={t("settings.htmlSnippets.editNamed", { name: snippet.name })}
                    >
                      {t("settings.htmlSnippets.edit")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => setPendingDelete(snippet)}
                      aria-label={t("settings.htmlSnippets.deleteNamed", { name: snippet.name })}
                    >
                      {t("settings.htmlSnippets.delete")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {editing ? (
        <SnippetDialog
          snippet={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <DeleteDialog snippet={pendingDelete} onClose={() => setPendingDelete(null)} />
    </div>
  );
}

function SnippetDialog({ snippet, onClose }: { snippet: HtmlSnippet | null; onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(snippet?.name ?? "");
  const [html, setHtml] = useState(snippet?.html ?? "");
  const [error, setError] = useState<string | null>(null);

  const create = useCreateHtmlSnippet();
  const update = useUpdateHtmlSnippet();
  const pending = create.isPending || update.isPending;

  const save = async () => {
    const nameProblem = validateSnippetName(name);
    if (nameProblem) {
      setError(
        nameProblem === "empty"
          ? t("settings.htmlSnippets.nameRequired")
          : t("settings.htmlSnippets.nameTooLong"),
      );
      return;
    }
    if (validateSnippetHtml(html) !== null) {
      setError(t("settings.htmlSnippets.htmlTooLong"));
      return;
    }
    setError(null);
    try {
      if (snippet) {
        // Only what changed: sending the untouched half back would overwrite a
        // concurrent edit with the copy this form was opened with.
        const patch: { id: string; name?: string; html?: string } = { id: snippet.id };
        if (name.trim() !== snippet.name) patch.name = name;
        if (html !== snippet.html) patch.html = html;
        if (patch.name === undefined && patch.html === undefined) {
          onClose();
          return;
        }
        await update.mutateAsync(patch);
      } else {
        await create.mutateAsync({ name, html });
      }
      toast.success(t("settings.htmlSnippets.saved"));
      onClose();
    } catch (err) {
      setError(saveErrorKey(err, t));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {snippet ? t("settings.htmlSnippets.titleEdit") : t("settings.htmlSnippets.titleNew")}
          </DialogTitle>
          <DialogDescription>{t("settings.htmlSnippets.sanitized")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="snippet-name">{t("settings.htmlSnippets.name")}</Label>
            <Input
              id="snippet-name"
              aria-label={t("settings.htmlSnippets.name")}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="snippet-html">{t("settings.htmlSnippets.html")}</Label>
            <Textarea
              id="snippet-html"
              aria-label={t("settings.htmlSnippets.html")}
              className="min-h-48 font-mono text-xs"
              value={html}
              onChange={(event) => {
                setHtml(event.target.value);
                setError(null);
              }}
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void save()} disabled={pending}>
            {t("settings.htmlSnippets.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ snippet, onClose }: { snippet: HtmlSnippet | null; onClose: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteHtmlSnippet();

  const confirm = async () => {
    if (!snippet) return;
    try {
      await remove.mutateAsync({ id: snippet.id });
      toast.success(t("settings.htmlSnippets.deleted"));
      onClose();
    } catch (err) {
      toast.error(saveErrorKey(err, t));
    }
  };

  return (
    <AlertDialog open={snippet !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("settings.htmlSnippets.deleteTitle", { name: snippet?.name ?? "" })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("settings.htmlSnippets.deleteDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={remove.isPending}
            // Radix closes on click by design; here the row must not vanish
            // before the server has answered.
            onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            {t("settings.htmlSnippets.deleteConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
