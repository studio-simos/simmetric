// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { LoginForm } from "@/components/auth/login-form";

export const Route = createFileRoute("/login")({ component: LoginRoute });

function LoginRoute() {
  const navigate = useNavigate();

  return <LoginForm onSuccess={() => void navigate({ to: "/" })} />;
}
