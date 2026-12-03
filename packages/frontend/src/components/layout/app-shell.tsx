// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";

import { AppSidebar } from "@/components/chat/app-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";

/** Authenticated chrome: sidebar + content area. */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh w-full">
      <AppSidebar />
      <SidebarInset className="min-w-0">{children}</SidebarInset>
    </div>
  );
}
