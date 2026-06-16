#!/usr/bin/env bash
#
# Player single-writer invariants — structural drift guard (PR-1).
#
# Fails the build if the playback architecture's structural boundaries are
# violated. These are the invariants that made the loop-class bugs impossible;
# enforcing them by machine (not memory) is what keeps the architecture honest.
#
#   1. Only the controller (and its test fakes) may touch audio elements:
#      no `.play(` / `.pause(` / `.src =` anywhere in src/ outside
#      controller.ts / fakes.ts.
#   2. Exactly one circuit breaker remains (one `>= RUNAWAY_MAX` conditional).
#   3. Player.svelte is presentational: no `<audio` tags and no
#      `navigator.mediaSession` access.
#
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
fail=0

# ── 1. Element ownership ─────────────────────────────────────────────────────
elem_hits="$(
  grep -rnE '\.play\(|\.pause\(|\.src[[:space:]]*=' src \
    --include='*.ts' --include='*.svelte' \
    | grep -vE 'src/lib/player/controller\.ts|src/lib/player/fakes\.ts' \
    || true
)"
if [ -n "$elem_hits" ]; then
  echo "INVARIANT VIOLATION: audio element ops outside controller.ts/fakes.ts:"
  echo "$elem_hits"
  fail=1
fi

# ── 2. Single circuit breaker ────────────────────────────────────────────────
breaker_count="$(grep -rnE '>=[[:space:]]*RUNAWAY_MAX' src --include='*.ts' | wc -l | tr -d ' ')"
if [ "$breaker_count" != "1" ]; then
  echo "INVARIANT VIOLATION: expected exactly one circuit breaker (>= RUNAWAY_MAX), found $breaker_count"
  fail=1
fi

# ── 3. Presentational Player.svelte ──────────────────────────────────────────
if grep -qE '<audio' src/lib/player/Player.svelte; then
  echo "INVARIANT VIOLATION: Player.svelte contains an <audio> tag"
  fail=1
fi
if grep -qE 'navigator\.mediaSession' src/lib/player/Player.svelte; then
  echo "INVARIANT VIOLATION: Player.svelte accesses navigator.mediaSession"
  fail=1
fi

if [ "$fail" = "0" ]; then
  echo "player invariants OK"
fi
exit "$fail"
