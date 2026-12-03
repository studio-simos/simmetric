// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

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
import type { MarketplaceEntry } from "@/lib/marketplace-types";

interface MarketplaceInstallDialogProps {
  entry: MarketplaceEntry | null;
  workspaceId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (credential?: string) => void | Promise<void>;
  busy: boolean;
}

/**
 * quick 261117-stu: the pre-install confirmation, which becomes a credential
 * prompt for a static entry. The credential is write-only: the field starts
 * empty on every open, is never pre-filled, and is required for `authType`
 * "static". Non-static entries install from the confirmation alone.
 */
export function MarketplaceInstallDialog({
  entry,
  workspaceId,
  open,
  onOpenChange,
  onConfirm,
  busy,
}: MarketplaceInstallDialogProps): ReactNode {
  const { t } = useTranslation();
  const [credential, setCredential] = useState("");
  const [error, setError] = useState<string | null>(null);

  const isStatic = entry?.authType === "static";

  // A different entry (or a reopen) starts from an empty field.
  useEffect(() => {
    setCredential("");
    setError(null);
  }, [entry?.id, open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !entry) return;
    const secret = credential.trim();
    if (isStatic && secret.length === 0) {
      setError(t("marketplace.installCredentialRequired"));
      return;
    }
    setError(null);
    await onConfirm(isStatic ? secret : undefined);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t("marketplace.installTitle")}</DialogTitle>
            <DialogDescription>
              {t("marketplace.installBody", {
                name: entry?.name ?? "",
                workspace: workspaceId ?? "",
              })}
            </DialogDescription>
          </DialogHeader>

          {isStatic ? (
            <div className="space-y-2">
              <Label htmlFor="marketplace-install-credential">
                {t("marketplace.installCredential")}
              </Label>
              <Input
                id="marketplace-install-credential"
                type="password"
                autoComplete="new-password"
                value={credential}
                onChange={(event) => setCredential(event.target.value)}
                disabled={busy}
              />
              <p className="text-xs text-muted-foreground">
                {t("marketplace.installShapeHint", {
                  header: entry?.authHeaderName ?? "Authorization",
                  prefix: entry?.authValuePrefix ?? "Bearer ",
                })}
              </p>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t("marketplace.installing") : t("marketplace.install")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
