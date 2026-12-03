// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { SwitchRow, TextAreaField } from "@/components/ui/form-field";
import { Textarea } from "@/components/ui/textarea";
import {
  ARCHIVE_AGENT_PERSONAS,
  SCHEMA_PROMPT_MAX,
  type ArchiveAgentPersona,
  type ArchiveConfig,
} from "@/lib/archive-types";
import {
  useArchive,
  useArchiveConfig,
  useSetArchiveAutoIndex,
  useUpdateArchiveConfig,
} from "@/queries/use-archives";

/**
 * Density bounds are edited as text so a partially typed decimal ("0.") is not
 * snapped back to a number mid-keystroke; the save parses and validates them.
 */
interface ConfigDraft {
  agentPersona: ArchiveAgentPersona;
  purpose: string;
  scope: string;
  schemaPrompt: string;
  densityMin: string;
  densityMax: string;
}

function toDraft(config: ArchiveConfig): ConfigDraft {
  return {
    agentPersona: config.agentPersona,
    purpose: config.purpose,
    scope: config.scope,
    schemaPrompt: config.schemaPrompt,
    densityMin: String(config.linkingDensity.min),
    densityMax: String(config.linkingDensity.max),
  };
}

function parseDensity(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The form is mounted only once a readable config is in hand: its initial
 * state comes from the payload, so a late refetch can never wipe what the
 * user is typing, and a save can never start from invented defaults.
 */
export function ArchiveConfigPanel({ archiveId }: { archiveId: string }) {
  const { t } = useTranslation();
  const configQuery = useArchiveConfig(archiveId);
  const config = configQuery.data ?? null;

  if (config !== null) return <ArchiveConfigForm archiveId={archiveId} config={config} />;

  return (
    <section className="space-y-4" aria-label={t("knowledge.wiki.config.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("knowledge.wiki.config.title")}</h2>
        <Button type="button" size="sm" disabled>
          {t("knowledge.wiki.config.save")}
        </Button>
      </div>

      {configQuery.isLoading ? (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="text-sm text-muted-foreground">{t("knowledge.wiki.config.error")}</p>
          <Button type="button" variant="secondary" onClick={() => void configQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      )}
    </section>
  );
}

function ArchiveConfigForm({ archiveId, config }: { archiveId: string; config: ArchiveConfig }) {
  const { t } = useTranslation();
  const archiveQuery = useArchive(archiveId);
  const updateConfig = useUpdateArchiveConfig();
  const setAutoIndex = useSetArchiveAutoIndex();

  const [draft, setDraft] = useState<ConfigDraft>(() => toDraft(config));
  const [autoIndexDraft, setAutoIndexDraft] = useState<boolean | null>(null);

  const autoIndex = autoIndexDraft ?? archiveQuery.data?.autoIndex ?? false;
  const min = parseDensity(draft.densityMin);
  const max = parseDensity(draft.densityMax);
  const densityValid = min !== null && max !== null && min >= 0 && max <= 1 && min <= max;
  const overLimit = draft.schemaPrompt.length > SCHEMA_PROMPT_MAX;
  const canSave = densityValid && !overLimit && !updateConfig.isPending;

  const patch = (values: Partial<ConfigDraft>) => {
    setDraft((current) => ({ ...current, ...values }));
  };

  const save = async () => {
    if (min === null || max === null || !densityValid || overLimit) return;
    try {
      await updateConfig.mutateAsync({
        archiveId,
        config: {
          agentPersona: draft.agentPersona,
          purpose: draft.purpose,
          scope: draft.scope,
          schemaPrompt: draft.schemaPrompt,
          linkingDensity: { min, max },
        },
      });
      toast.success(t("knowledge.wiki.config.saved"));
    } catch {
      // The mutation hook already toasted the server's failure.
    }
  };

  const toggleAutoIndex = async (checked: boolean) => {
    const previous = autoIndex;
    setAutoIndexDraft(checked);
    try {
      await setAutoIndex.mutateAsync({ archiveId, autoIndex: checked });
    } catch {
      // Roll the switch back: the hook toasted why the PUT failed.
      setAutoIndexDraft(previous);
    }
  };

  return (
    <section className="space-y-4" aria-label={t("knowledge.wiki.config.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("knowledge.wiki.config.title")}</h2>
        <Button type="button" size="sm" onClick={() => void save()} disabled={!canSave}>
          {t("knowledge.wiki.config.save")}
        </Button>
      </div>

      <div className="space-y-4">
        {archiveQuery.data ? (
          <SwitchRow
            id="archive-config-auto-index"
            label={t("knowledge.wiki.config.autoIndex")}
            checked={autoIndex}
            disabled={setAutoIndex.isPending}
            onCheckedChange={(checked) => void toggleAutoIndex(checked)}
          />
        ) : null}

        <div className="space-y-1">
          <Label htmlFor="archive-config-persona">{t("knowledge.wiki.config.persona")}</Label>
          <NativeSelect
            id="archive-config-persona"
            value={draft.agentPersona}
            onChange={(event) => {
              const value = event.target.value;
              if ((ARCHIVE_AGENT_PERSONAS as readonly string[]).includes(value)) {
                patch({ agentPersona: value as ArchiveAgentPersona });
              }
            }}
            className="h-9 w-full"
          >
            {ARCHIVE_AGENT_PERSONAS.map((persona) => (
              <option key={persona} value={persona}>
                {persona}
              </option>
            ))}
          </NativeSelect>
        </div>

        <TextAreaField
          id="archive-config-purpose"
          label={t("knowledge.wiki.config.purpose")}
          value={draft.purpose}
          onChange={(value) => patch({ purpose: value })}
          rows={2}
        />

        <TextAreaField
          id="archive-config-scope"
          label={t("knowledge.wiki.config.scope")}
          value={draft.scope}
          onChange={(value) => patch({ scope: value })}
          rows={2}
        />

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("knowledge.wiki.config.density")}</legend>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="archive-config-density-min">
                {t("knowledge.wiki.config.densityMin")}
              </Label>
              <Input
                id="archive-config-density-min"
                type="number"
                step="0.001"
                min="0"
                max="1"
                value={draft.densityMin}
                onChange={(event) => patch({ densityMin: event.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="archive-config-density-max">
                {t("knowledge.wiki.config.densityMax")}
              </Label>
              <Input
                id="archive-config-density-max"
                type="number"
                step="0.001"
                min="0"
                max="1"
                value={draft.densityMax}
                onChange={(event) => patch({ densityMax: event.target.value })}
              />
            </div>
          </div>
          {!densityValid ? (
            <p className="text-xs text-destructive">{t("knowledge.wiki.config.densityInvalid")}</p>
          ) : null}
        </fieldset>

        <div className="space-y-1">
          <Label htmlFor="archive-config-schema-prompt">
            {t("knowledge.wiki.config.schemaPrompt")}
          </Label>
          <Textarea
            id="archive-config-schema-prompt"
            rows={6}
            value={draft.schemaPrompt}
            onChange={(event) => patch({ schemaPrompt: event.target.value })}
          />
          <p className={overLimit ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            {t("knowledge.wiki.config.limit", {
              count: draft.schemaPrompt.length,
              max: SCHEMA_PROMPT_MAX,
            })}
          </p>
        </div>
      </div>
    </section>
  );
}
