// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { useMe } from "@/queries/use-auth";
import { useUpdateInstructions } from "@/queries/use-profile";

const MAX_LENGTH = 4000;

export function InstructionsPanel() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const user = me.data;

  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const update = useUpdateInstructions(user?.id ?? "");

  // Seeded once per user: a background refetch of the profile must not wipe
  // instructions that are being typed but not saved yet.
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (!user || seededFor.current === user.id) return;
    seededFor.current = user.id;
    setValue(user.customInstructions ?? "");
  }, [user]);

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (me.isError || !user) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.instructions.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const dirty = value !== (user.customInstructions ?? "");
  const format = new Intl.NumberFormat(i18n.language);

  const save = () => {
    const trimmed = value.trim();
    setError(null);
    update.mutate(trimmed.length > 0 ? trimmed : null, {
      onSuccess: () => {
        setValue(trimmed);
        toast.success(t("settings.instructions.saved"));
      },
      onError: (err) =>
        setError(
          err instanceof ApiError && err.message
            ? err.message
            : t("settings.instructions.saveError"),
        ),
    });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor="profile-instructions" className="text-sm font-medium">
          {t("settings.instructions.label")}
        </label>
        <Textarea
          id="profile-instructions"
          aria-label={t("settings.instructions.label")}
          rows={8}
          maxLength={MAX_LENGTH}
          placeholder={t("settings.instructions.placeholder")}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <p className="text-right text-xs text-muted-foreground">
          {`${format.format(value.length)} / ${format.format(MAX_LENGTH)}`}
        </p>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" disabled={!dirty || update.isPending} onClick={save}>
          {update.isPending ? t("settings.instructions.saving") : t("settings.instructions.save")}
        </Button>
      </div>
    </div>
  );
}
