// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";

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
import { ApiError } from "@/lib/api";
import { useSavePluginLicense, useVerifyPluginLicense } from "@/queries/use-plugins";

/**
 * Licences are only meaningful for `licenseMode: "platform"` rows. The pasted
 * key is verified before it is stored: "Verifica" probes without persisting,
 * "Salva" persists only if the server accepts it.
 */
export function PluginLicenseDialog({
  pluginId,
  pluginName,
  open,
  onOpenChange,
}: {
  pluginId: string;
  pluginName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const verify = useVerifyPluginLicense();
  const save = useSavePluginLicense();
  const [key, setKey] = useState("");
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);

  const canSubmit = key.trim().length > 0 && !verify.isPending && !save.isPending;

  const runVerify = async () => {
    setOutcome(null);
    try {
      const result = await verify.mutateAsync({ id: pluginId, licenseKey: key.trim() });
      if (!result) {
        setOutcome({ ok: false, text: t("plugins.license.unknown") });
      } else if (result.licenseStatus === "verified") {
        setOutcome({ ok: true, text: t("plugins.license.verified") });
      } else {
        setOutcome({
          ok: false,
          text: t(`plugins.license.reason.${result.licenseStatus}`, {
            defaultValue: result.licenseStatus,
          }),
        });
      }
    } catch (error) {
      setOutcome({
        ok: false,
        text:
          error instanceof ApiError && error.status === 403
            ? t("plugins.forbidden")
            : t("plugins.license.verifyFailed"),
      });
    }
  };

  const runSave = async () => {
    setOutcome(null);
    try {
      await save.mutateAsync({ id: pluginId, licenseKey: key.trim() });
      toast.success(t("plugins.license.saved", { name: pluginName }));
      setKey("");
      onOpenChange(false);
    } catch (error) {
      setOutcome({
        ok: false,
        text:
          error instanceof ApiError && error.status === 400
            ? t("plugins.license.rejected")
            : t("plugins.license.saveFailed"),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("plugins.license.title", { name: pluginName })}</DialogTitle>
          <DialogDescription>{t("plugins.license.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <Label htmlFor="plugin-license-key">{t("plugins.license.key")}</Label>
          <Input
            id="plugin-license-key"
            type="password"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder={t("plugins.license.keyPlaceholder")}
          />
        </div>

        {outcome ? (
          <p
            role="status"
            className={
              outcome.ok
                ? "flex items-center gap-1.5 text-sm"
                : "flex items-center gap-1.5 text-sm text-destructive"
            }
          >
            {outcome.ok ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}
            {outcome.text}
          </p>
        ) : null}

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!canSubmit}
            onClick={() => void runVerify()}
          >
            <ShieldCheck className="h-4 w-4" /> {t("plugins.license.verify")}
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={() => void runSave()}>
            {save.isPending ? t("common.loading") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
