// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AVATAR_MAX_SIZE_CEILING_KB,
  AVATAR_MAX_SIZE_FLOOR_KB,
  DEFAULT_AVATAR_MAX_SIZE_KB,
  avatarMaxBytesFromKb,
  parseAvatarMaxSizeKb,
} from "@simmetric-chat/shared/constants/avatar";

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
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { formatBytes } from "@/lib/format-bytes";
import { getDisplayName, getInitials } from "@/lib/profile";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useAuthConfig } from "@/queries/use-auth-lifecycle";
import { useRemoveAvatar, useUpdateProfile, useUploadAvatar } from "@/queries/use-profile";
import { useSystemSettings, useUpdateAvatarCap } from "@/queries/use-system-settings";

const EMAIL_RE = /^\S+@\S+\.\S+$/;

/** The admin gate of the instance cap section (T-259-13). The route is the authority. */
const ADMIN_PERMISSION = "admin:settings";

/** The global-only row the admin field seeds from (whole-value write, no org). */
const AVATAR_CAP_KEY = "AVATAR_MAX_SIZE_KB";

const CAP_HINT_ID = "profile-avatar-cap-hint";
const CAP_EMPTY_HINT_ID = "profile-avatar-cap-empty-hint";
const CAP_ENV_NOTE_ID = "profile-avatar-cap-env-note";

/** Server messages win: they carry the reason (duplicate email, rejected file). */
function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

export function ProfilePanel() {
  const { t } = useTranslation();
  const me = useMe();
  const user = me.data;
  // Declared above the early returns (rules of hooks): the effective avatar cap
  // comes from the public auth-config seam, never computed in the client.
  const authConfig = useAuthConfig();
  const maxAvatarBytes = authConfig.data?.maxAvatarBytes;
  // Defence in depth: the section is hidden for a non-admin and the read is
  // skipped entirely, but the server `requireAdmin` remains the authority.
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const updateCap = useUpdateAvatarCap();

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Only user edits live in state; the field follows the stored seed until the
  // operator types, so a refetch cannot turn an untouched field into a write.
  const [capDraft, setCapDraft] = useState<string | null>(null);
  const [capError, setCapError] = useState<string | null>(null);
  const [capClamp, setCapClamp] = useState<string | null>(null);

  const update = useUpdateProfile(user?.id ?? "");
  const upload = useUploadAvatar(user?.id ?? "");
  const remove = useRemoveAvatar(user?.id ?? "");

  const settingsMap = useMemo(
    () => settingsValueMap(settingsQuery.data ?? []),
    [settingsQuery.data],
  );

  // Seeded once per user, not on every cache write: uploading an avatar
  // rewrites the cached user, and re-seeding would drop the edits in the form.
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (!user || seededFor.current === user.id) return;
    seededFor.current = user.id;
    setFirstName(user.firstName ?? "");
    setLastName(user.lastName ?? "");
    setEmail(user.email);
  }, [user]);

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-16 rounded-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }

  if (me.isError || !user) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.profile.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const currentFirst = user.firstName ?? "";
  const currentLast = user.lastName ?? "";
  const dirty = firstName !== currentFirst || lastName !== currentLast || email !== user.email;
  const busy = update.isPending || upload.isPending || remove.isPending;

  // The admin field seeds from the global stored row. Only a canonical integer
  // is a stored value; an empty sentinel (or junk) means "fall back to ENV then
  // the default", and the field renders empty — the default is never materialised.
  const storedEntry = settingsMap.get(AVATAR_CAP_KEY);
  // WR-259-02: one parser with the server. The panel additionally refuses a
  // negative value client-side (the UI-SPEC's "negative = invalid" rule), so
  // only `>= 0` canonical integers seed the field.
  const parsedStoredKb = storedEntry ? parseAvatarMaxSizeKb(storedEntry.value) : null;
  const storedKb = parsedStoredKb !== null && parsedStoredKb >= 0 ? parsedStoredKb : null;
  const capSeedValue = storedKb === null ? "" : String(storedKb);
  const capFieldValue = capDraft ?? capSeedValue;
  // UI review fix: the admin save is dirty-gated like the personal save, so an
  // unchanged value cannot be re-written (and cannot toast a false success).
  const capDirty = capDraft !== null && capDraft !== capSeedValue;
  const capDescribedBy = [
    CAP_HINT_ID,
    CAP_EMPTY_HINT_ID,
    storedEntry?.envOverridden === true ? CAP_ENV_NOTE_ID : null,
  ]
    .filter((id): id is string => id !== null)
    .join(" ");

  const saveCap = async () => {
    setCapError(null);
    setCapClamp(null);
    const trimmed = capFieldValue.trim();
    let input: { maxSizeKb: number | null };
    if (trimmed === "") {
      // The empty convention (D-05): no DB row, fall back to ENV then default.
      input = { maxSizeKb: null };
    } else {
      const parsed = parseAvatarMaxSizeKb(trimmed);
      if (parsed === null || parsed < 0) {
        // Non-integer or negative: rejected locally, no request. An integer out
        // of range is sent on purpose — the server clamps it (the clamp case).
        setCapError(t("settings.profile.avatarCap.invalid"));
        return;
      }
      input = { maxSizeKb: parsed };
    }
    const submittedKb = input.maxSizeKb;
    const submittedDraft = capDraft;
    try {
      const echo = await updateCap.mutateAsync(input);
      const echoed = echo.maxSizeKb === null ? "" : String(echo.maxSizeKb);
      // An edit typed while the request was in flight was not sent and must
      // survive; only a field still showing what was sent adopts the echo.
      setCapDraft((existing) => (existing === submittedDraft ? echoed : existing));
      if (typeof submittedKb === "number" && echo.maxSizeKb !== submittedKb) {
        setCapClamp(formatBytes(echo.maxAvatarBytes));
      }
      toast.success(t("settings.profile.avatarCap.saved"));
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setCapError(t("settings.adminOnly"));
      } else {
        setCapError(t("settings.profile.avatarCap.saveError"));
      }
    }
  };

  const save = () => {
    const nextFirst = firstName.trim();
    const nextLast = lastName.trim();
    const nextEmail = email.trim();
    if (!nextFirst) {
      setError(t("settings.profile.nameRequired"));
      return;
    }
    if (!EMAIL_RE.test(nextEmail)) {
      setError(t("settings.profile.emailInvalid"));
      return;
    }
    setError(null);
    update.mutate(
      { firstName: nextFirst, lastName: nextLast || null, email: nextEmail },
      {
        onSuccess: () => {
          // The saved form holds the trimmed values, so nothing stays dirty.
          setFirstName(nextFirst);
          setLastName(nextLast);
          setEmail(nextEmail);
          toast.success(t("settings.profile.saved"));
        },
        onError: (err) => setError(messageFor(err, t("settings.profile.saveError"))),
      },
    );
  };

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    if (typeof maxAvatarBytes === "number" && file.size > maxAvatarBytes) {
      setError(
        t("settings.profile.avatarCap.tooLarge", { size: formatBytes(maxAvatarBytes) }),
      );
      return;
    }
    upload.mutate(file, {
      onSuccess: () => toast.success(t("settings.profile.avatarSaved")),
      onError: (err) => {
        if (err instanceof ApiError && (err.status === 413 || err.code === "file_too_large")) {
          const detailsMaxBytes = (err.details as { maxBytes?: unknown } | undefined)?.maxBytes;
          const size = typeof detailsMaxBytes === "number" ? detailsMaxBytes : maxAvatarBytes;
          setError(
            typeof size === "number"
              ? t("settings.profile.avatarCap.tooLarge", { size: formatBytes(size) })
              : t("settings.profile.avatarCap.loadError"),
          );
          return;
        }
        setError(messageFor(err, t("settings.profile.avatarError")));
      },
    });
  };

  const confirmRemove = () => {
    setError(null);
    remove.mutate(undefined, {
      onSuccess: () => {
        setRemoveOpen(false);
        toast.success(t("settings.profile.avatarRemoved"));
      },
      onError: (err) => {
        setRemoveOpen(false);
        setError(messageFor(err, t("settings.profile.avatarError")));
      },
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Avatar className="h-16 w-16 text-lg">
          {user.avatar ? <AvatarImage src={user.avatar} alt="" /> : null}
          <AvatarFallback>{getInitials(getDisplayName(user))}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="truncate font-medium">{getDisplayName(user)}</p>
          <p className="truncate text-sm text-muted-foreground">{user.email}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="sr-only"
              aria-label={t("settings.profile.avatarUpload")}
              aria-describedby={
                typeof maxAvatarBytes === "number" ? "profile-avatar-cap" : undefined
              }
              onChange={pickFile}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {t("settings.profile.avatarUpload")}
            </Button>
            {user.avatar ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-muted-foreground hover:text-destructive"
                disabled={busy}
                onClick={() => setRemoveOpen(true)}
              >
                {t("settings.profile.avatarRemove")}
              </Button>
            ) : null}
          </div>
          {typeof maxAvatarBytes === "number" ? (
            <p id="profile-avatar-cap" className="mt-1 text-xs text-muted-foreground">
              {t("settings.profile.avatarCap.notice", { size: formatBytes(maxAvatarBytes) })}
            </p>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="profile-first">{t("settings.profile.firstName")}</Label>
          <Input
            id="profile-first"
            value={firstName}
            maxLength={100}
            onChange={(event) => setFirstName(event.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="profile-last">{t("settings.profile.lastName")}</Label>
          <Input
            id="profile-last"
            value={lastName}
            maxLength={100}
            onChange={(event) => setLastName(event.target.value)}
          />
        </div>
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor="profile-email">{t("settings.profile.email")}</Label>
          <Input
            id="profile-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" disabled={!dirty || busy} onClick={save}>
          {update.isPending ? t("settings.profile.saving") : t("settings.profile.save")}
        </Button>
      </div>

      {isAdmin ? (
        <section className="space-y-3 border-t border-border/60 pt-6">
          <h3 className="text-sm font-medium">{t("settings.profile.avatarCap.title")}</h3>
          <p className="text-sm text-muted-foreground">
            {t("settings.profile.avatarCap.description")}
          </p>

          {settingsQuery.isLoading ? (
            <div role="status" aria-label={t("common.loading")}>
              <Skeleton className="h-24 w-full" />
            </div>
          ) : settingsQuery.isError && settingsQuery.data === undefined ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-muted-foreground">
                {t("settings.profile.avatarCap.loadError")}
              </p>
              <Button type="button" size="sm" variant="secondary" onClick={() => void settingsQuery.refetch()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : (
            <>
              <div className="grid gap-2">
                <Label htmlFor="profile-avatar-cap-input">
                  {t("settings.profile.avatarCap.label")}
                </Label>
                <Input
                  id="profile-avatar-cap-input"
                  type="number"
                  inputMode="numeric"
                  step={1}
                  className="w-40"
                  value={capFieldValue}
                  aria-describedby={capDescribedBy}
                  aria-invalid={capError !== null}
                  onChange={(event) => {
                    setCapDraft(event.target.value);
                    setCapError(null);
                    setCapClamp(null);
                  }}
                />
                <p id={CAP_HINT_ID} className="text-xs text-muted-foreground">
                  {t("settings.profile.avatarCap.hint", {
                    min: AVATAR_MAX_SIZE_FLOOR_KB,
                    max: AVATAR_MAX_SIZE_CEILING_KB,
                  })}
                </p>
                <p id={CAP_EMPTY_HINT_ID} className="text-xs text-muted-foreground">
                  {t("settings.profile.avatarCap.emptyHint", {
                    size: formatBytes(avatarMaxBytesFromKb(DEFAULT_AVATAR_MAX_SIZE_KB)),
                  })}
                </p>
                {storedEntry?.envOverridden === true ? (
                  <p id={CAP_ENV_NOTE_ID} className="text-xs text-muted-foreground">
                    {t("settings.profile.avatarCap.envNote")}
                  </p>
                ) : null}
              </div>

              {typeof maxAvatarBytes === "number" ? (
                <p className="text-xs text-muted-foreground">
                  {t("settings.profile.avatarCap.effective", {
                    size: formatBytes(maxAvatarBytes),
                  })}
                </p>
              ) : null}

              {capClamp !== null ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {t("settings.profile.avatarCap.clamped", { size: capClamp })}
                </p>
              ) : null}

              {capError !== null ? (
                <p role="alert" className="text-sm text-destructive">
                  {capError}
                </p>
              ) : null}

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  disabled={updateCap.isPending || !capDirty}
                  onClick={() => void saveCap()}
                >
                  {updateCap.isPending
                    ? t("settings.profile.avatarCap.saving")
                    : t("settings.profile.avatarCap.save")}
                </Button>
              </div>
            </>
          )}
        </section>
      ) : null}

      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.profile.avatarRemoveTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.profile.avatarRemoveDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmRemove}>
              {t("settings.profile.avatarRemoveConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
