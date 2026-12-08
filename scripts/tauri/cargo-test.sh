#!/usr/bin/env bash
# Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
# SPDX-License-Identifier: AGPL-3.0-or-later
# This file is part of the Simmetric Chat community build.
# See LICENSE and NOTICE at the repository root for full terms.
#
# Run the src-tauri unit tests in a cached image carrying the Rust toolchain
# and the WebKitGTK 4.1 dev packages this Fedora host lacks
# (webkit2gtk4.1-devel). The image is built only when absent; the cargo
# registry and target directory are named volumes so repeated runs stay inside
# the phase's 1200 s feedback budget.
#
# The only file the container writes into the bind mount is
# src-tauri/Cargo.lock, generated once and committed deliberately (the license
# gate and reproducible builds need it).

set -euo pipefail

IMAGE="simmetric-tauri-test:1.100"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "Building test image $IMAGE (first run; Rust + WebKitGTK 4.1 dev)..."
  docker build -t "$IMAGE" - <<'DOCKERFILE'
FROM rust:1.100-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev \
    libayatana-appindicator3-dev libxdo-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
DOCKERFILE
fi

echo "Using test image: $IMAGE"
exec docker run --rm \
  -v "$ROOT":/src \
  -v simmetric-cargo-registry:/usr/local/cargo/registry \
  -v simmetric-tauri-target:/src/src-tauri/target \
  -w /src "$IMAGE" \
  cargo test --manifest-path src-tauri/Cargo.toml "$@"
