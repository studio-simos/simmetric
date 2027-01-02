# SearXNG

Operational runbook for the internal SearXNG instance that backs Simmetric Chat's
self-hosted web search: deployment, versioned configuration, `SEARXNG_SECRET`,
the admin connectivity test, the meaning and remedy of every result code,
troubleshooting, backup/rollback, exposure verification and upgrades.

[SearXNG](https://docs.searxng.org/) is the self-hosted metasearch backend for the
`searxng` web-search provider. The Simmetric server calls it over the internal
compose network only; it is never published to the host or to the internet.

---

## 1. Overview

- **Role** — SearXNG is an internal, self-hosted metasearch backend. The
  `searxng` service ships in `docker/docker-compose.yml` and
  `docker/docker-compose.coolify.yml`.
- **Not public** — the service declares `expose: "8080"` only. It has no `ports:`
  mapping, no public domain and no VirtualHost. It is reachable only by sibling
  containers on the compose network.
- **Optional infrastructure** — the server does not `depends_on` SearXNG. The
  server reaches it through the literal `SEARXNG_URL=http://searxng:8080` set on
  the `server` service in both compose files, and only when the `searxng` web
  search provider is selected.
- **Not gated by `ALLOW_WEB_SEARCH`** — `ALLOW_WEB_SEARCH` blocks the chat-side
  `web_search` skill; the admin connectivity test in Section 5 remains available
  even when chat web search is administratively off, so an operator can diagnose
  SearXNG before turning the feature on.

---

## 2. Deployment

The SearXNG service is defined in both compose files:

- `docker/docker-compose.yml` — stock multi-container deployment: the pinned
  upstream image plus read-only bind mounts of `docker/searxng/{settings.yml,limiter.toml}`.
- `docker/docker-compose.coolify.yml` — Coolify deployment: builds a derived
  image (`docker/Dockerfile.searxng`, `FROM searxng/searxng:2026.12.29-66aa12c6f`)
  with the same two versioned files baked into `/etc/searxng/` at build time —
  **no bind mount**. Coolify's file-copy of bind-mount sources is unreliable
  (a missing relative source is auto-created as a **directory**, which makes
  SearXNG crash-loop with `"/etc/searxng/settings.yml" is a directory`; same
  incident class as the `nginx.coolify.conf` file mount).

Key properties of the service:

| Property | Value |
|---|---|
| Image | `searxng/searxng:2026.12.29-66aa12c6f` (pinned tag, never `:latest`) |
| Exposure | `expose: "8080"` only — no `ports:`, no public domain |
| Settings file | stock: `./searxng/settings.yml:/etc/searxng/settings.yml:ro` · Coolify: baked into the derived image (`docker/Dockerfile.searxng`) |
| Limiter file | stock: `./searxng/limiter.toml:/etc/searxng/limiter.toml:ro` · Coolify: baked into the derived image (`docker/Dockerfile.searxng`) |
| Cache volume | `searxng-data:/var/cache/searxng` |
| Secret | bare `SEARXNG_SECRET` passthrough (Section 4) |
| Healthcheck | `wget --spider http://localhost:8080/healthz` |
| Restart policy | `restart: unless-stopped` |

What changed from the legacy layout:

- **Configuration is now versioned in the repository.** The authoritative files
  are `docker/searxng/settings.yml` and `docker/searxng/limiter.toml`. The stock
  compose bind-mounts them **read-only** into `/etc/searxng/`; the Coolify
  compose bakes the same files into the derived image (Dockerfile.searxng) at
  build time. Either way the configuration is reviewable in git and survives
  redeploys and image upgrades without manual copies or `docker cp`.
- **The legacy `searxng-config` named volume is no longer mounted.** If an older
  deployment created it with an operator-typed `settings.yml` (and possibly a
  generated secret), the volume is left untouched and preserved — it is not
  deleted and not read. To carry custom settings forward, copy the values you
  still want into `docker/searxng/settings.yml` (see Section 8 for backing up the
  legacy volume). Note that `docker compose ... down -v` removes named volumes,
  including this preserved legacy volume.
- **`searxng-data` remains** at `/var/cache/searxng` for the runtime cache.
- **The server uses the internal literal.** Both compose files set
  `- SEARXNG_URL=http://searxng:8080` on the `server` service. This literal wins
  over `env_file` for compose deployments, while an explicit `SystemConfig`
  `searxng_url` row still overrides it (resolution order is DB > ENV). The
  host-native development default is `http://localhost:8888`.

---

## 3. Configuration

`docker/searxng/settings.yml` is mounted read-only at `/etc/searxng/settings.yml`
(stock compose) or baked at the same path into the Coolify derived image.
It contains no real secrets. The effective settings:

- `use_default_settings: true` — start from SearXNG's upstream defaults and
  override only the keys below. Engine blocks merge by `name`.
- `search.formats: [html, json]` — JSON output is required by the Simmetric
  server and the admin test. The upstream default is `html` only, which makes
  `format=json` requests answer HTTP `403` (`json_disabled`).
- `server.limiter: false` — this is an internal-only instance reachable solely on
  the compose network; the bot-detection limiter is unnecessary and would
  require a Valkey database that this stack does not run.
- `engines` — `ahmia` and `torch` are set to `inactive: true` (Tor/onion engines
  are unusable in air-gap and intranet deployments).
- `general.contact_url` — `https://github.com/studio-simos/simmetric/issues`
  (public project contact URL, no sensitive data).
- `server.secret_key` — a **non-secret placeholder**
  (`simmetric-internal-searxng-placeholder-change-me`). It is deliberately not
  `ultrasecretkey`: SearXNG refuses that literal at production boot when no
  environment override is present. When `SEARXNG_SECRET` is present it replaces
  this placeholder (Section 4).

`docker/searxng/limiter.toml` carries explicit limiter defaults consistent with
`server.limiter: false`; it takes effect only if `server.limiter` is switched to
`true` (which requires Valkey).

### URL normalization and request shape

The server builds the SearXNG request from the resolved base URL
(`SystemConfig` `searxng_url` → env `SEARXNG_URL`):

- If the path is empty or `/`, the server appends `/search` — so the preset base
  `http://searxng:8080` becomes `http://searxng:8080/search`.
- A base that already ends with `/search` is used as-is.
- Any query string or hash is stripped, and the server adds the request
  parameters itself: `q`, `format=json`, `pageno=1`.
- Non-`http`/`https` schemes and URLs with credentials are rejected.

The documented query template `http://searxng:8080/search?q=%s&format=json` is the
rendering of the real runtime request. The Web search panel's **SearXNG (internal)**
preset fills the base URL `http://searxng:8080` and shows this template; it only
edits the draft until you click **Save**.

---

## 4. Secret

`SEARXNG_SECRET` is SearXNG's native environment override for
`server.secret_key`. It is consumed **only** by the `searxng` container; the
Simmetric server never reads it.

- **Generate a value:** `openssl rand -hex 32`. Never reuse a value from another
  service and never commit a real secret to the repository.
- **Set it in the root `.env`** for every shared deployment. A fresh clone with
  no `SEARXNG_SECRET` keeps booting on the non-secret placeholder, but shared or
  production deployments must set a real secret.
- **How it is passed:** the compose files carry a bare `- SEARXNG_SECRET` entry
  (no `=`, no interpolation). When the variable is unset, compose renders the
  entry absent and the placeholder in `settings.yml` stays in effect. When the
  variable is defined, SearXNG uses it.
  - Do **not** rewrite this as `${SEARXNG_SECRET:-}`. That passthrough renders an
    explicit empty string even when unset, and SearXNG applies the override on
    variable **presence** (not truthiness), so `server.secret_key` would become
    empty.
  - Likewise, never define `SEARXNG_SECRET=` (empty) in the shell or `.env` — an
    empty-but-defined value overrides the placeholder with an empty string.
- **Rotation:** generate a new value with `openssl rand -hex 32`, update
  `SEARXNG_SECRET` in the root `.env`, then recreate the service so it picks up
  the new environment:

  ```bash
  docker compose --env-file .env -f docker/docker-compose.yml up -d searxng
  ```

  The secret signs instance-side state; a rotation invalidates existing
  instance-side state (for example active request/session signing material).
  Verify the service is healthy after rotation (Section 7).

---

## 5. Admin test

Two surfaces test SearXNG connectivity without saving anything:

- **Web search panel** — Settings → Web search → the **Test web search** button
  (visible to operators holding `admin:settings`, active when the provider is
  SearXNG). It sends the current draft URL from the form field; an empty field
  tests the resolved configuration.
- **Endpoint** — `POST /api/system/settings/web-search-test`, gated by
  `requireAdmin` (`admin:settings`).

Contract:

- **Body** — `{ "url"?: "<draft>" }`, validated with the shared
  `webSearchTestSchema`. HTTP `400` is returned **only** for a body-shape
  failure.
- **Test-before-save** — passing `url` tests that draft value. An absent or empty
  `url` resolves the same way the runtime does: `SystemConfig` `searxng_url`,
  then the `SEARXNG_URL` environment variable. Nothing is saved — no settings
  write, no cache write and no audit event.
- **Probe request** — a real `GET` to `<normalized base>/search` with the fixed
  probe query `q=simmetric-test&format=json&pageno=1`.
- **SSRF guard** — the test accepts loopback and private-network targets (the
  internal `http://searxng:8080` instance lives on the compose network); cloud
  metadata addresses, link-local and ULA ranges, non-`http`/`https` schemes and
  URLs carrying credentials stay blocked. The resolved IP is pinned to prevent
  DNS rebinding while keeping the original hostname for `Host` and TLS SNI.
- **Timeout** — 10 seconds, identical to the runtime web-search request.
- **Response** — always HTTP `200` with
  `{ ok: boolean, code: string, status?: number, detail?: string }` for every
  URL and network outcome. `status` carries the upstream HTTP status when one
  exists. `detail` is a fixed short phrase — the endpoint never echoes the
  upstream body, headers, API key, query string or credentials.

A `200` with `{ ok: true, code: "ok", status: 200 }` means SearXNG answered with a
JSON object whose `results` array is present (an empty array is still `ok`).
Everything else returns `ok: false` and one of the codes below.

The endpoint is **not** gated by `ALLOW_WEB_SEARCH`: it works even while chat web
search is disabled, so you can diagnose SearXNG before enabling the feature.
`ALLOW_WEB_SEARCH` still gates the chat-side `web_search` skill at runtime.

---

## 6. Result codes

Every `code` is part of a closed twelve-code taxonomy shared by the runtime and
the admin test.

| Code | HTTP status | Meaning | Remedy |
|---|---|---|---|
| `ok` | `200` | Search succeeded; the response contains a JSON `results` array | Nothing to do |
| `json_disabled` | `403` | JSON output is disabled in SearXNG | Add `json` to `search.formats` in `docker/searxng/settings.yml`, then recreate SearXNG (`up -d searxng`) |
| `unauthorized` | `401` | SearXNG requires authentication | Check that you pointed the URL at the internal instance; the stock deployment has no auth in front of SearXNG |
| `not_found` | `404` | The `/search` path was not found | Check the configured address and base path; the test calls `<base>/search` |
| `rate_limited` | `429` | SearXNG rate limit exceeded | Reduce request rate; on the internal instance confirm `server.limiter: false` and that no proxy is throttling |
| `timeout` | — | The request exceeded the 10-second timeout | Check that SearXNG is responsive and not overloaded; inspect `docker compose logs searxng` |
| `dns` | — | The host name could not be resolved | Check the host name and that the container is on the same compose network (use `http://searxng:8080` in compose) |
| `connection_refused` | — | Connection refused or unreachable | Confirm the `searxng` service is running and on the same network |
| `tls` | — | TLS certificate could not be verified | Fix the certificate chain, or use the internal `http://searxng:8080` address when the deployment is plain HTTP |
| `invalid_url` | — | The URL is invalid, uses a non-`http`/`https` scheme, carries credentials, or is blocked by the SSRF guard | Provide a plain `http` or `https` URL without username/password and without cloud-metadata/link-local targets |
| `http_error` | other | SearXNG returned another HTTP status, or an unknown network error | Check SearXNG logs and the status code in `status` |
| `unexpected_response` | `200` | The response did not contain a JSON `results` array | Check `search.formats` includes `json` and that the URL points at SearXNG |
| `unknown` | — | Reserved/fallback client-side label for an unrecognized code | Update the client; the server should only emit the codes above |

`detail` in the response is one of the fixed phrases above; it never contains
upstream content. When a search fails at runtime, the server logs a sanitized
metadata-only record (`host` + `path` without query or userinfo, code/status,
duration, and a ~200-character sanitized response preview) and never logs the
search query, keys, headers or the full body. Successful searches do not add a
new log line — the existing `web.search.run` audit event remains the success
record.

---

## 7. Troubleshooting HTTP codes

Run these from the repository root (`--env-file .env` matches the documented
compose invocation; omit it if you invoke compose another way).

| Check | Command | Indicates |
|---|---|---|
| Container liveness inside the container | `docker compose --env-file .env -f docker/docker-compose.yml exec searxng wget --no-verbose --tries=1 --spider http://localhost:8080/healthz` | A failing `/healthz` points at container startup or config errors (`dns`, `connection_refused`, boot crash) |
| JSON search over the compose network | `docker compose --env-file .env -f docker/docker-compose.yml exec server node -e "fetch('http://searxng:8080/search?q=simmetric-test&format=json').then(r=>r.text()).then(t=>console.log(t))"` | `403` HTML/JSON error → `json_disabled`; `401` → `unauthorized`; `404` → `not_found`; `429` → `rate_limited`; `200` with `results` → healthy |
| Service logs | `docker compose --env-file .env -f docker/docker-compose.yml logs searxng` | Boot errors (for example a refused placeholder or a read-only mount problem) and engine failures behind `http_error` |
| Container status | `docker compose --env-file .env -f docker/docker-compose.yml ps searxng` | Whether the service is running or restarting |
| Direct JSON probe from inside SearXNG | `docker compose --env-file .env -f docker/docker-compose.yml exec searxng wget -qO- 'http://localhost:8080/search?q=simmetric-test&format=json'` | Confirms `/search?format=json` works locally, isolating network vs. config issues |

Notes:

- **`cp: '/etc/searxng/settings.yml' is a directory` / `is not a valid file`,
  container in crash-loop** — the bind-mount source path did not exist on the
  host (Docker auto-creates a directory at a missing bind source; Coolify's
  file-copy of bind-mount sources makes this reproducible). The Coolify compose
  therefore uses the derived image with no bind mount: rebuild/redeploy
  `searxng` with `docker/docker-compose.coolify.yml`. On the stock compose,
  run it from the repository root (`-f docker/docker-compose.yml`) so the
  relative `./searxng/*` sources resolve to the tracked files.
- On hosts where file ownership warnings from the container entrypoint are
  emitted for the read-only mounts, set `FORCE_OWNERSHIP=false` in the `searxng`
  service environment; the read-only bind mounts themselves are the intended
  configuration.
- If `SEARXNG_SECRET` is defined but empty, SearXNG runs with an empty
  `server.secret_key`. Remove the empty value from `.env` (or set a real one) and
  recreate the service.
- The admin test returns `invalid_url` or `dns` before any HTTP request is made;
  use the liveness probe above to confirm the container itself is up.

---

## 8. Backup and rollback

The versioned configuration lives in git, so the primary backup is the repository
history plus the two files under `docker/searxng/`.

### Back up the versioned config (`cp -a`)

```bash
mkdir -p ~/backups
cp -a docker/searxng "$HOME/backups/searxng-$(date +%F)"
```

This preserves permissions and timestamps for `settings.yml` and `limiter.toml`.

### Back up volumes (optional)

The cache volume `searxng-data` and, on legacy deployments, the preserved
`searxng-config` volume can be archived from the host. Replace `<project>` with
your compose project name:

```bash
# Legacy config volume (only if an older deployment created it)
docker run --rm \
  -v <project>_searxng-config:/data \
  -v "$PWD":/backup \
  alpine tar czf /backup/searxng-config.tgz -C /data .

# Cache volume
docker run --rm \
  -v <project>_searxng-data:/data \
  -v "$PWD":/backup \
  alpine tar czf /backup/searxng-data.tgz -C /data .
```

### Rollback

1. Restore the versioned configuration files:

   ```bash
   cp -a "$HOME/backups/searxng-YYYY-MM-DD/." docker/searxng/
   ```

2. Recreate the service so it reloads the files. Stock compose picks the files
   up from the bind mount; the Coolify derived image must be **rebuilt** because
   the files are baked in at build time:

   ```bash
   docker compose --env-file .env -f docker/docker-compose.yml up -d searxng
   # Coolify compose (baked image): rebuild + recreate
   docker compose --env-file .env -f docker/docker-compose.coolify.yml up -d --build searxng
   ```

3. Verify `/healthz` and a JSON search (Section 7).

> **Warning — `down -v` deletes data.** `docker compose ... down -v` removes the
> named volumes, including `searxng-data` and the preserved legacy
> `searxng-config` volume. Use `down` without `-v` unless you intend to discard
> that state.

---

## 9. Exposure verification

SearXNG must remain internal-only. Verify:

1. **No published host port** — the compose service declares only
   `expose: "8080"`. Check at runtime:

   ```bash
   docker port simmetric-chat-searxng
   ```

   An empty output means no port is published to the host. `docker compose ... ps`
   likewise shows no host port mapping for the `searxng` service.

2. **No public route** — no public domain, VirtualHost or Traefik router is
   declared for SearXNG in the compose files or nginx fragments. Only sibling
   containers on the compose network (for example the `server` service using
   `http://searxng:8080`) can reach it.

3. **No `ports:` entry** — a `ports:` mapping on the `searxng` service would
   publish it to the host and is never allowed.

If you see a published port or a public route, remove it and recreate the service
before proceeding.

---

## 10. Upgrade

1. **Re-verify the image tag** on Docker Hub before changing it. Use a pinned
   `YYYY.M.D-<sha>` tag; never a moving tag such as `:latest`.

   ```bash
   docker buildx imagetools inspect searxng/searxng:<YYYY.M.D-sha>
   ```

2. **Update the pin in every place that must stay in lockstep:**
   - `docker/docker-compose.yml` (`searxng` service `image:`)
   - `docker/Dockerfile.searxng` (`FROM searxng/searxng:<tag>` — the Coolify
     compose builds this derived image; it has no `image:` line of its own)
   - the SearXNG row in the image table in [DEPLOYMENT.md](DEPLOYMENT.md)
   - the pinned-tag assertion in
     `packages/server/src/__tests__/deploy/composeSearxngConfig.test.ts`

3. **Recreate the service:**

   ```bash
   docker compose --env-file .env -f docker/docker-compose.yml up -d searxng
   ```

4. **Confirm health and JSON search** using the commands in Section 7: `/healthz`
   answers healthy and `/search?q=simmetric-test&format=json` returns a `results`
   array. Then run the admin test from the Web search panel.

5. **Check configuration compatibility** — if the new image changes setting names
   or defaults, adjust `docker/searxng/settings.yml` and re-test. Keep
   `use_default_settings: true` so upstream defaults are merged under your
   overrides.

---

## See also

- [DEPLOYMENT.md](DEPLOYMENT.md) — compose stack, image table and Coolify notes.
- [CONFIGURATION.md](CONFIGURATION.md) — `SEARXNG_URL` and `SEARXNG_SECRET`.
- [API.md](API.md) — `POST /api/system/settings/web-search-test` contract.
- [INDEX.md](INDEX.md) — documentation index.
