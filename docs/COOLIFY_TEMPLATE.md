# Simmetric Chat — Coolify Service template (Community)

This runbook covers the Community Coolify Service template at
[`templates/compose/simmetric-chat.yaml`](../templates/compose/simmetric-chat.yaml)
and its invariant gate at
[`scripts/coolify-template-check.cjs`](../scripts/coolify-template-check.cjs).
It takes an operator from "Docker Compose Empty" to a working chat with one
external step: connecting an LLM provider.

The manual path in [`COOLIFY.md`](COOLIFY.md) remains the reference for installs
that mount external plugins into the compose file. This document describes only
the Community template shipped in the repository.

The rules for entering the Coolify catalog — the dated official requirements,
the metadata checklist, the observed drift and the external blockers — are
recorded separately in [COOLIFY_SUBMISSION.md](COOLIFY_SUBMISSION.md).

> Last verified: 2026-12-10 — release `0.39.0` (AC-6 run 1 on `0.38.0` and run 2
> on `0.39.0`, on a clean Coolify 4.7.10 instance at
> `https://simmetric.bunkerchat.com`).
>
> The template and pin gates (`scripts/coolify-template-check.cjs`,
> `scripts/postgres-image-pin-check.cjs`) are green on that release. The
> machine checks in the AC-6 checklist below run through
> `scripts/coolify-ac6-check.cjs`; the interactive checks (wizard, provider,
> chat, provider banner) are performed by the operator.
>
> The owner's two dated AC-6 runs are recorded in `266-UAT.md` at verify-work:
> run 1 on `0.38.0` now, and the version-sensitive run 2 on `0.39.0` after the
> release tag. Each run records its image tags and digests there. Neither run is
> claimed as passed at plan time.
>
> **Scratch domain:** `https://simmetric.bunkerchat.com` (AC-6 run 1 on `0.38.0`
> and run 2 on `0.39.0`, both 2026-12-10; evidence in `266-UAT.md`).

## Scope

- Community build. The template is licensed under
  [AGPL-3.0-or-later](../LICENSE) and contains no plugin mounts.
- Exactly six services: `frontend`, `server`, `collector`, `widget`, `postgres`,
  `redis`.
- Prebuilt images from GHCR with pinned version tags. No `build:` context, no
  `:latest`, no `docker.sock`.
- No bundled LLM runtime and no Ollama or vector-database service. The provider
  is configured from the UI after the first boot.
- Postgres (pgvector) and Redis are part of the stack. The widget is served
  same-origin behind the frontend proxy, so it needs no separate domain.

## What Coolify owns

Coolify generates the values, persists them across redeploys, and wires the
services together. The operator does not type any of these.

| Owned by Coolify | What it provides |
|---|---|
| `SERVICE_FQDN_FRONTEND_8080` | Declares that the public domain routes to the `frontend` container on port 8080. |
| `SERVICE_URL_FRONTEND` | The public origin, schema included, **without** a port. `SERVER_URL` and `ALLOWED_ORIGINS` consume this base form; the base is what matches the public HTTPS endpoint. Assign the **apex** domain in Coolify — never a `www.` host: production boot rejects a `www.` `SERVER_URL`, and `www.simmetric.chat` is only the Resend email link-tracking host, not the app origin. The `collector` and `widget` services keep the internal `http://server:3000` (server-to-server). |
| `SERVICE_PASSWORD_POSTGRES` | Alphanumeric, URL-safe database password, interpolated into `DATABASE_URL`. |
| `SERVICE_PASSWORD_REDIS` | Redis password. Redis is password-protected: both `REDIS_URL` consumers use `redis://:${SERVICE_PASSWORD_REDIS}@redis:6379`, and Redis starts with `--requirepass`. |
| `SERVICE_BASE64_64_JWTSECRET`, `_COLLECTORSECRET`, `_WIDGETAPIKEY` | Shared service secrets. The server and the widget read the same widget key; the server and the collector read the same collector secret. |
| Domain and TLS | Traefik terminates TLS and forwards HTTP to the container; the Coolify frontend image trusts the edge-declared protocol. |
| Named volumes | `server-storage`, `collector-storage`, `xenova-cache`, `widget-storage`, `pgdata`, `redis-data`. |
| Healthchecks and start order | Compose healthchecks gate `server` on Postgres and Redis, and `frontend`/`widget` on the server. |
| Image pull | The six pinned images are pulled on deploy; the Service has no build step. |

The template does **not** interpolate encryption material. `ENCRYPTION_KEY` and
`API_KEY_HMAC_SECRET` are provisioned by the server entrypoint into the
`server-storage` volume. Do not add them to the compose file with a value: an
operator-supplied value always wins over the provisioned one, and a mismatched
value would invalidate the persisted key material. An empty value is safe — the
entrypoint treats it as unset and restores the persisted key or generates one.

## What the operator does

### A. Create the resource

In Coolify, open the target project and choose **+ New Resource → Docker Compose
Empty**. Paste the contents of
[`templates/compose/simmetric-chat.yaml`](../templates/compose/simmetric-chat.yaml)
into the compose editor and save. A catalog entry in the Coolify Service
marketplace is deferred (see **Deferred**); until it lands, pasting the file is
the one-click path.

### B. Assign the public domain

Open the `frontend` service → **Domains**, add the domain (for example
`chat.example.com`), and map it to **port 8080**. Coolify creates the Traefik
route and the TLS certificate. Do not assign a domain to any other service:
`server`, `collector`, `widget`, `postgres` and `redis` stay on the internal
network and expose no host port.

### C. Deploy and wait for the server

Start the deployment. The server entrypoint runs `prisma generate`, applies all
migrations, seeds the database, then starts the API; the healthcheck allows a
120-second start period. Wait until `server` reports healthy before proceeding.
If the server crash-loops, see **Troubleshooting**.

### D. Complete `/setup`

Open `https://<domain>`. On a fresh install the app redirects to `/setup`. The
wizard creates the first administrator inside a serializable transaction and
flips the setup mode to `completed` before issuing the first token. There is no
default account to guess and no password printed in the logs.

### E. Connect a provider

Open **Settings → Provider** and connect OpenAI, Anthropic, or an external
Ollama instance. Import or create at least one model and enable it. This is the
only step that leaves the deployment: the stack ships no model and no API key.

The wizard's optional LLM step can be skipped; a skipped step leaves no provider
row, which is why the chat surface shows the provider banner described in the
UAT checklist.

### F. Send a chat message

Start a new chat and send a message. A successful answer proves the provider
connection, the server-to-collector URL, and the server-side streaming path.

## First-run security invariants

The template encodes these; do not weaken them in a copy.

- **`NODE_ENV=production` and `SEED_BOOTSTRAP_ADMIN=false`.** Both are required.
  The container entrypoint runs `prisma db seed` before the server, and that seed
  gates the published default admin on `NODE_ENV`, not on `SEED_BOOTSTRAP_ADMIN`.
  With both set, no default credential (the development `admin` / `admin123`
  pair) is ever created.
- **`ALLOW_REGISTRATION=false`.** Public registration is closed from the first
  boot; the wizard also writes `false` to the database. Administrators create
  users by invitation from **Settings → Users**.
- **`POST /api/system/initialize` returns `404` after setup.** The route is
  reachable only while `setup_wizard_mode` is `active`; the body is exactly
  `{"error":"Not found"}`, with no hint that the system was initialized.
- **`POST /api/auth/register` is closed.** Without an admin bearer token it
  responds `403 Registration is disabled. Only admins can create users.`; it
  never creates an account anonymously.
- **The setup wizard does not reopen.** Derivation never overwrites a non-empty
  `setup_wizard_mode`, so a database that stores `completed` keeps the endpoint
  closed across restarts.
- **No database or cache port is published.** Postgres and Redis use `expose`,
  never `ports`; only the frontend is reachable from outside the Docker network.

## Operations

### Volumes are not backups

A named volume survives a redeploy but not a lost host, a deleted project, or a
recreated volume. `server-storage` holds `.encryption-key` and
`.api-key-hmac-secret` in addition to application storage. If that volume is
lost, the entrypoint generates new keys and every encrypted provider credential
and issued API key becomes unreadable. Include at least `pgdata` and
`server-storage` in any backup strategy. Automated Postgres backup is a separate
capability and is not part of this template.

### Keep `POSTGRES_PASSWORD` URL-safe

`SERVICE_PASSWORD_POSTGRES` is alphanumeric, so the generated password is safe
inside `DATABASE_URL`. If you override it, use a URL-safe value such as
`openssl rand -hex 32`. Base64 contains `/`, `+` and `=`, which break the DSN and
produce Prisma `P1013 invalid port number` or `P1000 Authentication failed`.
Changing the password after the Postgres volume is initialized also requires
aligning the database with the new value (or recreating the volume).

### Upgrade deliberately

The Service copies the template when it is created. **Pull latest and restart**
updates only the saved image tags; it does not re-read the template's compose
file. To upgrade:

1. Change the image tags in the Service compose to the new pinned version, then
   redeploy. No template change is needed for a patch release.
2. To adopt a structural template change (a new service, volume or environment
   variable), edit the Service compose manually or recreate the Service from the
   updated template.

The PostgreSQL 19 major bump is **one atomic edit of three fields** in the
Service compose: set the image tag to `pgvector/pgvector:0.8.7-pg19`, set the
mount target to `/var/lib/postgresql` (not `/var/lib/postgresql/data`), and,
for an existing `pgdata` volume, choose a new empty volume name. Redeploy, then
complete the [Compose/Coolify dump/restore runbook](MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify).
A tag-only change is not a valid upgrade: it can refuse the old data directory
or initialize an empty cluster beside the existing data.

There is no `latest` tag in the template: a moving tag would make an upgrade
silent and unauditable.

### Rotate secrets knowingly

The `SERVICE_*` secrets persist across redeploys. Regenerating `JWT_SECRET`
invalidates existing sessions; regenerating `POSTGRES_PASSWORD` requires the
database alignment described above; regenerating `SERVICE_PASSWORD_REDIS` is
safe because Redis holds only cache and pub/sub state.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Deploy stops at `pull access denied` or `unauthorized` for `ghcr.io/...` | The GHCR packages are not anonymously pullable, or the server has no registry login. | Make the four GHCR packages public (owner action), or add a registry credential to the Coolify server. A Service template cannot carry registry credentials. |
| Login succeeds, but the session cookie is not marked `Secure`; absolute URLs come out as `http://` | The standalone frontend image bakes `nginx.conf`, which forwards `$scheme`; behind a TLS-terminating proxy nginx sees HTTP. | Use the `simmetric-chat-frontend-coolify` image (built with `NGINX_CONF_FILE=nginx.coolify.conf`), which forwards the edge-declared protocol. The template already pins it. |
| SSR logs connection errors to `127.0.0.1:3000`; the first response renders in the fallback language | `SSR_API_ORIGIN` is missing, so Nitro SSR calls its own loopback instead of the server container. | Set `SSR_API_ORIGIN=http://server:3000` on the `frontend` service. The template already does. |
| Collector reports `allowRemoteModels=false` and the first embedding fails | The collector image is air-gap-safe by default and downloads no model at runtime. On a fresh install the embedding model is not in the cache. | Pre-seed the `xenova-cache` volume with the embedding model, or opt in explicitly by setting `HF_ALLOW_REMOTE_MODELS=true` on the `collector` service after reviewing the egress. |
| Server crash-loops with `P1000 Authentication failed` or `P1013 invalid port number` | `DATABASE_URL` does not match the initialized database, usually because `POSTGRES_PASSWORD` was overridden with a non-URL-safe value. | Keep the password URL-safe (`openssl rand -hex 32`), align the database user with the DSN, or recreate the volume. The entrypoint logs a masked DSN (`host:port db=… user=…`) for comparison. |
| Postgres container exits immediately after the upgrade; logs mention `PG_VERSION` | The `pgdata` volume is a PostgreSQL 16 directory; the PG19 image refuses it. | Run the dump/restore runbook in [docs/MIGRATION_SAFETY.md — PostgreSQL Major Upgrade (Compose and Coolify)](MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify); do not delete the volume before the backup. The postgres logs carry the rejection message even when the container restarts. |
| Provider credentials stop decrypting and API keys return `401` after a redeploy | `server-storage` was recreated, so the entrypoint generated new encryption material. | Restore the volume from backup. The previous keys cannot be re-derived. |
| Redis healthcheck fails or `REDIS_URL` consumers report authentication errors | `SERVICE_PASSWORD_REDIS` was removed or overridden with an empty value. | Leave the magic variable in place; Compose fails closed when the password is missing. |

## AC-6 UAT checklist

Run this on a clean Coolify instance, in order. Every step must pass before the
template is considered deployable.

1. **Health endpoint.** `curl -fsS https://<domain>/healthz` exits 0 and returns
   the nginx health response.
2. **Wizard active before setup.**
   `curl -fsS https://<domain>/api/system/is-initialized` returns
   `"setupWizardMode":"active"`.
3. **Admin creation.** Open `https://<domain>/setup` and create the first
   administrator. The browser is redirected to the app after the token is
   issued.
4. **Wizard completed.** `curl -fsS https://<domain>/api/system/is-initialized`
   now returns `"setupWizardMode":"completed"`.
5. **Initialize endpoint closed.**
   `curl -i -X POST https://<domain>/api/system/initialize` returns `404` with
   `{"error":"Not found"}`.
6. **Registration closed.**
   `curl -i -X POST https://<domain>/api/auth/register -H 'Content-Type: application/json' -d '{}'`
   returns `403 Registration is disabled. Only admins can create users.`
7. **Provider connected.** Open **Settings → Provider**, connect OpenAI,
   Anthropic, or an external Ollama instance, and confirm that at least one model
   is discovered and enabled.
8. **Working chat.** Send a chat message and receive a streamed answer.
9. **Provider banner clears.** While no usable model exists, the chat surface
   shows the non-blocking provider banner with a CTA to the provider settings;
   the rest of the app stays navigable. After step 7 the banner is gone. The
   banner is driven by `GET /providers/models/available`, so it also appears for
   a configured provider that exposes zero enabled or available models — the
   "no usable model" state. It must clear on the same step that makes chat work.
10. **PostgreSQL 19 and pgvector 0.8.7.** On the deployed postgres container,
    `SELECT version();` reports PostgreSQL 19 and
    `SELECT extversion FROM pg_extension WHERE extname = 'vector';` reports
    `0.8.7`. An existing Service upgraded from PG16 must have completed the
    [Compose/Coolify dump/restore runbook](MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify)
    first.

## Deferred

- **Coolify catalog submission** (`SEED-261202-gaq`): the readiness package is
  recorded in [COOLIFY_SUBMISSION.md](COOLIFY_SUBMISSION.md). The submission
  remains an owner gesture; it becomes possible when external contributions
  reopen and the public repository reaches the 1,000-star threshold.
- **Separate Ollama template**: a companion Service that adds a local model
  runtime is a future template, not part of this six-service stack.
- **SMTP and S3 configuration**: configured after the deploy from the
  application settings; they are deliberately absent from the template panel.
- **VAPID keys must be set BEFORE the first start**: production fails loud at
  boot when `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` are missing (D-03), so
  generate a persistent pair (`npx web-push generate-vapid-keys`) and add it to
  the environment before deploying, not afterwards.
- **Postgres backup capability**: volumes are not backups; automated backup and
  restore are a separate capability.
- **Anonymous GHCR pulls**: making the packages pullable without a registry
  login is an owner-side publication step.
