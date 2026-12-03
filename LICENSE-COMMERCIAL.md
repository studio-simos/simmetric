# Commercial License — @simmetric-chat/shared

Copyright (c) 2026 Simone Foschi (Simmetric Chat). All rights reserved.

SPDX-License-Identifier: LicenseRef-Simmetric-Commercial

The `@simmetric-chat/shared` package is **dual-licensed**:

1. **AGPL-3.0-or-later** for the community build. Every file under
   `packages/shared/src/**` carries the SPDX expression
   `AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial`. When the package
   is used with the community build, the AGPL branch applies and the full
   terms are in the repository `LICENSE`.

2. **Simmetric Commercial License** (`LicenseRef-Simmetric-Commercial`) for
   the proprietary plugins in the separate private repositories
   (`@simmetric-chat/enterprise`, `@simmetric-chat/saas`,
   `@simmetric-chat/web-studio`). The commercial grant is available only to a
   licensee that holds a valid Simmetric Chat license for the relevant
   plugin; it is governed by that plugin's `LICENSE_EE.md`.

## What `LicenseRef-Simmetric-Commercial` means

`LicenseRef-Simmetric-Commercial` is a custom SPDX license reference that
points at the Simmetric Chat proprietary terms. It is not an OSI-approved
open-source license. It grants the rights described in the applicable
`LICENSE_EE.md`, and nothing else.

## Why the expression is on every file

`packages/shared` is the only cross-repository import kernel: the proprietary
plugins import it at runtime (schemas, constants, the `PluginContext`
contract). Marking each file with the dual expression makes the commercial
alternative explicit at the source level instead of leaving it as a claim in
`NOTICE`.

## No effect on AGPL recipients

This file does not restrict, reduce, or revoke any right a recipient already
has under AGPL-3.0-or-later in a version they received. If you received the
community build, the AGPL branch remains available to you.

**Non-retroactivity.** The commercial alternative applies only to versions of
`packages/shared` distributed **with** this dual expression. Versions of the
community repository published before the dual SPDX expression was introduced
(e.g. the public `v0.25.0` snapshot) were offered under
`AGPL-3.0-or-later` alone, and remain so for anyone who received them: the
AGPL-3.0-or-later rights granted with those versions cannot be withdrawn,
and this document does not attempt to modify them.
