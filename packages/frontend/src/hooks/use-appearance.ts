// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useSyncExternalStore } from "react";

import { resolveTheme, type ResolvedTheme } from "@/lib/appearance";
import { useChatStore } from "@/lib/chat-store";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** The operating system's preference — an external system, read as such. */
function usePrefersDark(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DARK_QUERY).matches,
    () => true,
  );
}

/**
 * The theme the document should actually be: `system` follows the operating
 * system live, and `hacker` is a dark theme with its own palette. Everything
 * that asks "am I dark right now" asks this, never the stored preference.
 */
export function useResolvedTheme(): ResolvedTheme {
  const theme = useChatStore((state) => state.theme);
  const prefersDark = usePrefersDark();
  return resolveTheme(theme, prefersDark);
}
