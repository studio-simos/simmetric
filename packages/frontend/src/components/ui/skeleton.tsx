// Vendored from shadcn/ui (https://ui.shadcn.com) — MIT License, Copyright (c) 2023 shadcn.
// SPDX-License-Identifier: MIT
// Modified for Simmetric Chat. Full license: THIRD_PARTY_NOTICES.md.

import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("animate-pulse rounded-md bg-primary/10", className)} {...props} />;
}

export { Skeleton };
