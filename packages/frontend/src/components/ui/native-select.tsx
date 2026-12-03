// Vendored from shadcn/ui (https://ui.shadcn.com) — MIT License, Copyright (c) 2023 shadcn.
// SPDX-License-Identifier: MIT
// Modified for Simmetric Chat. Full license: THIRD_PARTY_NOTICES.md.

import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * A native `<select>`, dressed like `Input`. Used where the platform's own
 * picker beats a popover: long lists, keyboard-heavy forms, mobile.
 *
 * It paints its own background on purpose. A native control draws its popup
 * from the element's computed background, so a `bg-transparent` select resolves
 * to white in Chromium while the text keeps `color` — which in dark mode is
 * near-white: the open list was white on white. `color-scheme` on the document
 * (see styles.css) paints the popup chrome; this keeps the closed control and
 * the options reading the same theme.
 */
const NativeSelect = React.forwardRef<HTMLSelectElement, React.ComponentProps<"select">>(
  ({ className, children, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        "rounded-md border border-input bg-background px-2 text-sm text-foreground shadow-xs transition-colors",
        "outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        "[&>option]:bg-popover [&>option]:text-popover-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  ),
);
NativeSelect.displayName = "NativeSelect";

export { NativeSelect };
