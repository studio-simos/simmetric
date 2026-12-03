// Vendored from shadcn/ui (https://ui.shadcn.com) — MIT License, Copyright (c) 2023 shadcn.
// SPDX-License-Identifier: MIT
// Modified for Simmetric Chat. Full license: THIRD_PARTY_NOTICES.md.

import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
