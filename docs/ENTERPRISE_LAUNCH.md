<!-- generated-by: gsd-doc-writer -->
# Launching Simmetric Chat with the Enterprise Plugin

Two ways to run with Enterprise enabled: **pnpm (local/dev)** and **Docker (compose)**.
Both need (1) the enterprise package built and reachable, and (2) a valid RS256 `LICENSE_KEY`.

## Prerequisites

| Item | Where | Notes |
|------|-------|-------|
| Enterprise repo | `../simmetric-enterprise/` (sibling of this repo) | Private repo, IP-isolated |
| License tool | `../simmetric-license-tool/` | Mints RS256 JWTs with the private key |
| Private key | `../simmetric-license-tool/keys/license-private.pem` | One of the keys that verifies: `LICENSE_PUBLIC_KEY_RING` embeds two keys (`2a3e8ed3` = this PEM; `a29e2c4d` = the registry's active key) and `verifyLicenseKey` selects the public key by JWT `kid` (`packages/server/src/services/license-public-key.ts`) |
| Workspace link | `pnpm-workspace.yaml` → `'@simmetric-chat/enterprise': link:../simmetric-enterprise` | Already in place |

> **License gotcha:** the server verifies with `algorithms: ["RS256"]` against the embedded key ring.
> A JWT signed with a key outside `LICENSE_PUBLIC_KEY_RING` (or the old HS256 scheme) fails with `bad-signature`
> and the server silently falls back to Community. Mint with `keys/license-private.pem` or the registry's
> active key (`keys/registry.json`, `active: true`).

## 1. Build the enterprise package (both paths)

```bash
cd ../simmetric-enterprise
pnpm build          # produces dist/ (index.js + routes/services/middleware)
cd ../simmetric-chat
```

## 2. Mint a license (both paths)

```bash
cd ../simmetric-license-tool
npx tsx src/generate-license.ts \
  --org "Your Org" \
  --duration 365 \
  --private-key ./keys/license-private.pem \
  --output env-file        # writes .env.license with LICENSE_KEY=<JWT>
cd ../simmetric-chat
```

Verify it locally before launching:

```bash
cd ../simmetric-license-tool
npx tsx src/verify-license.ts --token "$(grep -o 'LICENSE_KEY=.*' .env.license | cut -d= -f2)" \
  --public-key ./keys/license-public.pem
# → VALID
```

---

## Option A — pnpm (local dev)

### 3A. Set the license

Append the minted key to the **repository-root** `.env` (gitignored) — the only runtime config the server reads (`ENV_PATH = resolveRootEnvPath(__dirname)`); `packages/server/scripts/check-license.ts` loads that same root file, so writing a per-package `.env` would leave `pnpm license:check` reporting Community:

```bash
grep '^LICENSE_KEY=' ../simmetric-license-tool/.env.license >> .env
```

### 4A. Install and launch

```bash
pnpm install                 # refreshes the enterprise workspace link
pnpm dev                     # server :3000 · frontend :5173 · collector :3210 · widget :3211
```

### 5A. Verify

```bash
pnpm license:check
# [license:check] OK: enterprise license (Your Org) — expires ...

curl -H "Authorization: Bearer <admin-jwt>" http://localhost:3000/api/license/info
# → { "tier": "enterprise", ... }

curl -H "Authorization: Bearer <admin-jwt>" http://localhost:3000/api/enterprise/modules
# → 200 with the module manifest ({ "modules": ["sso", "audit", "backup", "white-label", "dlp"], "auditWriterActive": ... })
```

---

## Option B — Docker (compose)

### 3B. Create the repo-root `.env`

`docker/docker-compose.yml` reads `../.env` (repo root) via `env_file`. It deliberately
does NOT redeclare `LICENSE_KEY` in the server's `environment:` block: a shell-interpolated
`- LICENSE_KEY=${LICENSE_KEY:-}` passthrough would resolve to `""` and override `env_file`,
silently downgrading the server to Community.

```bash
grep '^LICENSE_KEY=' ../simmetric-license-tool/.env.license > .env
```

### 4B. Confirm the enterprise mount (already active)

`docker/docker-compose.yml` already mounts the WHOLE sibling repo on the `server` service
(compose paths are relative to the file's directory, `docker/`):

```yaml
    volumes:
      # ─── Enterprise plugin (optional — air-gap tarball delivery) ───
      - ../../simmetric-enterprise:/simmetric-enterprise:ro
```

The mount target is `/simmetric-enterprise` — the image's
`node_modules/@simmetric-chat/enterprise` symlink (`-> ../../../simmetric-enterprise`) resolves there. Mount the
whole repo, not `dist/`: the plugin's own dependencies (`passport`, `openid-client`,
`node-saml`, `bree`, `yauzl`, …) are NOT installed in the server image and must resolve from
the same tree (`NODE_PATH` also includes `/simmetric-enterprise/node_modules`). A dist-only
mount breaks dependency resolution, and any nested mount under `/simmetric-enterprise` would
be shadowed by the parent mount.

### 5B. Build and start

```bash
docker compose -f docker/docker-compose.yml up -d --build
```

### 6B. Verify

```bash
docker compose -f docker/docker-compose.yml logs server | grep -i license
# [license] loaded { tier: 'enterprise', licensee: 'Your Org', ... }

curl -H "Authorization: Bearer <admin-jwt>" http://localhost:3000/api/enterprise/modules
# → 200 with the module manifest
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `[license:check] FAILED: license key does not entitle (bad-signature)` | JWT signed with wrong key (or old HS256 token) | Re-mint with `keys/license-private.pem` (Step 2) |
| `[license] fallback to Community` in logs | `LICENSE_KEY` missing/invalid/expired | Check `.env` / root `.env`; restart server (license is read once at boot) |
| `/api/enterprise/modules` → 404 | Plugin not loaded | Docker: volume mount missing or wrong path (Step 4B); pnpm: run `pnpm install` to refresh the link |
| `/api/enterprise/modules` → 404 | Plugin not mounted (no enterprise package linked) — the route is mounted with auth + tenant context only, so it can never answer 402 | Check `pnpm list @simmetric-chat/enterprise` and the compose bind mount |
| Any enterprise route → 402 | License missing, expired, or tier-gated | Check `tier` in `/api/license/info` |
| `ERR_PNPM_IGNORED_BUILDS` on `pnpm build` | A native dependency's build script is not listed in `allowBuilds` (the shipped `../simmetric-enterprise/pnpm-workspace.yaml` already lists `cpu-features: true` and `ssh2: true`) | Add the package named in the error to `allowBuilds` as `<name>: true` |

## Reference

- `docs/ENTERPRISE_PLUGIN.md` — plugin architecture, PluginContext contract, air-gap runbook, license JWT shape
- `docs/DEPLOYMENT.md` — full deployment reference
- `../simmetric-license-tool/README.md` — keypair generation, license minting, rotation
