// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Loader2 } from "lucide-react";

/** Live status line from the server (`status` SSE events). */
export function ChatStatusBanner({ statusMessage }: { statusMessage: string | null }) {
  if (!statusMessage) return null;
  return (
    <div className="mx-auto w-full max-w-3xl px-4">
      <div className="mb-2 flex items-center gap-2 rounded-xl border bg-surface px-3 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-brand" />
        <span className="truncate">{statusMessage}</span>
      </div>
    </div>
  );
}
