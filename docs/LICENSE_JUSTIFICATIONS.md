# License Justifications

This document explains every dependency-license string in the
`license-policy-check` allowlist that is not one of the eight core permissive
licenses (MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, CC0-1.0,
Unlicense). `license-checker-rseidelsohn --onlyAllow` matches license strings
exactly, so each non-standard string must be listed and justified here — no
silent passes.

It complements [`docs/LICENSE_AUDIT.md`](LICENSE_AUDIT.md), which enumerates
every production dependency grouped by license ID. The project's own license
is AGPL-3.0-or-later for the community build; the justifications below concern
third-party dependencies only.

## Compatibility with AGPL-3.0

- Permissive licenses (MIT, Apache-2.0, BSD, ISC, 0BSD, CC0, Unlicense,
  BlueOak, Python/PSF, OFL-1.1, CC-BY-4.0) impose no copyleft obligation on
  the combined work.
- Weak-copyleft licenses (EPL-2.0, MPL-2.0, LGPL-3.0-or-later) are used
  unmodified as separate dependencies. Their file-level / library-level
  obligations are satisfied by preserving the upstream license files in
  `node_modules`; no upstream file is modified.
- Dual-licensed dependencies are used under their permissive branch.

## Justifications

| License | Packages | Justification |
|---------|----------|---------------|
| `BlueOak-1.0.0` | `@isaacs/nonrecursive-glob-match`, `glob`, `lru-cache`, `minimatch`, `minipass`, `path-scurry`, `tar` | Permissive, OSI-approved license with the same grant scope as MIT/Apache. Used by isaacs npm packages (`glob` v11+, `lru-cache` v11+). |
| `OFL-1.1` | `@fontsource-variable/geist`, `@fontsource-variable/geist-mono`, `@fontsource-variable/inter` | SIL Open Font License 1.1 — permissive for font usage and redistribution with attribution. No copyleft contamination on the application. |
| `CC-BY-4.0` | `caniuse-lite` | Creative Commons Attribution 4.0 — data license, attribution required. Build-time data dependency (`browserslist`), not distributed in the application binary. |
| `EPL-2.0` | `elkjs` | Eclipse Public License 2.0 — weak copyleft (file-level). Used unmodified as a transitive dependency (layout engine). |
| `MPL-2.0` | `web-push`, `lightningcss`, `lightningcss-linux-x64-gnu` | Mozilla Public License 2.0 — weak copyleft (file-level). Used unmodified as npm dependencies. |
| `LGPL-3.0-or-later` | `@img/sharp-libvips-*`, `@zenfs/core`, `@zenfs/streams`, `memium`, `utilium` | LGPL — separate-library usage. For `sharp`, the pre-built `libvips` native binary is a system library and the `sharp` wrapper is Apache-2.0; for the ZenFS family the packages are used unmodified as dependencies. |
| `Python-2.0` | `argparse` 2.x | PSF License — permissive, historically OSI-approved. Transitive dependency. (`argparse` 1.x is MIT, not Python-2.0.) |
| `PSF-2.0` | `argparse` 3.x (via `markdown-it@15`) | PSF License 2.0 — the same PSF grant re-declared under the current SPDX identifier. Permissive; no copyleft obligation. |
| `(MIT OR GPL-3.0-or-later)` | `jszip` | Dual-licensed. Used under the MIT branch. |
| `(MPL-2.0 OR Apache-2.0)` | `dompurify` | Dual-licensed. Used under the Apache-2.0 branch. |
| `Custom: LICENSE.txt` | (none currently installed) | Retained in the allowlist as a defensive entry. No package in the current dependency tree reports this string: `flatbuffers` 25.9.23 declares the standard SPDX license `Apache-2.0` in `package.json` and ships `LICENSE` (not `LICENSE.txt`), so `license-checker-rseidelsohn` reports it as `Apache-2.0`. |
| `MIT*` | (none currently installed) | Retained in the allowlist as a defensive entry: `license-checker-rseidelsohn` appends `*` when it guesses MIT from a LICENSE file because the `package.json` license field is missing. No package in the current dependency tree reports this string — the former users (`combine-errors`, `pause`, `seq-queue`) have all been removed. The entry is kept so a future transitive dependency with a guessed MIT license does not fail the gate. |
| `MIT-0` | `@csstools/color-helpers`, `@csstools/css-syntax-patches-for-csstree`, `nodemailer` | MIT zero-clause variant — public-domain-equivalent dedication. Permissive. |
| `BSD` / `BSD*` | `duck` (via `lop`), `duck@0.1.12` | The `package.json` field is the invalid SPDX string `"BSD"`; the LICENSE file is a standard 2-clause BSD (verified in the installed package). Permissive. |
| `MIT AND ISC` (`victory-vendor`) / `MIT and ISC` (`@visx/vendor`) | `victory-vendor`, `@visx/vendor` | Conjunction of permissive licenses; both grants are honored. The installed `victory-vendor` package declares the three-clause conjunction `MIT AND ISC AND BSD-3-Clause` (also in [LICENSE_AUDIT.md](LICENSE_AUDIT.md)); the allowlist entry is `MIT AND ISC`, and `@visx/vendor` reports the lowercase `and` variant because `--onlyAllow` is case-sensitive. |
| `(MIT OR CC0-1.0)` | `type-fest` | Disjunction of two permissive licenses. Used under MIT. |
| `(MIT AND Zlib)` | `pako` | Conjunction of two permissive licenses. |

## `Unknown` packages

`pnpm licenses list` reports `Unknown` for packages whose license is detected
from a LICENSE file rather than the `package.json` field. The actual licenses
(detected by `license-checker-rseidelsohn`) are listed in the footnote of
[`docs/LICENSE_AUDIT.md`](LICENSE_AUDIT.md).
