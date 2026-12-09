#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/spike-matrix.cjs
 *
 * TAURI-01 evidence matrix (D-11, D-12).
 *
 * Builds the desktop once in an `ubuntu:22.04` container (glibc 2.35 baseline +
 * the Node 26 runtime the artifact ships), then executes the packaged artifact
 * on `ubuntu:22.04` (.deb) and `fedora:45` (AppImage) as a freshly created
 * non-root account. Both vector arms run on both distros:
 *   - pgvector: `CREATE EXTENSION vector`, `chunk_vectors_384`, HNSW index;
 *   - lancedb:  the ONNX/LanceDB collector path under `unshare -n` (no egress).
 *
 * Every row is recorded in `src-tauri/target/spike-report.json`:
 *   { generatedAt, artifacts, rows: [{ distro, ragProvider, steps, result }] }
 * A complete report exits 0 even when a row is FAIL: a FAIL row is a recorded
 * NO-GO, not a harness crash. A harness error (missing artifact, container
 * failure, interpreter absent) exits 1 with the reason named.
 *
 * Zero dependencies. `REPO_ROOT` is derived from this file, which lives in
 * `scripts/tauri/` — one `..` would stop at `<repo>/scripts` and mislocate the
 * bundle, the build mount and the report.
 *
 * Usage:
 *   node scripts/tauri/spike-matrix.cjs
 *   node scripts/tauri/spike-matrix.cjs --self-test
 *   node scripts/tauri/spike-matrix.cjs --no-build   # reuse existing bundles
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BUNDLE_DIR = path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'bundle');
const REPORT = path.join(REPO_ROOT, 'src-tauri', 'target', 'spike-report.json');
const SMOKE_HOST_PATH = path.join(REPO_ROOT, 'scripts', 'tauri', 'smoke-desktop.cjs');
const SMOKE_CONTAINER_PATH = '/work/scripts/tauri/smoke-desktop.cjs';
const CACHE_DIR = path.join(REPO_ROOT, '.cache', 'tauri-spike');

const DISTROS = [
  { id: 'ubuntu-22.04', image: 'ubuntu:22.04', artifact: 'deb', user: 'desktop' },
  { id: 'fedora-45', image: 'fedora:45', artifact: 'appimage', user: 'spike' },
];

/** Every staged runtime path the desktop boot path reads. */
const RUNTIME_REQUIRED = [
  'src-tauri/runtime/pg/usr/lib/postgresql/19/bin/postgres',
  'src-tauri/runtime/pg/usr/lib/postgresql/19/bin/initdb',
  'src-tauri/runtime/pg/usr/lib/postgresql/19/bin/psql',
  'src-tauri/runtime/pg/usr/lib/postgresql/19/bin/pg_ctl',
  'src-tauri/runtime/pg/usr/share/postgresql/19/extension/vector.control',
  'src-tauri/runtime/server/dist/index.js',
  'src-tauri/runtime/server/node_modules/.prisma/client',
  'src-tauri/runtime/server/node_modules/sharp',
  'src-tauri/runtime/server/native/rrf.node',
  'src-tauri/runtime/server/prisma-engine',
  'src-tauri/runtime/server/dist/prisma/seed.js',
  'src-tauri/runtime/collector/dist/index.js',
  'src-tauri/runtime/frontend/.output/server/index.mjs',
  'src-tauri/runtime/models/MANIFEST.json',
  'src-tauri/runtime/assets/ocr/tessdata',
  'src-tauri/binaries/simmetric-node-x86_64-unknown-linux-gnu',
];

/* ───────────────────────────── arg parsing ──────────────────────────── */

function parseArgs(argv) {
  const opts = { selfTest: false, build: true };
  for (const arg of argv) {
    if (arg === '--self-test') opts.selfTest = true;
    else if (arg === '--no-build') opts.build = false;
    else return { error: `unknown argument: ${arg}` };
  }
  return opts;
}

/* ───────────────────────────── report helpers ───────────────────────── */

function parseSmokeSteps(lines) {
  const steps = [];
  for (const raw of lines) {
    const match = /^(PASS|FAIL|SKIP) ([^:]+)(?::\s*(.*))?$/.exec(raw.trim());
    if (match) {
      steps.push({ name: match[2].trim(), result: match[1], detail: (match[3] || '').trim() });
    }
  }
  return steps;
}

function parseRowBlocks(stdout) {
  const rows = [];
  let current = null;
  for (const line of String(stdout).split('\n')) {
    const begin = /^ROW_BEGIN (\S+)$/.exec(line.trim());
    if (begin) {
      current = { provider: begin[1], lines: [] };
      continue;
    }
    const end = /^ROW_END (\S+) (\d+)$/.exec(line.trim());
    if (end && current) {
      const steps = parseSmokeSteps(current.lines);
      const ok = Number(end[2]) === 0 && current.lines.some((entry) => entry.trim() === 'SMOKE_OK');
      rows.push({ ragProvider: end[1], exitCode: Number(end[2]), steps, result: ok ? 'PASS' : 'FAIL' });
      current = null;
      continue;
    }
    if (current) current.lines.push(line);
  }
  return rows;
}

function validateReport(report) {
  if (!report || typeof report !== 'object') throw new Error('report is not an object');
  if (!report.generatedAt) throw new Error('report.generatedAt missing');
  if (!Array.isArray(report.rows)) throw new Error('report.rows must be an array');
  for (const row of report.rows) {
    if (!row.distro || !row.ragProvider) throw new Error('row must name distro and ragProvider');
    if (!Array.isArray(row.steps)) throw new Error(`row ${row.distro}/${row.ragProvider} has no steps`);
    if (!['PASS', 'FAIL'].includes(row.result)) throw new Error('row.result must be PASS or FAIL');
  }
  return true;
}

/**
 * The gate mirrors the plan's decision contract:
 * - fewer than four machine rows -> NO-GO (the matrix did not run);
 * - any machine row FAIL -> NO-GO (a manual GO cannot erase a machine failure);
 * - manual chat/window checks unconfirmed -> NO-GO (owner ratifies at the
 *   blocking-human checkpoint);
 * - four PASS rows + confirmed manual checks -> GO.
 */
function evaluateDecision(rows, manualConfirmed) {
  if (!Array.isArray(rows) || rows.length < 4) {
    return { decision: 'NO-GO', reason: 'fewer than four machine rows' };
  }
  const failed = rows.filter((row) => row.result !== 'PASS');
  if (failed.length > 0) {
    return {
      decision: 'NO-GO',
      reason: `machine row FAIL: ${failed.map((row) => `${row.distro}/${row.ragProvider}`).join(', ')}`,
    };
  }
  if (!manualConfirmed) {
    return {
      decision: 'NO-GO',
      reason: 'manual chat/window checks are not confirmed by the headless harness',
    };
  }
  return { decision: 'GO', reason: 'all machine rows pass and manual checks confirmed' };
}

/* ───────────────────────────── interpreter resolve ──────────────────── */

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the Node interpreter shipped inside the artifact. Never assume a
 * `node` on PATH: neither distro image installs one.
 */
function resolveInterpreter(candidates, searchedRoot) {
  const existing = candidates.filter((candidate) => fs.existsSync(candidate));
  if (existing.length === 0) {
    return {
      ok: false,
      error: `bundled interpreter simmetric-node not found under ${searchedRoot || candidates.join(', ')}`,
    };
  }
  if (existing.length > 1) {
    return {
      ok: false,
      error: `expected exactly one simmetric-node under ${searchedRoot || 'the searched root'}, found ${existing.length}`,
    };
  }
  if (!isExecutable(existing[0])) {
    return { ok: false, error: `bundled interpreter ${existing[0]} is not executable` };
  }
  return { ok: true, path: existing[0] };
}

/* ───────────────────────────── docker helpers ───────────────────────── */

function dockerRunArgs({ image, scriptPath, mounts = [], caps = [], user }) {
  const args = ['run', '--rm', '--security-opt', 'label=disable'];
  for (const cap of caps) args.push('--cap-add', cap);
  for (const mount of mounts) args.push('-v', mount);
  if (user) args.push('--user', user);
  args.push(image, 'bash', scriptPath);
  return args;
}

function runInherit(command, args, timeoutMs) {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout: timeoutMs });
  if (result.error) throw result.error;
  return result.status;
}

function runCapture(command, args, timeoutMs) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function assertDocker() {
  const result = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `docker is not available: ${result.error ? result.error.message : (result.stderr || '').trim()}`,
    );
  }
}

function ensureCacheDir() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  return CACHE_DIR;
}

/* ───────────────────────────── build ────────────────────────────────── */

function buildScript() {
  return `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
echo "[build] ubuntu:22.04 packages + Node 26 + Rust"
apt-get update -qq
apt-get install -y -qq --no-install-recommends \\
  ca-certificates curl git build-essential pkg-config libssl-dev file xz-utils libfuse2 \\
  libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libxdo-dev

# The dev tree links two PRIVATE sibling repos that the public CI tree strips
# (prepare-public-release.cjs). Empty, name-matching stubs let the frozen
# lockfile resolve without pulling private code into the artifact; the staged
# runtime drops them again below.
mkdir -p /simmetric-saas /simmetric-enterprise
printf '%s\\n' '{"name":"@simmetric-chat/saas","version":"0.0.0","main":"index.js"}' > /simmetric-saas/package.json
printf '%s\\n' 'module.exports = {};' > /simmetric-saas/index.js
printf '%s\\n' '{"name":"@simmetric-chat/enterprise","version":"0.0.0","main":"index.js"}' > /simmetric-enterprise/package.json
printf '%s\\n' 'module.exports = {};' > /simmetric-enterprise/index.js

curl -fsSL https://nodejs.org/dist/v26.13.1/node-v26.13.1-linux-x64.tar.xz -o /tmp/node.tar.xz
tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
node --version
npm install -g pnpm@12.25.1
pnpm --version

export CARGO_HOME=/cache/cargo
export RUSTUP_HOME=/cache/rustup
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \\
  | sh -s -- -y --default-toolchain stable --profile minimal
export PATH="$CARGO_HOME/bin:/usr/local/bin:$PATH"
rustup default stable
rustup target add wasm32-unknown-unknown
# Turbo 2 runs tasks in strict env mode and filters CARGO_HOME/RUSTUP_HOME, so
# rustup must also be reachable at its conventional ~/.cargo and ~/.rustup
# paths. Symlink them at the cache mount instead of duplicating the toolchain.
ln -sfn /cache/cargo "$HOME/.cargo"
ln -sfn /cache/rustup "$HOME/.rustup"
rustc --version
# CI pins wasm-pack 0.15.1 (ci.yml); packages/wasm-core's build needs it.
cargo install wasm-pack --version 0.15.1 --locked --root /usr/local
wasm-pack --version

cd /work
export TURBO_FORCE=true
# The host has an allowBuilds config; a bare container does not, and pnpm
# would skip @prisma/engines' schema-engine download (needed by
# prepare-desktop.cjs) and the other native postinstalls.
pnpm install --frozen-lockfile \\
  --allow-build=@prisma/engines --allow-build=prisma --allow-build=@prisma/client \\
  --allow-build=sharp --allow-build=esbuild --allow-build=@swc/core \\
  --allow-build=tesseract.js --allow-build=@parcel/watcher --allow-build=msw \\
  --allow-build=ssh2 --allow-build=cpu-features --allow-build=protobufjs \\
  --allow-build=unrs-resolver
pnpm db:generate
pnpm --filter @simmetric-chat/shared build
pnpm --filter @simmetric-chat/wasm-core-node build
pnpm build
node scripts/tauri/prepare-desktop.cjs

# Private sibling links resolved through the stubs above must not reach the
# artifact (community build, no private code). pnpm deploy may have preserved
# them as symlinks; a dangling one would abort the Tauri resource copy.
for name in saas enterprise; do
  rm -rf "/work/src-tauri/runtime/server/node_modules/@simmetric-chat/\${name}"
  rm -rf "/work/src-tauri/runtime/collector/node_modules/@simmetric-chat/\${name}"
done

# esbuild is a build-time tool that survived the production deploy (both the
# flat 'esbuild' package and '@esbuild/linux-x64'). linuxdeploy treats its
# statically linked ELF as a fatal patchelf error, and no runtime code imports
# it.
find /work/src-tauri/runtime -name esbuild -type f -delete

echo "[build] asserting the staged runtime before tauri build"
node /scripts/assert-runtime.js

echo "[build] tauri build (deb + appimage)"
# Tauri's AppImage bundler shells out to linuxdeploy, itself an AppImage. The
# build container has no FUSE mount; extract-and-run is the supported path.
export APPIMAGE_EXTRACT_AND_RUN=1
rm -f /work/src-tauri/target/release/bundle/deb/*.deb
rm -f /work/src-tauri/target/release/bundle/appimage/*.AppImage
set +e
pnpm tauri build --config '{"build":{"beforeBuildCommand":"true"}}' --bundles deb,appimage
TAURI_BUILD_RC=$?
set -e

if [ "\${TAURI_BUILD_RC}" -ne 0 ]; then
  # linuxdeploy resolves NEEDED libraries only from system paths; the bundled
  # node_modules/@img/sharp-* pair is invisible to it even though ldd resolves
  # the RPATH, so Tauri's AppImage step aborts. The .deb built by the same
  # command already carries the complete payload, so assemble the AppImage from
  # it with Tauri's own linuxdeploy-plugin-appimage. Same binary, same
  # resources, same AppImage runtime; only linuxdeploy's dependency pass is
  # skipped (the target distro supplies WebKitGTK/GTK, as the .deb does).
  echo "[build] Tauri linuxdeploy failed; assembling the AppImage from the .deb payload"
  DEB="$(find /work/src-tauri/target/release/bundle/deb -name '*.deb' | head -n 1)"
  if [ -z "\${DEB}" ]; then
    echo "MISSING_DEB"
    exit 1
  fi
  WORK=/work/src-tauri/target/release/bundle/appimage-manual
  rm -rf "\${WORK}"
  mkdir -p "\${WORK}/AppDir" "\${WORK}/out"
  dpkg-deb -x "\${DEB}" "\${WORK}/AppDir"
  cat > "\${WORK}/AppDir/AppRun" <<'RUN'
#!/bin/bash
HERE="$(dirname "$(readlink -f "$0")")"
export APPDIR="\${APPDIR:-$HERE}"
exec "$APPDIR/usr/bin/simmetric-chat" "$@"
RUN
  chmod +x "\${WORK}/AppDir/AppRun"
  DESKTOP="$(find "\${WORK}/AppDir/usr/share/applications" -name '*.desktop' | head -n 1)"
  cp "\${DESKTOP}" "\${WORK}/AppDir/$(basename "\${DESKTOP}")"
  ICON="$(find "\${WORK}/AppDir/usr/share/icons" -name '*.png' | sort -r | head -n 1)"
  cp "\${ICON}" "\${WORK}/AppDir/.DirIcon"
  cp "\${ICON}" "\${WORK}/AppDir/simmetric-chat.png"
  PLUGIN="$(find /work/src-tauri/target/release/bundle/appimage/tools -name 'linuxdeploy-plugin-appimage.AppImage' | head -n 1)"
  if [ -z "\${PLUGIN}" ]; then
    echo "MISSING_APPIMAGE_PLUGIN"
    exit 1
  fi
  chmod +x "\${PLUGIN}"
  ( cd "\${WORK}/out" && ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "\${PLUGIN}" --appdir "\${WORK}/AppDir" )
  OUT="$(find "\${WORK}/out" -maxdepth 1 -name '*.AppImage' | head -n 1)"
  if [ -z "\${OUT}" ]; then
    echo "MISSING_APPIMAGE_OUTPUT"
    exit 1
  fi
  cp "\${OUT}" "/work/src-tauri/target/release/bundle/appimage/Simmetric Chat_0.1.0_amd64.AppImage"
  rm -rf "\${WORK}" "/work/src-tauri/target/release/bundle/appimage/Simmetric Chat.AppDir"
  echo "[build] assembled AppImage from the .deb payload"
fi

echo "[build] BUILD_OK"
# The report is written by the host-side matrix into src-tauri/target; the
# container runs as root, so hand that one directory back to the mount owner.
chown "$(stat -c %u:%g /work)" /work/src-tauri/target
`;
}

function assertRuntimeScript() {
  return `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ROOT = '/work';
const required = ${JSON.stringify(RUNTIME_REQUIRED, null, 2)};
const missing = required.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
const engineDir = path.join(ROOT, 'src-tauri/runtime/server/prisma-engine');
let engines = [];
try {
  engines = fs.readdirSync(engineDir).filter((name) => name.startsWith('schema-engine-'));
} catch {
  engines = [];
}
if (engines.length !== 1) {
  missing.push('src-tauri/runtime/server/prisma-engine/schema-engine-* (' + engines.length + ')');
}
if (missing.length > 0) {
  console.error('MISSING_RUNTIME ' + missing.join(' '));
  process.exit(1);
}
console.log('RUNTIME_ASSERT_OK');
`;
}

function runBuildContainer() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-spike-build-'));
  const buildPath = path.join(temp, 'build.sh');
  const assertPath = path.join(temp, 'assert-runtime.js');
  fs.writeFileSync(buildPath, buildScript(), { mode: 0o644 });
  fs.writeFileSync(assertPath, assertRuntimeScript(), { mode: 0o644 });
  ensureCacheDir();

  console.log('[matrix] building the desktop once in ubuntu:22.04 (this is the long step)');
  const args = dockerRunArgs({
    image: 'ubuntu:22.04',
    scriptPath: '/scripts/build.sh',
    mounts: [
      `${REPO_ROOT}:/work`,
      `${buildPath}:/scripts/build.sh:ro`,
      `${assertPath}:/scripts/assert-runtime.js:ro`,
      `${CACHE_DIR}:/cache`,
    ],
  });
  const status = runInherit('docker', args, 7_200_000);
  fs.rmSync(temp, { recursive: true, force: true });
  if (status !== 0) {
    throw new Error(`build container exited ${status} (see the log above)`);
  }
  const deb = findArtifacts(BUNDLE_DIR).deb;
  const appimage = findArtifacts(BUNDLE_DIR).appimage;
  if (!deb || !appimage) {
    throw new Error(`tauri build finished without a .deb and an AppImage under ${BUNDLE_DIR}`);
  }
}

/* ───────────────────────────── artifacts ────────────────────────────── */

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function findArtifacts(dir) {
  const files = walk(dir);
  const newest = (matches) => {
    if (matches.length === 0) return null;
    return matches
      .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0].file;
  };
  return {
    deb: newest(files.filter((file) => file.endsWith('.deb'))),
    appimage: newest(files.filter((file) => file.endsWith('.AppImage'))),
  };
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/* ───────────────────────────── distro runners ──────────────────────── */

function ubuntuRunScript(artifactName) {
  return `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
echo "[run] ubuntu-22.04 runtime packages"
apt-get update -qq
apt-get install -y -qq --no-install-recommends \\
  libwebkit2gtk-4.1-0 libgtk-3-0 xvfb dbus gnome-keyring iproute2 ca-certificates
dpkg -i "/artifacts/${artifactName}" >/tmp/dpkg.log 2>&1 || { cat /tmp/dpkg.log; apt-get -f install -y -qq; }
useradd -m -u 1000 desktop

NODE_BIN="$(command -v simmetric-node || true)"
if [ -z "\${NODE_BIN}" ]; then
  echo "HARNESS_ERROR embedded interpreter: simmetric-node not on PATH after the .deb install"; exit 9
fi
if [ ! -x "\${NODE_BIN}" ]; then
  echo "HARNESS_ERROR embedded interpreter: \${NODE_BIN} is not executable"; exit 9
fi
APP_BIN=/usr/bin/simmetric-chat
if [ ! -x "\${APP_BIN}" ]; then
  echo "HARNESS_ERROR app binary: \${APP_BIN} missing"; exit 9
fi
HARNESS=${SMOKE_CONTAINER_PATH}
if [ ! -r "\${HARNESS}" ]; then
  echo "HARNESS_ERROR harness: \${HARNESS} missing"; exit 9
fi

write_session() {
  provider="$1"
  cat > "/home/desktop/session-\${provider}.sh" <<EOS
#!/bin/bash
printf '\n' | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1 || true
exec xvfb-run -a \${NODE_BIN} \${HARNESS} --binary \${APP_BIN} --rag-provider \${provider}
EOS
  chmod +x "/home/desktop/session-\${provider}.sh"
}
write_session pgvector
write_session lancedb
chown -R desktop:desktop /home/desktop

run_row() {
  provider="$1"
  echo "ROW_BEGIN \${provider}"
  set +e
  if [ "\${provider}" = "lancedb" ]; then
    unshare -n -- bash -c "ip link set lo up; exec runuser -u desktop -- env HOME=/home/desktop XDG_DATA_HOME=/home/desktop/.local/share dbus-run-session -- bash /home/desktop/session-lancedb.sh"
    rc=$?
  else
    runuser -u desktop -- env HOME=/home/desktop XDG_DATA_HOME=/home/desktop/.local/share \\
      dbus-run-session -- bash /home/desktop/session-pgvector.sh
    rc=$?
  fi
  set -e
  echo "ROW_END \${provider} \${rc}"
  pkill -u desktop -f simmetric-chat >/dev/null 2>&1 || true
  pkill -u desktop -f simmetric-node >/dev/null 2>&1 || true
  pkill -u desktop -f postgres >/dev/null 2>&1 || true
  sleep 2
  return 0
}
run_row pgvector
run_row lancedb
echo "CONTAINER_OK"
`;
}

function fedoraRunScript(artifactName) {
  return `set -euo pipefail
echo "[run] fedora-45 runtime packages"
dnf install -y --setopt=install_weak_deps=False \\
  webkit2gtk4.1 xorg-x11-server-Xvfb dbus dbus-daemon gnome-keyring iproute
dnf install -y --setopt=install_weak_deps=False fuse fuse-libs || true
useradd -m -u 1000 spike
cp "/artifacts/${artifactName}" /home/spike/Simmetric-Chat.AppImage
chmod +x /home/spike/Simmetric-Chat.AppImage
chown spike:spike /home/spike/Simmetric-Chat.AppImage
runuser -u spike -- bash -c 'cd /home/spike && ./Simmetric-Chat.AppImage --appimage-extract >/dev/null 2>&1'

COUNT=$(find /home/spike/squashfs-root -name simmetric-node -type f | wc -l)
if [ "\${COUNT}" -ne 1 ]; then
  echo "HARNESS_ERROR embedded interpreter: expected exactly one simmetric-node under /home/spike/squashfs-root, found \${COUNT}"; exit 9
fi
NODE_BIN=$(find /home/spike/squashfs-root -name simmetric-node -type f | head -n 1)
if [ ! -x "\${NODE_BIN}" ]; then
  echo "HARNESS_ERROR embedded interpreter: \${NODE_BIN} is not executable"; exit 9
fi
HARNESS=${SMOKE_CONTAINER_PATH}
if [ ! -r "\${HARNESS}" ]; then
  echo "HARNESS_ERROR harness: \${HARNESS} missing"; exit 9
fi

write_session() {
  provider="$1"
  cat > "/home/spike/session-\${provider}.sh" <<EOS
#!/bin/bash
printf '\n' | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1 || true
exec xvfb-run -a \${NODE_BIN} \${HARNESS} --binary /home/spike/Simmetric-Chat.AppImage --resource-root /home/spike/squashfs-root/usr/lib --rag-provider \${provider}
EOS
  chmod +x "/home/spike/session-\${provider}.sh"
}
write_session pgvector
write_session lancedb
chown -R spike:spike /home/spike

run_row() {
  provider="$1"
  echo "ROW_BEGIN \${provider}"
  set +e
  if [ "\${provider}" = "lancedb" ]; then
    unshare -n -- bash -c "ip link set lo up; exec runuser -u spike -- env HOME=/home/spike XDG_DATA_HOME=/home/spike/.local/share dbus-run-session -- bash /home/spike/session-lancedb.sh"
    rc=$?
  else
    runuser -u spike -- env HOME=/home/spike XDG_DATA_HOME=/home/spike/.local/share \\
      dbus-run-session -- bash /home/spike/session-pgvector.sh
    rc=$?
  fi
  set -e
  echo "ROW_END \${provider} \${rc}"
  pkill -u spike -f simmetric-chat >/dev/null 2>&1 || true
  pkill -u spike -f simmetric-node >/dev/null 2>&1 || true
  pkill -u spike -f postgres >/dev/null 2>&1 || true
  sleep 2
  return 0
}
run_row pgvector
run_row lancedb
echo "CONTAINER_OK"
`;
}

function runDistro(distro, artifactPath, artifactSha256) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), `simmetric-spike-${distro.id}-`));
  const scriptPath = path.join(temp, 'run.sh');
  const artifactDir = path.dirname(artifactPath);
  const artifactName = path.basename(artifactPath);
  const script = distro.id === 'fedora-45' ? fedoraRunScript(artifactName) : ubuntuRunScript(artifactName);
  fs.writeFileSync(scriptPath, script, { mode: 0o644 });

  console.log(`[matrix] ${distro.id}: ${artifactName} (sha256 ${artifactSha256.slice(0, 12)}…)`);
  const captures = [];
  const args = dockerRunArgs({
    image: distro.image,
    scriptPath: '/run/run.sh',
    caps: ['SYS_ADMIN', 'NET_ADMIN'],
    mounts: [
      `${REPO_ROOT}:/work:ro`,
      `${artifactDir}:/artifacts:ro`,
      `${scriptPath}:/run/run.sh:ro`,
    ],
  });

  // Stream the container output while also keeping it for row parsing: one
  // spawn with pipes would buffer a multi-minute run, so tee through a file.
  const logFile = path.join(temp, 'container.log');
  const fd = fs.openSync(logFile, 'w');
  const result = spawnSync('docker', args, { stdio: ['ignore', fd, fd], timeout: 3_600_000 });
  fs.closeSync(fd);
  const stdout = fs.readFileSync(logFile, 'utf8');
  process.stdout.write(stdout);
  fs.rmSync(temp, { recursive: true, force: true });

  if (result.error) throw result.error;
  if (stdout.includes('HARNESS_ERROR')) {
    const line = stdout.split('\n').find((entry) => entry.includes('HARNESS_ERROR'));
    throw new Error(`${distro.id} harness error: ${line}`);
  }
  if (result.status !== 0 || !stdout.includes('CONTAINER_OK')) {
    throw new Error(`${distro.id} container exited ${result.status} without CONTAINER_OK`);
  }

  const rows = parseRowBlocks(stdout);
  for (const row of rows) {
    captures.push({
      distro: distro.id,
      ragProvider: row.ragProvider,
      artifactSha256,
      exitCode: row.exitCode,
      steps: row.steps,
      result: row.result,
    });
  }
  return captures;
}

/* ───────────────────────────── main matrix ─────────────────────────── */

function runMatrix(opts) {
  assertDocker();
  if (!fs.existsSync(SMOKE_HOST_PATH)) {
    throw new Error(`smoke harness missing at ${SMOKE_HOST_PATH}`);
  }
  if (!fs.existsSync(path.join(REPO_ROOT, 'package.json'))) {
    throw new Error(`REPO_ROOT does not look like the repository: ${REPO_ROOT}`);
  }

  if (opts.build) runBuildContainer();

  const artifacts = findArtifacts(BUNDLE_DIR);
  if (!artifacts.deb) throw new Error(`no .deb under ${BUNDLE_DIR}`);
  if (!artifacts.appimage) throw new Error(`no AppImage under ${BUNDLE_DIR}`);

  const artifactInfo = {
    deb: { name: path.basename(artifacts.deb), size: fs.statSync(artifacts.deb).size, sha256: sha256File(artifacts.deb) },
    appimage: {
      name: path.basename(artifacts.appimage),
      size: fs.statSync(artifacts.appimage).size,
      sha256: sha256File(artifacts.appimage),
    },
  };

  const rows = [];
  for (const distro of DISTROS) {
    const artifactPath = distro.artifact === 'deb' ? artifacts.deb : artifacts.appimage;
    const artifactSha256 = artifactInfo[distro.artifact].sha256;
    rows.push(...runDistro(distro, artifactPath, artifactSha256));
  }

  if (rows.length < 4) {
    throw new Error(`expected four rows (2 distros x 2 vector providers), got ${rows.length}`);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    artifacts: artifactInfo,
    rows,
  };
  validateReport(report);
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);

  console.log(`\n[matrix] report written to ${REPORT}`);
  for (const row of rows) {
    const failed = row.steps.filter((step) => step.result === 'FAIL');
    console.log(
      `  ${row.result} ${row.distro} x ${row.ragProvider}${
        failed.length ? ` (${failed.map((step) => step.name).join(', ')})` : ''
      }`,
    );
  }
  console.log('MATRIX_OK');
  return 0;
}

/* ───────────────────────────── self-test ────────────────────────────── */

function selfTest() {
  let failures = 0;
  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const check = (label, fn) => {
    try {
      fn();
      console.log(`PASS ${label}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${label}: ${error.message}`);
    }
  };

  check('repo-root-derivation', () => {
    assert(REPO_ROOT !== path.join(REPO_ROOT, 'scripts'), 'REPO_ROOT is <repo>/scripts');
    assert(fs.existsSync(path.join(REPO_ROOT, 'package.json')), 'REPO_ROOT has no package.json');
    assert(BUNDLE_DIR === path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'bundle'), 'BUNDLE_DIR wrong');
    assert(REPORT === path.join(REPO_ROOT, 'src-tauri', 'target', 'spike-report.json'), 'REPORT wrong');
  });

  check('harness-container-path', () => {
    assert(SMOKE_CONTAINER_PATH === '/work/scripts/tauri/smoke-desktop.cjs', 'container path wrong');
    assert(SMOKE_HOST_PATH.startsWith(REPO_ROOT + path.sep), 'host harness outside the repo');
    assert(!SMOKE_CONTAINER_PATH.startsWith('/home'), 'container path leaked the host root');
  });

  check('decision-gate', () => {
    const pass = (distro, ragProvider) => ({ distro, ragProvider, result: 'PASS' });
    const four = [
      pass('ubuntu-22.04', 'pgvector'),
      pass('ubuntu-22.04', 'lancedb'),
      pass('fedora-45', 'pgvector'),
      pass('fedora-45', 'lancedb'),
    ];
    assert(evaluateDecision(four.slice(0, 3), true).decision === 'NO-GO', 'three rows accepted');
    assert(
      evaluateDecision([...four.slice(0, 3), { ...four[3], result: 'FAIL' }], true).decision === 'NO-GO',
      'machine FAIL erased by a manual GO',
    );
    assert(evaluateDecision(four, false).decision === 'NO-GO', 'manual unconfirmed accepted as GO');
    assert(evaluateDecision(four, true).decision === 'GO', 'four PASS rows + manual rejected');
  });

  check('report-shape', () => {
    validateReport({
      generatedAt: '2026-12-08T00:00:00.000Z',
      rows: [{ distro: 'ubuntu-22.04', ragProvider: 'pgvector', steps: [], result: 'PASS' }],
    });
    let threw = false;
    try {
      validateReport({ generatedAt: 'x', rows: [{ distro: 'ubuntu-22.04', steps: [] }] });
    } catch {
      threw = true;
    }
    assert(threw, 'row without ragProvider accepted');
  });

  check('row-block-parser', () => {
    const stdout = [
      'ROW_BEGIN pgvector',
      'PASS preflight',
      'FAIL rag-search: 0 hits',
      'ROW_END pgvector 1',
      'ROW_BEGIN lancedb',
      'PASS preflight',
      'SMOKE_OK',
      'ROW_END lancedb 0',
    ].join('\n');
    const rows = parseRowBlocks(stdout);
    assert(rows.length === 2, `expected 2 rows, got ${rows.length}`);
    assert(rows[0].ragProvider === 'pgvector' && rows[0].result === 'FAIL', 'pgvector row wrong');
    assert(rows[1].result === 'PASS' && rows[1].steps.length === 1, 'lancedb row wrong');
  });

  check('interpreter-absent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-matrix-selftest-'));
    const resolved = resolveInterpreter([path.join(root, 'missing')], root);
    assert(!resolved.ok && /not found/.test(resolved.error), 'absent interpreter not named');
    fs.rmSync(root, { recursive: true, force: true });
  });

  check('interpreter-not-executable', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-matrix-selftest-'));
    const file = path.join(root, 'simmetric-node');
    fs.writeFileSync(file, '');
    fs.chmodSync(file, 0o644);
    const resolved = resolveInterpreter([file], root);
    assert(!resolved.ok && /not executable/.test(resolved.error), 'non-executable interpreter accepted');
    fs.rmSync(root, { recursive: true, force: true });
  });

  check('interpreter-multiple', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-matrix-selftest-'));
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    fs.writeFileSync(a, '');
    fs.writeFileSync(b, '');
    fs.chmodSync(a, 0o755);
    fs.chmodSync(b, 0o755);
    const resolved = resolveInterpreter([a, b], root);
    assert(!resolved.ok && /exactly one/.test(resolved.error), 'duplicate interpreter accepted');
    fs.rmSync(root, { recursive: true, force: true });
  });

  check('interpreter-executable', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-matrix-selftest-'));
    const file = path.join(root, 'simmetric-node');
    fs.writeFileSync(file, '');
    fs.chmodSync(file, 0o755);
    const resolved = resolveInterpreter([file], root);
    assert(resolved.ok && resolved.path === file, 'valid interpreter rejected');
    fs.rmSync(root, { recursive: true, force: true });
  });

  if (failures > 0) return 1;
  console.log('\nspike-matrix self-test: OK');
  return 0;
}

/* ───────────────────────────── entrypoint ───────────────────────────── */

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(opts.error);
    return 2;
  }
  if (opts.selfTest) return selfTest();
  try {
    return runMatrix(opts);
  } catch (error) {
    console.error(`[matrix] ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

module.exports = {
  main,
  parseArgs,
  parseSmokeSteps,
  parseRowBlocks,
  validateReport,
  evaluateDecision,
  resolveInterpreter,
  findArtifacts,
  sha256File,
  selfTest,
  REPO_ROOT,
  BUNDLE_DIR,
  REPORT,
  SMOKE_HOST_PATH,
  SMOKE_CONTAINER_PATH,
};

if (require.main === module) {
  process.exit(main());
}
