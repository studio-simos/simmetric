<!-- generated-by: gsd-doc-writer -->
# Desktop application (Linux, Windows and macOS)

Simmetric Chat ships as a standalone Linux, Windows and macOS desktop application: a Tauri shell
that starts PostgreSQL 19 + pgvector, runs the Prisma migrations, seeds the
local model cache and launches the API server, the collector and the Nitro
gateway as bundled Node sidecars. No Docker, no external database and no
package repository are required, and the app never talks to the network unless
the operator explicitly configures a provider.

The evidence behind this page (the TAURI-01 go/no-go, per-distro matrix, dates)
is in [TAURI_SPIKE.md](TAURI_SPIKE.md).

## Supported systems

| Distribution | Artifact | Notes |
|--------------|----------|-------|
| Ubuntu 22.04 LTS / Debian 12 | `.deb` and AppImage (Linux x64) | Primary baseline (glibc 2.35, WebKitGTK 4.1), full local RAG |
| Fedora 45 | AppImage (Linux x64) | Baseline WebKitGTK 4.1; OpenSSL 4 is covered by the bundled `libssl3`, full local RAG |
| Windows 10 1803+ / 11 | NSIS installer (Windows x64) | Offline WebView2 embedded, full local RAG |
| macOS 14+ | `.dmg` containing `.app` (macOS arm64) | System WKWebView, full local RAG |

Ubuntu 24.04 does **not** replace the Ubuntu 22.04 baseline: the artifacts are
built against glibc 2.35 and WebKitGTK 4.1, and both baselines are exercised by
the phase matrix. All three platforms ship: Linux x64 (`.deb`/AppImage),
Windows x64 (NSIS installer) and macOS arm64 (`.dmg` with `.app`). The macOS
x64 target is parked for now: CI and release build and publish arm64 only, and
the `macos-x64` code in `scripts/tauri/` stays dormant (see "Known limits").

## Install

### From the `.deb`

```bash
sudo apt install ./Simmetric\ Chat_<version>_amd64.deb
```

The package declares `libwebkit2gtk-4.1-0`, `libgtk-3-0` and `libc6 (>= 2.35)`
as dependencies. Everything else (Node, PostgreSQL, pgvector, the Prisma CLI,
the models) is inside the package. Start it from the desktop menu or with
`simmetric-chat`.

### From the AppImage

```bash
chmod +x Simmetric\ Chat_<version>_amd64.AppImage
./Simmetric\ Chat_<version>_amd64.AppImage
```

The AppImage needs FUSE 2 to mount itself on a normal desktop. On Fedora Atomic
and other systems without FUSE 2, run it with extraction instead of a mount:

```bash
APPIMAGE_EXTRACT_AND_RUN=1 ./Simmetric\ Chat_<version>_amd64.AppImage
```

The application mounts read-only; all state is written to the data directory,
never under `/usr` or the mounted AppDir.

## Windows

Download `Simmetric Chat_<version>_x64-setup.exe` and run it. The installer is
an NSIS per-user install (no elevation required). It embeds the Microsoft Edge
WebView2 Runtime offline installer, so installation does not need internet
access. Builds are unsigned by default and Windows may show a SmartScreen
warning; the dated evidence is in [TAURI_SPIKE.md](TAURI_SPIKE.md). No
auto-updater ships, so updates are manual (download and run the newer
installer). User data lives under `%APPDATA%\simmetric-chat`; PostgreSQL binds
to `127.0.0.1` loopback TCP only (no Unix sockets).

## macOS

Download `Simmetric Chat_<version>_aarch64.dmg` for Apple Silicon (arm64), mount
it and drag the app to Applications. No Universal binary ships and no Intel
(x64) build is published: the arm64 bundle is built natively (D-01) and the
macOS x64 target is parked for now (see "Known limits").

- **Minimum macOS 14+.** The bundled EDB PostgreSQL 19.0-3 and ONNX binaries
  are built for minOS 14.0, so macOS 13 and earlier are not supported.
- **System WKWebView.** No web runtime is bundled; the app uses the OS
  WKWebView (no Electron or Chromium payload).
- **Unsigned by default.** Builds are unsigned unless the owner configures the
  protected `macos-signing` environment for a tag-only release. An unsigned
  build triggers Gatekeeper: open System Settings → Privacy & Security and
  choose Open Anyway, or remove the quarantine flag with the inline command
  `xattr -dr com.apple.quarantine "/Applications/Simmetric Chat.app"`.
  Signed builds carry a Developer ID signature with hardened runtime,
  notarization and stapling.
- **Data and secrets.** User data lives under
  `~/Library/Application Support/simmetric-chat`. Secrets and the admin session
  token live in the login Keychain.
- **System browser.** OAuth consent opens with `/usr/bin/open` (`argv` array,
  no shell). PostgreSQL binds a private Unix socket with trust auth plus
  loopback TCP.
- **Updates are manual.** Replace the app in Applications; the data root is
  untouched (see "Updating").
- **macOS x64 is parked.** The `macos-x64` target stays in
  `scripts/tauri/prepare-desktop.cjs` but `.github/workflows/ci.yml` and
  `release.yml` build, smoke and publish arm64 only: the dedicated Intel runner
  path was too slow and its smoke still failed. The dormant target is
  explicitly limited anyway: `onnxruntime-node` and `@lancedb/lancedb` publish
  no `darwin/x64` binaries, so it would boot with pgvector and external
  embedding providers, without local ONNX embeddings/reranker or LanceDB, and
  ship no model cache (only `models/MANIFEST.json` with `localRag: false`).
- **Evidence.** Dated evidence is in [TAURI_SPIKE.md](TAURI_SPIKE.md); native
  GUI/WKWebView UAT is PENDING until a dated manual UAT on a real Mac records
  it.

## Data directory and first run

Everything the desktop owns lives under a single user-scoped root (D-07),
independent of the Tauri identifier. On Windows the same tree lives under
`%APPDATA%\simmetric-chat`, relying on the per-user profile ACL rather than
POSIX permission bits; on macOS the same tree lives under
`~/Library/Application Support/simmetric-chat`, keeping the Unix 0700
directories and 0600 files permissions:

```text
~/.local/share/simmetric-chat/
├── pgdata/      private PostgreSQL 19 cluster (never a system cluster)
├── storage/     LocalFS documents and avatars
├── plugins/     managed plugins
├── logs/        postgres.log, initdb.log, migrate.log, seed.log, server.log,
│                collector.log, nitro.log, desktop.log
├── models/      HuggingFace/ONNX cache, seeded once from the bundle
├── bootstrap/   one-shot seed data
└── runtime.json ephemeral ports and PIDs only (mode 0600, no secret)
```

The first launch runs `initdb`, applies `prisma migrate deploy`, seeds the model
cache and opens the existing web wizard at `/setup` in the native window. The
wizard is the same one the web build uses (D-05): there is no second, native
setup UI and no new translations. The splash screen only reports progress and
errors; it renders before PostgreSQL, the server and Nitro exist, so no locale
catalog is reachable and no new i18n keys ship for it (D-05/D-06).

The loopback ports are chosen per launch (D-08), so the desktop can run next to
a Docker instance on `3000`/`5432`. A second launch unminimizes and raises the
running window when the compositor allows it, requests critical user attention
otherwise, and always exits without starting a second cluster (D-09); two
PostgreSQL clusters can never share one data tree.

The desktop sidecar's `SERVER_URL` is intentionally `http://127.0.0.1:<ephemeral>`
(the bundled Nitro origin) because the app talks to its own sidecars over
loopback. The public-apex rule for `SERVER_URL` (never a `www.` host, `https` in
production) applies **only to web deployments** — the packaged desktop has no
public origin to register.

## MCP OAuth on desktop

The desktop build cannot register its ephemeral Nitro origin at an OAuth
provider, so MCP OAuth uses a fixed loopback redirect owned by the Tauri shell
and provider consent opens in the system browser.

- **Fixed redirect URI**:
  `http://127.0.0.1:17421/api/mcp-connections/oauth/callback`. The shell binds
  `127.0.0.1:17421`, passes the URI to the server sidecar as
  `MCP_OAUTH_REDIRECT_URI` (while `SERVER_URL` stays the ephemeral Nitro
  origin), and both `oauth/start` and the callback token exchange use it.
- **Loopback relay**: the listener accepts only
  `GET /api/mcp-connections/oauth/callback` (with its query unchanged), relays
  it to the ephemeral API sidecar, and rewrites the sidecar's relative
  `Location` onto the current Nitro origin so the system browser lands on the
  app page. Any other path returns 404; malformed requests return 400; an
  unreachable sidecar or non-relative redirect fails closed to
  `<nitro-origin>/mcp-connections?oauth=error`. Query strings and codes are
  never logged.
- **System browser**: consent opens with `xdg-open` on Linux, `cmd /C start "" <url>`
  on Windows and `/usr/bin/open` on macOS through the capability-scoped
  `open_system_browser` command (http/https URLs only, app origin checked,
  argument array rather than a shell string). The Tauri webview is never used
  for consent.
- **Native OAuth client registration**:
  - **Google**: register a **Desktop app** client (public client). Loopback IP
    redirect URIs on `127.0.0.1` are supported for this client type and exact
    redirect URI matching plus PKCE (S256) applies.
  - **Microsoft Entra**: register on the **Mobile and desktop applications**
    platform. `http://localhost` redirect URIs match regardless of port; to use
    `http://127.0.0.1:17421/api/mcp-connections/oauth/callback`, add it via
    `replyUrlsWithType` in the application manifest. IPv6 `[::1]` redirect URIs
    are not supported.
  - **Slack** is not supported on desktop: its OAuth install path has no
    native/loopback registration, so the desktop UI leaves it out instead of
    offering a Connect button that cannot return.
- **Provider client credentials**: the server sidecar reads the OAuth client
  credentials from the launching environment — `GOOGLE_CLIENT_ID` /
  `GOOGLE_CLIENT_SECRET` (and the Microsoft and Slack twins when set). The
  Tauri shell forwards only this allowlisted set to the server sidecar (never
  to the collector or Nitro) and drops blank values; the packaged layout has
  no root `.env`, so export the variables before launching the app. Without
  them the provider reports `configured: false` and the UI shows the
  unconfigured posture with the web fallback described below.
- **Readiness and fallback**: the shell reports loopback readiness
  (`oauth_loopback_ready`) and `/oauth/providers` exposes the boolean
  `desktop.redirectUriConfigured` (never the URI itself or client secrets). If
  the fixed port cannot be bound or the desktop redirect is not configured,
  readiness is false and the UI explains the posture and points to a web
  instance instead of showing a dead Connect button.
- **No telemetry or phone-home**: the loopback listener and browser opener add
  no network egress beyond the provider consent and token exchange the operator
  initiated.

## Backup

Stop the application (close the window, or send `SIGTERM`) and copy the data
directory:

```bash
cp -a ~/.local/share/simmetric-chat ~/simmetric-chat-backup-$(date +%F)
```

Copy it while the app is stopped: the backup includes the PostgreSQL cluster
and must not race a running postmaster. Restoring is the inverse — stop the
app, replace `~/.local/share/simmetric-chat`, start it. On Windows the same
tree is `%APPDATA%\simmetric-chat`; on macOS it is
`~/Library/Application Support/simmetric-chat`.

## Updating

The in-app updater is **off by default** (`bundle.createUpdaterArtifacts` is
`false` and no updater plugin is loaded), and no auto-updater ships on any
platform. No telemetry or update egress exists until an operator explicitly
configures their own updater endpoint and key; the air-gap stays intact on the
default path (D-10). The supported update paths are the package manager and the
manual replacement below.

### `.deb`

Install the newer package over the existing one (`sudo apt install
./Simmetric\ Chat_<new>_amd64.deb`). The data directory is outside the package,
so the workspace, users and documents survive; migrations are additive and are
re-run idempotently at boot.

### AppImage (manual replacement)

1. Download the newer AppImage next to the old one.
2. Stop the running application (close the window or send `SIGTERM`).
3. Replace the old file with the new one (same file name or a new one).
4. Start it again.

The data directory, the workspace, a chat and the admin session survive, and
`/setup` is not shown again. The admin session survives because it is stored in
the OS keyring rather than in the window's per-origin storage (see "Session and
restart" below). If the app is still running, a second launch unminimizes and
raises it when the compositor allows it, requests critical user attention
otherwise, and then exits, so the replacement never races a live cluster.

### macOS dmg (manual replacement)

No auto-updater ships, so macOS updates are manual:

1. Quit the running application (close the window or send `SIGTERM`).
2. Download the newer architecture-specific `.dmg`.
3. Replace the `.app` in Applications with the newer one.
4. Start it again from Applications.

The data root `~/Library/Application Support/simmetric-chat` is outside the app
and is untouched, so the workspace, users, documents and the Keychain-backed
admin session survive.

### Session and restart

The window loads the app over a loopback origin whose port changes on every
launch (D-08), so the webview's per-origin `localStorage` cannot be the durable
session store. The desktop shell keeps the admin JWT in the OS keyring instead
(service `simmetric-chat`, account `session_token`) and restores it before the
auth gate decides between `/login` and the workspace, so a restart opens the
workspace rather than the login page. Login, logout and every `401` mirror the
change to the keyring: logout and `401` clear both the `localStorage` copy and
the keyring copy. No plaintext file is written, and the existing fail-closed
keyring behaviour still applies — without a Secret Service the app stops with
an actionable error instead of falling back to disk. This is what makes the
manual AppImage replacement preserve the admin session.

## Models and air gap

The bundle ships the q8 ONNX cache for the embedding model and the reranker.
The first boot copies it to the data root's `models` directory once
(`~/.local/share/simmetric-chat/models` on Linux,
`%APPDATA%\simmetric-chat/models` on Windows,
`~/Library/Application Support/simmetric-chat/models` on macOS); later boots
are a no-op. The sidecars run with `HF_ALLOW_REMOTE_MODELS=false` and
`HF_CACHE_DIR` pointing at that writable copy, so document ingest (including
LanceDB and the local ONNX providers) works with egress blocked. The parked
macOS x64 target has `localRag: false`, so it would not stage or ship the
model cache and its `models/MANIFEST.json` records only the no-local-RAG
limitation (see "Known limits"); CI and release do not build it.

Ollama is not bundled: the desktop detects a local daemon on
`127.0.0.1:11434`. It is optional for the core workspace.

## pgvector on PostgreSQL 19

The bundle ships PostgreSQL 19.0 and pgvector 0.8.7. pgvector upstream does not
declare PostgreSQL 19, but PGDG compiles it and the phase spike verified
`CREATE EXTENSION vector` (0.8.7) plus an HNSW index on `chunk_vectors_384` on
both Ubuntu 22.04 and Fedora 45 on 2026-12-09 (D-03). This is an accepted,
dated out-of-matrix risk, on the same model already accepted for Prisma 7 on
PostgreSQL 19 — see [TAURI_SPIKE.md](TAURI_SPIKE.md).

## Artifact sizes

The runtime is pruned at bundle time to what the boot path reads: dev-only
trees (`src/`, `coverage/`, `storage/`, test caches), foreign-platform
`onnxruntime` binaries, the browser (`onnxruntime-web`) provider bundle, source
maps and type declarations, the build-only `esbuild` binary, the duplicate
schema engine inside `@prisma/engines`, the optional macOS `fsevents` watcher
and the foreign-platform `bare-*` prebuilds (only the Bare runtime loads them,
never Node). The self-contained requirement is not
weakened: PostgreSQL + pgvector, the Node sidecars, Prisma, `sharp`, `rrf.node`,
tessdata and both ONNX models stay in the artifact on targets with local RAG
(the parked macOS x64 target would ship no model cache).

| Artifact | Measured (gap-closure tree, 2026-12-09) | sha256 | Budget |
|----------|-----------------------------------------|--------|--------|
| `.deb` (xz level 6) | 595,932,416 B (568.3 MiB) | `5a4a03189fd054c09e78890fe4a7558db7b3166c6fcf82d35cb08c5537f8ea98` | ≤ 600 MiB |
| AppImage | 678,058,488 B (646.6 MiB) | `04eebcf659fb5bd76d6a4908baeac02410a6ec863baac300fa399a4c21f0a411` | ≤ 1.0 GiB (target ≤ 900 MiB) |
| macOS arm64 `.dmg` | PENDING (first macOS CI run) | PENDING (first macOS CI run) | ≤ 1.5 GiB (`MACOS_DMG_MAX_BYTES`) |

The macOS arm64 dmg measurements and checksums stay PENDING until the first
macOS CI run records them; the budget is the 1.5 GiB `MACOS_DMG_MAX_BYTES`
enforced by `verify-bundle --platform macos`. The macOS x64 dmg is not built
or published while the target is parked. The Linux measurements above are
unchanged.

Both artifacts were rebuilt at the gap-closure tree (`cdf228876`, 2026-12-09),
which carries the session-restore (G-265-1) and second-launch (G-265-2) fixes,
with the same `ubuntu:22.04` container pipeline used by the 265-06 build. The
earlier build at the final code-review tree (`be817488b`, 2026-12-09) measured
589,430,728 B for the `.deb` and 676,137,464 B for the AppImage; that record
stays as history. The 265-04 build, before the pruning pass and Debian xz
compression, measured 1,086,460,722 B (1.01 GiB) for the `.deb` and
873,150,968 B (833 MiB) for the AppImage. The 265-06 pass removed 904.5 MiB
from the staged runtime (dev trees, foreign-platform ONNX binaries, browser
ONNX WASM, source maps, and the non-PostgreSQL Prisma query compilers) and
recompressed the `.deb` with xz; both rebuilt artifacts are under their budget
with the full runtime retained.

## Known limits

- **NVIDIA and WebKitGTK**: on some proprietary NVIDIA driver + recent Mesa
  combinations the WebView can fail to render. Start the app with
  `WEBKIT_DISABLE_DMABUF_RENDERER=1` in that case.
- **FUSE 2**: a normal AppImage mount needs FUSE 2. Without it (Fedora Atomic,
  minimal containers) use `APPIMAGE_EXTRACT_AND_RUN=1`.
- **Secret Service**: the desktop stores its generated secrets in the session
  Secret Service (GNOME Keyring / KWallet). In a minimal session with no Secret
  Service it fails closed with an actionable error and never writes a secret in
  clear text. This includes the Web Push VAPID keypair, generated on first
  launch through the bundled Node runtime and passed only to the server sidecar
  (the server runs with `NODE_ENV=production`, where a missing pair fails loud).
- **Wayland/GNOME focus-stealing prevention**: the compositor may keep the
  window behind another application when a second launch asks to raise it. The
  app requests critical user attention instead, and the second launch always
  exits without racing the cluster.
- **One cluster per data directory**: this is enforced. A concurrent second
  instance unminimizes and raises the first window when the compositor allows
  it (or requests critical user attention when it does not), then exits; it
  never starts a second cluster.
- **Ubuntu 24.04** is not a supported replacement for the 22.04 baseline.
- **macOS 14 minimum**: macOS 13 and earlier are unsupported because the
  bundled PostgreSQL 19.0-3 and ONNX binaries target minOS 14.0.
- **macOS x64 is parked**: CI and release build and publish macOS arm64 only.
  The dormant `macos-x64` target has no local ONNX embeddings/reranker and no
  LanceDB (`onnxruntime-node` and `@lancedb/lancedb` publish no `darwin/x64`
  binaries) and would ship no model cache; re-enabling it in the workflows is
  a future task.
- **No auto-updater on any platform**: Linux, Windows and macOS updates are
  manual (package manager or replacement), per D-10.
- **Keyring by OS**: secrets live in the session Secret Service on Linux, the
  Windows Credential Manager on Windows and the login Keychain on macOS; a
  missing or locked keyring fails closed with an OS-aware error and never falls
  back to plaintext.
- **Desktop IPC trust boundary (D-13 residual)**: `app.withGlobalTauri` is
  `false`, and the first-party bridge
  `packages/frontend/src/lib/desktop-bridge.ts` is the only module that calls
  Tauri `__TAURI_INTERNALS__.invoke`; the capability grants exactly the five
  session/OAuth permissions (`allow-load-session-token`,
  `allow-save-session-token`, `allow-clear-session-token`,
  `allow-oauth-loopback-ready`, `allow-open-system-browser`). Plugin chunks are
  same-origin ES modules in the first-party document, so they can still reach
  `__TAURI_INTERNALS__` in-document; a hard boundary requires option B (an
  isolated iframe) or option C (a non-reusable handle). This residual is
  documented honestly, not claimed as a hard route-conditioned `ipc:` boundary,
  and `scripts/tauri-desktop-session.test.cjs` statically blocks regressions.
