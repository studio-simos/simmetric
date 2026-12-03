// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { SkillFormPage } from "@/components/skills/skill-form-page";

export const Route = createFileRoute("/skills_/$skillId/edit")({
  head: () => pageMeta("routeMeta.skillEdit.title", "routeMeta.skillEdit.description"),
  component: SkillEditRoute,
});

function SkillEditRoute() {
  const { skillId } = Route.useParams();
  return <SkillFormPage skillId={skillId} />;
}
