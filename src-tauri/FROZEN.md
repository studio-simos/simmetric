# Tauri desktop build — FROZEN in v0.32

## Status

Frozen. `src-tauri/FROZEN.md` is the record; `scripts/tauri-frozen.cjs` is the
enforcement. Both Tauri hooks (`build.beforeBuildCommand` and
`build.beforeDevCommand` in `src-tauri/tauri.conf.json`) run the guard as their
first command, so `pnpm tauri`, `pnpm tauri:dev` and `pnpm tauri:build` fail
loudly and immediately, before any compile.

## Reason

`build.frontendDist` points at `../packages/frontend/dist`. After the Nitro
migration the frontend build writes to `packages/frontend/.output/` and no
longer produces `packages/frontend/dist`, so the desktop bundle would fail late
and confusingly against a path that cannot exist. Porting the desktop shell to
a Nitro build is outside the v0.32 perimeter; this freeze makes that decision
executable instead of leaving a target that silently points at nothing.

The guard is fail-closed: it reads no environment variable and has no bypass
flag. Restoring the desktop build means editing this file and the hooks, which
is a deliberate, reviewable change — not an unset shell variable.

## Reactivation conditions

1. A static (or sidecar-compatible) frontend distribution exists again, with a
   path that Tauri can copy into the bundle — for example re-pointing
   `frontendDist` at a produced directory and proving the bundle builds.
2. A dedicated desktop phase owns that work: re-validate the sidecar
   resources (`packages/server`, `packages/collector`, `packages/shared`), the
   shell plugin allowlist, and the CSP in `src-tauri/tauri.conf.json`.

Until both hold, the guard stays and the desktop scripts keep failing.

## Invocation

Run every Tauri command from the repository root:

```sh
pnpm tauri       # desktop dev shell
pnpm tauri:dev   # same, explicit
pnpm tauri:build # desktop bundle
```

Tauri resolves the frontend directory to the nearest ancestor containing
`package.json`. For the documented invocations that is the repository root, so
both hooks call `node scripts/tauri-frozen.cjs` (never `../scripts/…`). Running
`pnpm tauri` from `packages/frontend` would move the hook working directory and
miss the guard; `scripts/tauri-frozen.test.cjs` pins the repo-root-relative
form.
