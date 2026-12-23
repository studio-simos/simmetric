// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import {
  DOCUMENT_ACL_ROLES,
  type DocumentAclMode,
  type DocumentAclRole,
} from "@/lib/document-types";
import { useDocumentAcl, useUpdateDocumentAcl } from "@/queries/use-documents";

function sameRoles(a: readonly DocumentAclRole[], b: readonly DocumentAclRole[]): boolean {
  return a.length === b.length && a.every((role, index) => role === b[index]);
}

function canonicalRoles(roles: readonly DocumentAclRole[]): DocumentAclRole[] {
  const present = new Set(roles);
  return DOCUMENT_ACL_ROLES.filter((role) => present.has(role));
}

/**
 * Phase 278 (D-12/D-13): per-document ACL administration. Mounted only while
 * open. The status mapping lives here and never interpolates server payloads.
 */
export function DocumentAclDialog({
  documentId,
  documentName,
  onClose,
}: {
  documentId: string;
  documentName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const aclQuery = useDocumentAcl(documentId);
  const update = useUpdateDocumentAcl();
  const [draftMode, setDraftMode] = useState<DocumentAclMode | null>(null);
  const [draftRoles, setDraftRoles] = useState<DocumentAclRole[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const baseline = aclQuery.data;
  const baselineRoles = baseline && baseline.mode === "roles" ? baseline.roles : [];
  const currentMode: DocumentAclMode = draftMode ?? baseline?.mode ?? "workspace";
  const currentRoles = draftRoles ?? baselineRoles;
  const dirty =
    baseline !== undefined &&
    (currentMode !== baseline.mode ||
      (currentMode === "roles" && !sameRoles(currentRoles, baselineRoles)));

  const loadMessage = (() => {
    if (!aclQuery.isError) return "";
    const error = aclQuery.error;
    if (error instanceof ApiError) {
      if (error.status === 401 || error.status === 403) {
        return t("knowledge.document.acl.forbidden");
      }
      if (error.status === 402) return t("knowledge.document.licenseRequired");
      if (error.status === 404) return t("knowledge.document.notFound");
    }
    return t("knowledge.document.acl.loadError");
  })();

  const saveErrorMessage = (error: unknown): string => {
    if (error instanceof ApiError) {
      if (error.status === 400) return t("knowledge.document.acl.invalid");
      if (error.status === 401 || error.status === 403) {
        return t("knowledge.document.acl.forbidden");
      }
      if (error.status === 402) return t("knowledge.document.licenseRequired");
      if (error.status === 404) return t("knowledge.document.notFound");
    }
    return t("knowledge.document.acl.saveError");
  };

  const changeMode = (value: string) => {
    setDraftMode(value as DocumentAclMode);
    setProblem(null);
  };

  const toggleRole = (role: DocumentAclRole, checked: boolean) => {
    setDraftRoles((previous) => {
      const next = new Set(previous ?? baselineRoles);
      if (checked) next.add(role);
      else next.delete(role);
      return canonicalRoles([...next]);
    });
    setProblem(null);
  };

  const save = async () => {
    if (!dirty) return;
    setProblem(null);
    try {
      await update.mutateAsync({
        documentId,
        mode: currentMode,
        roles: currentMode === "roles" ? currentRoles : [],
      });
      setProblem(null);
      toast.success(t("knowledge.document.acl.saved"));
      onClose();
    } catch (error: unknown) {
      setProblem(saveErrorMessage(error));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !update.isPending && onClose()}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto"
        onEscapeKeyDown={(event) => {
          if (update.isPending) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (update.isPending) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("knowledge.document.acl.title")}</DialogTitle>
          <DialogDescription className="break-words">
            {t("knowledge.document.acl.description", { name: documentName })}
          </DialogDescription>
        </DialogHeader>

        {aclQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")}>
            <Skeleton className="h-24 w-full" />
          </div>
        ) : aclQuery.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{loadMessage}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={aclQuery.isFetching}
              onClick={() => void aclQuery.refetch()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : baseline ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <p id="document-acl-modes-label" className="text-sm font-semibold">
                {t("knowledge.document.acl.modesLabel")}
              </p>
              <RadioGroup
                value={currentMode}
                onValueChange={changeMode}
                aria-labelledby="document-acl-modes-label"
              >
                {(["workspace", "roles"] as const).map((mode) => (
                  <div key={mode} className="flex items-start gap-3 py-2">
                    <RadioGroupItem
                      value={mode}
                      id={`document-acl-mode-${mode}`}
                      aria-describedby={`document-acl-mode-${mode}-description`}
                    />
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Label htmlFor={`document-acl-mode-${mode}`} className="cursor-pointer">
                          {t(`knowledge.document.acl.mode.${mode}.label`)}
                        </Label>
                        {mode === "workspace" ? (
                          <Badge variant="outline" className="text-xs">
                            {t("knowledge.document.acl.defaultBadge")}
                          </Badge>
                        ) : null}
                      </div>
                      <p
                        id={`document-acl-mode-${mode}-description`}
                        className="text-xs break-words text-muted-foreground"
                      >
                        {t(`knowledge.document.acl.mode.${mode}.description`)}
                      </p>
                    </div>
                  </div>
                ))}
              </RadioGroup>
            </div>

            {currentMode === "roles" ? (
              <div role="group" aria-labelledby="document-acl-roles-label" className="space-y-2">
                <p id="document-acl-roles-label" className="text-sm font-semibold">
                  {t("knowledge.document.acl.rolesLabel")}
                </p>
                {DOCUMENT_ACL_ROLES.map((role) => {
                  const checked = currentRoles.includes(role);
                  return (
                    <div key={role} className="flex items-start gap-3 py-2">
                      <Checkbox
                        id={`document-acl-role-${role}`}
                        className="mt-0.5"
                        checked={checked}
                        onCheckedChange={(next) => toggleRole(role, next === true)}
                        aria-describedby={`document-acl-role-${role}-description`}
                      />
                      <div className="space-y-1">
                        <Label htmlFor={`document-acl-role-${role}`} className="cursor-pointer">
                          {t(`knowledge.document.acl.role.${role}`)}
                        </Label>
                        <p
                          id={`document-acl-role-${role}-description`}
                          className="text-xs break-words text-muted-foreground"
                        >
                          {t(`knowledge.document.acl.role.${role}Description`)}
                        </p>
                      </div>
                    </div>
                  );
                })}
                {currentRoles.length === 0 ? (
                  <p
                    role="status"
                    className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
                  >
                    {t("knowledge.document.acl.emptyRolesNotice")}
                  </p>
                ) : null}
              </div>
            ) : null}

            {problem ? (
              <p role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="gap-2 sm:space-x-0">
          <Button type="button" variant="ghost" onClick={onClose} disabled={update.isPending}>
            {t("common.cancel")}
          </Button>
          {aclQuery.isSuccess ? (
            <Button type="button" onClick={() => void save()} disabled={!dirty || update.isPending}>
              {update.isPending
                ? t("knowledge.document.acl.saving")
                : t("knowledge.document.acl.save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
