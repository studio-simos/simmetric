#!/bin/sh
# Frontend image boot for the supervised nginx program (Phase 242).
#
# The upload wall follows the SAME MAX_UPLOAD_SIZE_MB key the server and the
# collector read via env_file. MAX_UPLOAD_SIZE_MB is the documented single key;
# NGINX_MAX_UPLOAD_SIZE is its nginx-side (unit-bearing) form. Precedence:
#   MAX_UPLOAD_SIZE_MB (root .env via env_file)  >  image ENV (100m fallback)
#
# Rendering the template here (not in the Dockerfile) keeps the image free of a
# build-time value: a re-sized wall needs a container restart, not a rebuild.
# APP_BASE_PATH is the runtime twin of the VITE_BASE_PATH build arg (the image
# exports `ENV APP_BASE_PATH=$VITE_BASE_PATH`); it renders the base-aware
# `location ${APP_BASE_PATH}sw.js` rule and its Service-Worker-Allowed header.
# The explicit variable list is load-bearing — a bare `envsubst` would also
# erase $host, $request_uri, $scheme and every other nginx variable.
set -e

if [ -n "${MAX_UPLOAD_SIZE_MB:-}" ]; then
  NGINX_MAX_UPLOAD_SIZE="${MAX_UPLOAD_SIZE_MB}m"
  export NGINX_MAX_UPLOAD_SIZE
fi

# ── Temp-dir writability guard ────────────────────────────────────────────
# nginx's BUILD-TIME gate (`RUN nginx -t` in Dockerfile.frontend) runs as ROOT
# and re-chowns every registered `*_temp_path` directory to the compiled-in
# `nginx` user, leaving the group and mode untouched (measured: node:node →
# nginx:node 0755). The runtime process is uid/gid 1000, so a stale image
# leaves those dirs non-writable and every response that spools to disk — the
# 1.5 MB WASM asset, uploads above the body buffer — is truncated with
#   open() ".../proxy/000000000N" failed (13: Permission denied)
#   while reading upstream
# The Dockerfile re-chowns after the gate; this guard re-checks the invariant
# at start so an image that still carries the stale ownership self-heals
# instead of silently serving truncated 200s.
NGINX_TMP_ROOT=/tmp/nginx-tmp
mkdir -p "$NGINX_TMP_ROOT" 2>/dev/null || true
for name in client_body proxy fastcgi uwsgi scgi; do
  dir="$NGINX_TMP_ROOT/$name"
  mkdir -p "$dir" 2>/dev/null || true

  if ( : > "$dir/.write-probe" ) 2>/dev/null; then
    rm -f "$dir/.write-probe"
    continue
  fi

  # The parent is ours (the image chowns /tmp/nginx-tmp to node), so a stale
  # subtree is removable even when its owner is another uid.
  rm -rf "$dir" 2>/dev/null || true
  mkdir -p "$dir" 2>/dev/null || true

  if ( : > "$dir/.write-probe" ) 2>/dev/null; then
    rm -f "$dir/.write-probe"
    echo "nginx-boot: repaired unwritable nginx temp dir $dir" >&2
  else
    echo "nginx-boot: WARNING $dir is not writable by uid $(id -u);" \
         "proxied responses above the buffer size and large uploads will fail" \
         "with EACCES" >&2
  fi
done

# WR-02: the template concatenates the token directly with "sw.js", so a base
# path without a trailing slash (e.g. VITE_BASE_PATH=/next) would render
# "location /nextsw.js". Normalize exactly once, here.
APP_BASE_PATH="${APP_BASE_PATH:-/}"
case "$APP_BASE_PATH" in
  */) ;;
  *) APP_BASE_PATH="$APP_BASE_PATH/" ;;
esac
export APP_BASE_PATH

envsubst '$NGINX_MAX_UPLOAD_SIZE $APP_BASE_PATH' \
  < /etc/nginx/templates/default.conf.template \
  > /etc/nginx/http.d/default.conf

exec /usr/sbin/nginx -e stderr -g 'daemon off;'
