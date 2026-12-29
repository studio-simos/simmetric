#!/usr/bin/env bash
# Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
# SPDX-License-Identifier: AGPL-3.0-or-later
# This file is part of the Simmetric Chat community build.
# See LICENSE and NOTICE at the repository root for full terms.
#
# Build the macOS `.app` + `.dmg` through `pnpm tauri build`, retrying only
# the create-dmg `hdiutil detach: timeout for DiskArbitration expired` flake.
# Tauri's bundle_dmg.sh mounts a temporary read-write image to assemble the
# dmg and detaches it afterwards; on GitHub's macOS runners DiskArbitration
# occasionally times out and leaves the image attached. The `.app` is already
# built by the time that happens, so a retry reuses the cargo artifacts and
# re-runs the bundling pass. Any other failure exits immediately with the
# original status.
#
# Invoked from ci.yml and release.yml. The signing environment (APPLE_*) is
# inherited untouched.
#
# Env:
#   MACOS_DMG_MAX_ATTEMPTS  total attempts (default 3)
#   MACOS_DMG_RETRY_DELAY   seconds between attempts (default 10)

set -euo pipefail

MAX_ATTEMPTS="${MACOS_DMG_MAX_ATTEMPTS:-3}"
RETRY_DELAY="${MACOS_DMG_RETRY_DELAY:-10}"
LOG="$(mktemp "${TMPDIR:-/tmp}/tauri-build-macos.XXXXXX")"
trap 'rm -f "$LOG"' EXIT

detach_stale_images() {
  # bundle_dmg.sh mounts its read-write staging image under /Volumes/<app>
  # (and some older create-dmg builds under /Volumes/dmg.*); a timed-out
  # detach leaves it attached and poisons the next bundling pass.
  local vol
  for vol in "/Volumes/Simmetric Chat"* /Volumes/dmg.*; do
    [ -d "$vol" ] || continue
    echo "[build-macos-dmg] detaching stale staging volume: $vol"
    hdiutil detach -force "$vol" >/dev/null 2>&1 || true
  done
  # Backing images that lost their /Volumes entry: detach any image whose
  # file is a temporary .dmg or one inside the bundle/dmg directory.
  local devices dev
  devices="$(
    hdiutil info 2>/dev/null | awk -v tmp="${TMPDIR:-/tmp}" '
      /^image-path/ { path = $3; next }
      /^\/dev\/disk/ && path != "" {
        if (path ~ /\.dmg$/ && (index(path, tmp) == 1 || path ~ /bundle\/dmg\//)) {
          print $1
        }
        path = ""
      }
    '
  )" || true
  for dev in $devices; do
    echo "[build-macos-dmg] detaching stale device: $dev"
    hdiutil detach -force "$dev" >/dev/null 2>&1 || true
  done
}

attempt=1
while :; do
  echo "[build-macos-dmg] attempt $attempt/$MAX_ATTEMPTS: pnpm tauri build --bundles dmg,app"
  set +e
  pnpm tauri build --config '{"build":{"beforeBuildCommand":"true"}}' --bundles dmg,app "$@" 2>&1 | tee "$LOG"
  status="${PIPESTATUS[0]}"
  set -e
  if [ "$status" -eq 0 ]; then
    exit 0
  fi
  if [ "$attempt" -ge "$MAX_ATTEMPTS" ] || ! grep -qE 'hdiutil: detach: timeout|drive not detached' "$LOG"; then
    echo "[build-macos-dmg] bundling failed (exit $status, attempt $attempt/$MAX_ATTEMPTS); not retrying" >&2
    exit "$status"
  fi
  echo "[build-macos-dmg] transient hdiutil detach failure (attempt $attempt/$MAX_ATTEMPTS); cleaning up and retrying in ${RETRY_DELAY}s"
  detach_stale_images
  sleep "$RETRY_DELAY"
  attempt=$((attempt + 1))
done
