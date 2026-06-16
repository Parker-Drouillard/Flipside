#!/usr/bin/env bash
#
# Zero-downtime (blue-green) auto-deploy of the latest *tagged release*.
#
# Runs from a systemd timer on the host (see deploy/). On a new vX.Y.Z tag it:
#   1. builds + starts the IDLE colour (companion-blue/green) on the new code,
#   2. waits for that colour's /healthz (server up + DB migrated),
#   3. rewrites Caddy's active-upstream snippet and `caddy reload`s onto it
#      (a graceful reload — requests already in flight on the old colour, like an
#      audio stream, keep being served),
#   4. DRAINS the old colour: waits until /healthz reports zero in-flight streams,
#   5. stops the old colour.
# So a deploy never pauses anyone's music. Idempotent (no-op when already on the
# latest tag) and flock-guarded so runs never overlap.
#
# The whole body is in main() so the file is fully parsed before it runs — the
# `git checkout` mid-run swaps this very file, and a parsed function is immune.
#
# Env:
#   REPO_DIR        repo clone on the host       (default /opt/flipside)
#   HEALTH_TIMEOUT  secs to wait for new /healthz (default 120)
#   DRAIN_TIMEOUT   secs to wait for old to drain (default 900)
set -euo pipefail

main() {
  local REPO_DIR="${REPO_DIR:-/opt/flipside}"
  local HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
  local DRAIN_TIMEOUT="${DRAIN_TIMEOUT:-900}"

  # Single-instance guard.
  exec 9>"/tmp/flipside-autodeploy.lock"
  flock -n 9 || { echo "[auto-deploy] another run holds the lock; skipping"; exit 0; }

  cd "$REPO_DIR"
  git fetch --tags --prune --quiet origin

  local LATEST_TAG CURRENT
  LATEST_TAG="$(git tag -l 'v[0-9]*.[0-9]*.[0-9]*' | sort -V | tail -n1)"
  if [ -z "$LATEST_TAG" ]; then
    echo "[auto-deploy] no release tags found; nothing to deploy"; exit 0
  fi
  CURRENT="$(git describe --tags --exact-match 2>/dev/null || echo none)"
  if [ "$CURRENT" = "$LATEST_TAG" ]; then
    echo "[auto-deploy] already on $LATEST_TAG"; exit 0
  fi

  local ACTIVE TARGET
  ACTIVE="$(active_color)"
  if [ "$ACTIVE" = "blue" ]; then TARGET="green"; else TARGET="blue"; fi
  echo "[auto-deploy] deploying $LATEST_TAG (was $CURRENT); active=$ACTIVE target=$TARGET"

  git checkout --quiet --force "$LATEST_TAG"

  # Build + start the idle colour on the new code (the active colour is untouched).
  docker compose up -d --build "companion-$TARGET"

  if ! wait_healthy "$TARGET" "$HEALTH_TIMEOUT"; then
    echo "[auto-deploy] ERROR: companion-$TARGET unhealthy after ${HEALTH_TIMEOUT}s; aborting (active=$ACTIVE unchanged)"
    docker compose stop "companion-$TARGET" || true
    exit 1
  fi

  # Cut traffic over (graceful reload keeps in-flight streams on the old colour alive).
  docker compose exec -T caddy sh -c \
    "echo 'reverse_proxy companion-$TARGET:3000' > /etc/caddy/active/upstream.caddy && caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile"
  echo "[auto-deploy] traffic now on companion-$TARGET; draining companion-$ACTIVE"

  # Drain the old colour to zero active streams, then stop it.
  local deadline n
  deadline=$(( SECONDS + DRAIN_TIMEOUT ))
  while [ "$SECONDS" -lt "$deadline" ]; do
    n="$(stream_count "$ACTIVE")"
    [ "$n" = "0" ] && break
    echo "[auto-deploy] companion-$ACTIVE still streaming ($n); waiting…"
    sleep 5
  done
  docker compose stop "companion-$ACTIVE"
  echo "[auto-deploy] deployed $LATEST_TAG; active=companion-$TARGET (stopped companion-$ACTIVE)"
}

# Active colour from Caddy's snippet (default blue if caddy/file unavailable).
active_color() {
  local s
  s="$(docker compose exec -T caddy cat /etc/caddy/active/upstream.caddy 2>/dev/null || true)"
  case "$s" in
    *companion-green*) echo green ;;
    *) echo blue ;;
  esac
}

# 0 when companion-$1 /healthz is OK (server up + DB migrated), else non-zero.
wait_healthy() {
  local color="$1" timeout="$2" deadline
  deadline=$(( SECONDS + timeout ))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if docker compose exec -T "companion-$color" \
        node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# In-flight stream count reported by companion-$1 /healthz (0 on any error).
stream_count() {
  docker compose exec -T "companion-$1" \
    node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>r.json()).then(j=>process.stdout.write(String(j.streams||0))).catch(()=>process.stdout.write('0'))" 2>/dev/null || echo 0
}

main "$@"
