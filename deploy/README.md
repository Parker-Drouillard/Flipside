# Auto-deploy (host setup)

A systemd timer on the host checks the Git remote every few minutes and, when a
**new release tag** appears, performs a **zero-downtime blue-green deploy**. You
ship a release by pushing a tag — the server does the rest, without pausing
anyone's music.

## One-time install (on the host, as root)

Assuming the repo is cloned at `/opt/flipside`:

```bash
cd /opt/flipside

# Link the unit files (so `git pull` keeps them current), then enable the timer.
ln -sf "$PWD/deploy/flipside-autodeploy.service" /etc/systemd/system/flipside-autodeploy.service
ln -sf "$PWD/deploy/flipside-autodeploy.timer"   /etc/systemd/system/flipside-autodeploy.timer
systemctl daemon-reload
systemctl enable --now flipside-autodeploy.timer
```

If your clone is elsewhere, edit `Environment=REPO_DIR=...` and the `ExecStart`
path in `deploy/flipside-autodeploy.service` first.

Check it:

```bash
systemctl list-timers flipside-autodeploy.timer   # next run
systemctl start flipside-autodeploy.service       # run once now
journalctl -u flipside-autodeploy.service -n 50   # logs
```

## How it works (blue-green, zero-downtime)

There are two interchangeable companion instances, **`companion-blue`** and
**`companion-green`**, sharing one DB volume. Caddy proxies to whichever is
**active**, chosen by the snippet `/etc/caddy/active/upstream.caddy` (on the
`caddy_active` volume). Only the active colour runs in steady state.

`scripts/auto-deploy.sh` on a new `vX.Y.Z` tag:
1. `git fetch --tags`; find the highest tag; no-op if already on it.
2. determine the active colour (from Caddy's snippet); the **idle** colour is the target.
3. `git checkout <tag>` then `docker compose up -d --build companion-<target>` —
   builds the new code on the idle colour; the active colour is untouched and keeps serving.
4. wait for the target's **`/healthz`** (200 only once the server is up **and** the DB
   is migrated).
5. rewrite the snippet to the target and **`caddy reload`** — a *graceful* reload, so
   any request already in flight on the old colour (e.g. an audio stream) finishes
   uninterrupted while new requests go to the new colour.
6. **drain**: poll the old colour's `/healthz` until it reports **zero in-flight
   streams** (up to `DRAIN_TIMEOUT`, default 15 min), then `docker compose stop` it.

Idempotent, flock-guarded, and the whole body runs inside a `main()` function so the
mid-run `git checkout` (which replaces the script file) can't corrupt the running run.
If the target never becomes healthy the script aborts and leaves the active colour
unchanged — a failed deploy never takes the site down.

**Migrations must stay additive** (new tables / `ADD COLUMN IF NOT EXISTS`) so the old
and new colours can run against the shared DB during the cut-over. SQLite is in WAL mode
with a `busy_timeout`, which is what makes two instances on one DB file safe.

## First-time cut-over to blue-green — do this ONCE (v0.4.0)

The topology changed (`companion` → `companion-blue`/`companion-green`), so the **old**
timer/script can't perform this one deploy: it would run `docker compose up -d --build
companion`, and that service no longer exists. So the very first blue-green deploy is a
**manual, one-time step** (briefly disruptive — the only disruptive deploy left). Every
deploy *after* this is zero-downtime via the timer.

On the host, as root, after the `v0.4.0` tag exists:

```bash
cd /opt/flipside
git fetch --tags && git checkout --force v0.4.0

# Bring up blue on the new code (seeds Caddy's active snippet to blue on first boot).
docker compose up -d --build companion-blue caddy
#   …add --profile tunnel and/or --profile bundled to match your running stack, e.g.
#   docker compose --profile tunnel up -d --build companion-blue caddy cloudflared

# Wait until blue is healthy:
docker compose exec -T companion-blue node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>console.log(r.status)).catch(e=>console.log('err',e))"

# Remove the now-orphaned single 'companion' container from the old topology:
docker rm -f "$(docker ps -aqf name=companion-1)" 2>/dev/null || true
docker compose ps   # expect: caddy + companion-blue (healthy)
```

From here, pushing `v0.4.1`+ deploys with zero downtime automatically.

## Cutting a release

```bash
# 1. bump the version + note changes
#    - edit "version" in package.json (semver)
#    - add a section to CHANGELOG.md
git commit -am "release: v0.2.0"
git push origin main

# 2. tag it and push the tag
git tag v0.2.0
git push origin v0.2.0
```

Within ~5 minutes the host deploys `v0.2.0`. The version shows in the account
menu and links to the rendered CHANGELOG at `/releases`.

> To trigger a deploy immediately instead of waiting for the timer, run it once:
> `systemctl start flipside-autodeploy.service` (then watch
> `journalctl -u flipside-autodeploy.service -f`). It performs the same
> zero-downtime blue-green cut-over. The timer will also move the checkout to the
> newest tag on its next run.
