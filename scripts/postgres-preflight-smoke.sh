#!/usr/bin/env bash
# Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
# SPDX-License-Identifier: AGPL-3.0-or-later

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="pgvector/pgvector:0.8.7-pg19"
VOL="simmetric-pg16-smoke-$$"
TMP_DIR="$(mktemp -d)"
OVERRIDE="$TMP_DIR/postgres-preflight.override.yaml"
RENDERED="$TMP_DIR/postgres-preflight.rendered.json"
OUTPUT="$TMP_DIR/postgres-preflight.output.log"

cleanup() {
  rc=$?
  docker volume rm "$VOL" >/dev/null 2>&1 || true
  rm -rf -- "$TMP_DIR"
  exit "$rc"
}
trap cleanup EXIT

export SMOKE_VOLUME="$VOL"

docker volume create "$VOL" >/dev/null
docker run --rm \
  -v "$VOL":/var/lib/postgresql \
  "$IMAGE" \
  sh -c 'mkdir -p /var/lib/postgresql/data && printf 16 > /var/lib/postgresql/data/PG_VERSION'

printf '%s\n' \
  'services:' \
  '  postgres:' \
  '    volumes: !override' \
  '      - ${SMOKE_VOLUME}:/var/lib/postgresql' \
  '' \
  'volumes:' \
  "  $VOL:" \
  '    external: true' \
  > "$OVERRIDE"

COMPOSE=(
  docker compose
  --env-file "$ROOT/scripts/coolify-template.fixture.env"
  -f "$ROOT/templates/compose/simmetric-chat.yaml"
  -f "$OVERRIDE"
)

"${COMPOSE[@]}" config --format json > "$RENDERED"
node -e '
  const fs = require("node:fs");
  const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const mounts = config.services?.postgres?.volumes;
  if (!Array.isArray(mounts)) process.exit(1);
  const target = "/var/lib/postgresql";
  const effective = mounts.filter((mount) => mount.target === target);
  if (effective.length !== 1 || effective[0].source !== process.env.SMOKE_VOLUME) {
    process.exit(1);
  }
' "$RENDERED"

set +e
"${COMPOSE[@]}" run --rm --no-deps postgres > "$OUTPUT" 2>&1
status=$?
set -e

if [ "$status" -eq 0 ]; then
  printf 'Expected the synthetic PostgreSQL 16 data directory to be rejected.\n' >&2
  printf '%s\n' '--- captured postgres output ---' >&2
  command cat "$OUTPUT" >&2
  exit 1
fi

for token in PG_VERSION "PostgreSQL 19" docs/MIGRATION_SAFETY.md; do
  if ! grep -Fq "$token" "$OUTPUT"; then
    printf 'Missing required preflight message token: %s\n' "$token" >&2
    printf '%s\n' '--- captured postgres output ---' >&2
    command cat "$OUTPUT" >&2
    exit 1
  fi
done

printf 'PG16_PREFLIGHT_REJECTED_OK\n'
