// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Markdown } from "@/components/chat/markdown";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { ARCHIVE_CATEGORIES, type ArchiveCategory, type ArchivePage } from "@/lib/archive-types";
import { queryKeys } from "@/lib/query-keys";
import { useCreatePage, useUpdatePage } from "@/queries/use-archives";
import { NativeSelect } from "@/components/ui/native-select";

/**
 * Create or edit a wiki page. Editing sends `{ body }` only: the server
 * recomposes the frontmatter, so the page's metadata survives a body edit.
 */
export function ArchivePageEditor({
  archiveId,
  page,
  onClose,
}: {
  archiveId: string;
  page?: ArchivePage;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const createPage = useCreatePage();
  const updatePage = useUpdatePage();

  const isEdit = page !== undefined;
  const [title, setTitle] = useState(page?.title ?? "");
  const [category, setCategory] = useState<ArchiveCategory>(page?.category ?? "concepts");
  const [body, setBody] = useState(page?.bodyText ?? "");
  const [preview, setPreview] = useState(false);
  const [violations, setViolations] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // A 409 means the server has a newer version: the draft stays visible, but
  // it can no longer be written until the user reopens the page.
  const [conflicted, setConflicted] = useState(false);

  const pending = createPage.isPending || updatePage.isPending;
  const bodyChanged = page ? body !== page.bodyText : body.trim() !== "";
  const canSubmit = body.trim() !== "" && bodyChanged && !pending && !conflicted;

  const submit = async () => {
    setError(null);
    setViolations([]);
    try {
      if (page) {
        await updatePage.mutateAsync({ archiveId, slug: page.slug, body });
        toast.success(t("knowledge.wiki.page.saved"));
      } else {
        const trimmedTitle = title.trim();
        await createPage.mutateAsync({
          archiveId,
          ...(trimmedTitle ? { title: trimmedTitle } : {}),
          content: body,
          category,
        });
        toast.success(t("knowledge.wiki.page.created"));
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        const details = err.details as { violations?: unknown } | undefined;
        const list = Array.isArray(details?.violations)
          ? details.violations.filter((item): item is string => typeof item === "string")
          : [];
        if (list.length > 0) {
          setViolations(list);
          return;
        }
        setError(err.message);
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        setError(t("knowledge.wiki.page.conflict"));
        setConflicted(true);
        if (page) {
          // The editor keeps the draft; the cache must show what the server has.
          void client.invalidateQueries({
            queryKey: queryKeys.archives.page(archiveId, page.slug),
          });
        }
        return;
      }
      setError(err instanceof ApiError ? err.message : t("common.error"));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t("knowledge.wiki.page.editTitle") : t("knowledge.wiki.page.createTitle")}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          {isEdit ? null : (
            <>
              <div className="space-y-2">
                <Label htmlFor="page-title">{t("knowledge.wiki.page.title")}</Label>
                <Input
                  id="page-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="page-category">{t("knowledge.wiki.page.category")}</Label>
                <NativeSelect
                  id="page-category"
                  value={category}
                  onChange={(event) => setCategory(event.target.value as ArchiveCategory)}
                  className="h-9 w-full rounded-md border px-2 text-sm"
                >
                  {ARCHIVE_CATEGORIES.map((item) => (
                    <option key={item} value={item}>
                      {t(`knowledge.wiki.category.${item}`)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </>
          )}

          {violations.length > 0 ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
            >
              <p className="mb-1 font-medium">{t("knowledge.wiki.page.violations")}</p>
              <ul className="list-inside list-disc">
                {violations.map((violation) => (
                  <li key={violation}>{violation}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-between">
            <Label htmlFor="page-body">{t("knowledge.wiki.page.content")}</Label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setPreview((value) => !value)}
            >
              {preview ? t("knowledge.wiki.page.source") : t("knowledge.wiki.page.preview")}
            </Button>
          </div>
          {preview ? (
            <div className="max-h-[50vh] min-h-40 overflow-y-auto rounded-md border p-3">
              <Markdown content={body} />
            </div>
          ) : (
            <textarea
              id="page-body"
              aria-label={t("knowledge.wiki.page.content")}
              rows={12}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              className="w-full rounded-md border px-3 py-2 font-mono text-sm leading-6 outline-none focus:border-ring/60"
            />
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!canSubmit}>
            {isEdit ? t("knowledge.wiki.page.save") : t("knowledge.wiki.page.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
