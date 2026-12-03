// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkspaces } from "@/queries/use-workspaces";

export function WorkspaceSwitcher({
  workspaceId,
  onChange,
}: {
  workspaceId: string | null;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { data: workspaces = [] } = useWorkspaces();

  if (workspaces.length === 0) return null;

  return (
    <Select value={workspaceId ?? ""} onValueChange={onChange}>
      <SelectTrigger
        aria-label={t("workspace.label")}
        className="h-9 rounded-xl bg-sidebar-accent/60"
      >
        <SelectValue placeholder={t("workspace.label")} />
      </SelectTrigger>
      <SelectContent>
        {workspaces.map((workspace) => (
          <SelectItem key={workspace.id} value={workspace.id}>
            {workspace.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
