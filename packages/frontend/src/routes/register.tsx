// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";

import { RegisterForm } from "@/components/auth/register-form";

export const Route = createFileRoute("/register")({ component: RegisterRoute });

function RegisterRoute() {
  return <RegisterForm />;
}
