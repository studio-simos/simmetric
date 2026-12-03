// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";

import { isCompareShortcut } from "@/lib/model-compare";

/**
 * Ctrl/Cmd+Shift+M from the chat opens the comparison — the shortcut the
 * current frontend advertises. It is bound while the chat is mounted, not for
 * the whole app: on the comparison itself the same chord would mean "go back",
 * and a key that does two things depending on a page the reader may not be
 * looking at is worse than no key at all.
 */
export function useModelCompareShortcut(): void {
  const navigate = useNavigate();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isCompareShortcut(event)) return;
      event.preventDefault();
      void navigate({ to: "/model-compare" });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);
}
