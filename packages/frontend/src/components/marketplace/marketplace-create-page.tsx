// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormPage } from "@/components/layout/form-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { breadcrumbLink, breadcrumbTargets, useBreadcrumbReachability } from "@/lib/breadcrumbs";
import { MARKETPLACE_TRANSPORTS, VERIFICATION_TIERS } from "@/lib/marketplace-types";
import type {
  CreateMarketplaceEntryInput,
  MarketplaceTransport,
  VerificationTier,
} from "@/lib/marketplace-types";
import { useMe } from "@/queries/use-auth";
import { useCreateMarketplaceEntry } from "@/queries/use-marketplace";

const EMPTY: CreateMarketplaceEntryInput = {
  name: "",
  url: "",
  transportType: "sse",
  description: "",
  category: "",
  version: "",
  author: "",
  verificationTier: "unverified",
};

/**
 * Admin-only catalog entry creation. There is no edit — the server exposes a
 * create and a delete, so an entry is replaced rather than silently mutated.
 * The form used to be a dialog; it is a page so the entry has its own URL.
 */
export function MarketplaceCreatePage() {
  const { t } = useTranslation();
  const reach = useBreadcrumbReachability();
  const navigate = useNavigate();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const create = useCreateMarketplaceEntry();
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);

  const update = (patch: Partial<typeof EMPTY>) => setForm((current) => ({ ...current, ...patch }));
  const canSubmit = form.name.trim().length > 0 && form.url.trim().length > 0 && !create.isPending;

  const items = [
    breadcrumbLink(breadcrumbTargets.marketplace, t, reach),
    { label: t("marketplace.create.title") },
  ];

  const cancel = (
    <Button
      type="button"
      variant="outline"
      onClick={() => void navigate({ to: "/mcp-marketplace" })}
    >
      {t("common.cancel")}
    </Button>
  );

  const submit = async () => {
    setError(null);
    try {
      await create.mutateAsync(form);
      toast.success(t("marketplace.create.created", { name: form.name.trim() }));
      await navigate({ to: "/mcp-marketplace" });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 400) {
        setError(t("marketplace.create.rejected"));
      } else if (failure instanceof ApiError && failure.status === 403) {
        setError(t("marketplace.create.forbidden"));
      } else {
        setError(t("marketplace.create.failed"));
      }
    }
  };

  if (!me.isLoading && !isAdmin) {
    return (
      <FormPage items={items} title={t("marketplace.create.title")} footer={cancel}>
        <p className="text-sm text-muted-foreground">{t("common.forbidden")}</p>
      </FormPage>
    );
  }

  return (
    <FormPage
      items={items}
      title={t("marketplace.create.title")}
      description={t("marketplace.create.description")}
      footer={
        <>
          {cancel}
          <Button type="button" disabled={!canSubmit} onClick={() => void submit()}>
            {create.isPending ? t("common.loading") : t("marketplace.create.submit")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="catalog-name">{t("marketplace.create.name")}</Label>
          <Input
            id="catalog-name"
            value={form.name}
            onChange={(event) => update({ name: event.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="catalog-url">{t("marketplace.create.url")}</Label>
          <Input
            id="catalog-url"
            value={form.url}
            placeholder="https://server.example.com/sse"
            onChange={(event) => update({ url: event.target.value })}
            className="font-mono text-xs"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="catalog-transport">{t("marketplace.create.transport")}</Label>
          <Select
            value={form.transportType}
            onValueChange={(value) => update({ transportType: value as MarketplaceTransport })}
          >
            <SelectTrigger id="catalog-transport" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MARKETPLACE_TRANSPORTS.map((transport) => (
                <SelectItem key={transport} value={transport}>
                  {transport}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="catalog-description">{t("marketplace.create.descriptionField")}</Label>
          <Textarea
            id="catalog-description"
            rows={3}
            value={form.description}
            onChange={(event) => update({ description: event.target.value })}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="catalog-category">{t("marketplace.create.category")}</Label>
            <Input
              id="catalog-category"
              value={form.category}
              onChange={(event) => update({ category: event.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="catalog-version">{t("marketplace.create.version")}</Label>
            <Input
              id="catalog-version"
              value={form.version}
              onChange={(event) => update({ version: event.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="catalog-author">{t("marketplace.create.author")}</Label>
            <Input
              id="catalog-author"
              value={form.author}
              onChange={(event) => update({ author: event.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="catalog-tier">{t("marketplace.create.tier")}</Label>
            <Select
              value={form.verificationTier}
              onValueChange={(value) => update({ verificationTier: value as VerificationTier })}
            >
              <SelectTrigger id="catalog-tier" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {VERIFICATION_TIERS.map((tier) => (
                  <SelectItem key={tier} value={tier}>
                    {t(`marketplace.tier.${tier}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </FormPage>
  );
}
