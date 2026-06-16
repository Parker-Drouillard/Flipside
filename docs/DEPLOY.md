# Deploying to your server

How to get this repo onto the server and run the stack. The model is
**git-based deploys**: the server pulls from your git host (Forgejo, GitHub, …) with a
read-only deploy key, and each release is `git pull` + `docker compose up -d --build`.

There are **two starting points** — pick yours:

- **A. You already run Navidrome** (the common case): the companion points at your
  existing instance. Nothing about your current setup changes; your library, users,
  play counts, and ratings stay where they are.
- **B. Fresh install**: Compose also runs a bundled, version-pinned Navidrome.

## 1. One-time: give the server read access to the repo (Forgejo deploy key)

On the **server**, generate a dedicated SSH key for deployments:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/forgejo_deploy -N "" -C "music-server-deploy"
cat ~/.ssh/forgejo_deploy.pub
```

In **Forgejo**: repository → **Settings → Deploy Keys → Add Deploy Key**, paste the
public key, leave **write access disabled** (the server only pulls). Two traps:

- The key must go in the **repository's** Deploy Keys, not your user account's SSH keys.
- Forgejo rejects (or silently dedupes) a public key that is already registered anywhere
  else on the instance — if this key was ever added to a user account or another repo,
  generate a fresh one for this purpose.

Tell SSH to use that key — add to `~/.ssh/config` on the server (as the SAME user that
will run `git clone`):

```
Host git.example.com              # ← your Forgejo hostname, exactly as used in the clone URL
    User forgejo                  # ← the SSH user of YOUR Forgejo install (often git or forgejo —
                                  #    it's the user shown in the repo's SSH clone URL)
    Port 2222                     # ← only if your Forgejo serves SSH on a non-standard port
    IdentityFile ~/.ssh/forgejo_deploy
    IdentitiesOnly yes
```

`chmod 600 ~/.ssh/forgejo_deploy ~/.ssh/config`, then verify:

```bash
ssh -T git.example.com
```

A successful deploy key greets you with an "authenticated" message. If you get
`Permission denied (publickey)`: rerun with `-v` and check for an
`Offering public key: .../forgejo_deploy` line — if it is missing, the `Host` line
doesn't match the hostname you're connecting to; if the key IS offered and still
denied, Forgejo doesn't have that exact public key on this repo.

**Tailscale-only git hosts:** if your Forgejo hostname is a public CNAME pointing at a
`*.ts.net` (Tailscale) name, public DNS cannot finish the resolution and tailnet
split-DNS does not chase CNAME targets. Verify with `getent hosts git.example.com`;
if it returns nothing, either pin it (`echo "<tailnet-ip> git.example.com" | sudo tee -a /etc/hosts`)
or replace the CNAME with a direct A record to the tailnet IP.

**Where to clone:** anywhere stable — your home directory is fine. Note that Docker
Compose derives volume names from the directory name (`<dirname>_companion_data`), so
renaming or moving the directory later makes a fresh `up` create new, empty volumes.
Pick the location once.

## 2A. First deployment — existing Navidrome (recommended if you have one)

**Run this stack on the same machine as Navidrome.** The companion needs direct
filesystem access to the music tree (it writes uploads and shared-pool copies that
Navidrome must then see), so the normal setup is one host running both — the
`NAVIDROME_URL=http://host.docker.internal:4533` below is the companion *container*
reaching the Navidrome on its own host, not another machine. (A second machine works
only if both share the music tree over NFS or similar — not recommended.)

Prereqs: a Navidrome **username + password** to pair with (your normal account is
fine — the Subsonic API doesn't work with one-off tokens, it needs the account
password).

```bash
git clone git@forgejo.example.com:<owner>/flipside.git
cd flipside
cp .env.example .env
```

Edit `.env`:

| Var | Value |
|---|---|
| `SECRET_KEY` | `openssl rand -hex 32` — back this up; it encrypts paired credentials |
| `ORIGIN` | the EXACT url browsers/phones will use, e.g. `http://192.168.1.50` (wrong = login fails CSRF) |
| `NAVIDROME_URL` | where the **companion container** reaches Navidrome: `http://host.docker.internal:4533` if Navidrome runs on the same host; otherwise `http://<navidrome-host>:4533` |
| `MUSIC_PATH` | **required** — absolute host path of the music tree that Navidrome already serves, e.g. `/srv/music`. The companion mounts it read-write to write uploads and user folders. |
| `ND_ADMIN_USER` | username of an admin account in your existing Navidrome. Used ONLY by the companion for provisioning new users and triggering library scans. |
| `ND_ADMIN_PASS` | password for the above account. |
| `ND_MUSIC_ROOT` | path to the music tree **as Navidrome sees it** (i.e. what it was configured to scan). If Navidrome runs on the host scanning `/srv/music`, and the companion mounts that at `/music`, then `ND_MUSIC_ROOT=/srv/music`. When both use the same Docker volume the default `/music` is correct and you can omit this. |
| `ND_SUBSONIC_DEFAULTREPORTREALPATH` | Your existing Navidrome must have `ND_SUBSONIC_DEFAULTREPORTREALPATH=true` set (or `Subsonic.DefaultReportRealPath = true` in `navidrome.toml`) and be restarted. **Required for share/claim** — without it the Subsonic API returns fake tag-derived paths instead of real file paths. |

> Note: the flag only affects player records created AFTER it is set. If the companion already talked to Navidrome, enable "Report Real Path" on (or delete) the `flipside` entries under Navidrome Settings → Players.

> **Tailnet / VPN phase (HTTP origin):** if your `ORIGIN` is an `http://` address (LAN IP
> or Tailscale name) you must also add `ALLOW_HTTP_ORIGIN=true` to `.env` so the server
> starts without the HTTPS boot gate. Remove this variable before going public (see §7).

Then:

```bash
docker compose up -d --build          # starts caddy + companion only (no bundled navidrome)
```

**Create your admin account — the setup wizard:**

Open `http://<server>` (your `ORIGIN`) in a browser. The first visit automatically
redirects to `/setup`, where you enter a username and password. The wizard pairs your
account with the Navidrome admin credentials from `.env` and logs you straight in.

> **Headless alternative** (no browser available): use the script instead of the wizard:
> ```bash
> docker compose exec \
>   -e ADMIN_USER=<login-you-want> -e ADMIN_PASS=<password-you-want> \
>   -e NAV_USER=<existing-navidrome-user> -e NAV_PASS=<its-password> \
>   companion node scripts/create-admin.js
> ```

**Port conflict note:** Caddy publishes port 80. If your existing Navidrome (or anything
else) already serves port 80 on this host, change the mapping in `docker-compose.yml`
(e.g. `"8080:80"`) and put `:8080` in `ORIGIN`.

## 2B. First deployment — fresh install (bundled Navidrome)

```bash
git clone git@forgejo.example.com:<owner>/flipside.git
cd flipside
cp .env.example .env
# Fill in: SECRET_KEY, ORIGIN (as above), MUSIC_PATH=/absolute/path/to/music
# ND_ADMIN_USER / ND_ADMIN_PASS: set these AFTER you create the Navidrome admin below.
# Leave NAVIDROME_URL and ND_MUSIC_ROOT unset (both default correctly for bundled mode).

docker compose --profile bundled up -d --build
```

Create the bundled Navidrome's admin account (first boot only). It binds to loopback
only (`127.0.0.1:4533`), so reach it through an SSH tunnel from your workstation:

```bash
ssh -L 4533:localhost:4533 <user>@<server-ip>
# open http://localhost:4533 and create the Navidrome admin
```

**Create your admin account — the setup wizard:**

Fill in `ND_ADMIN_USER` and `ND_ADMIN_PASS` in `.env` with the Navidrome account you just
created, then open `http://<server>` (your `ORIGIN`) in a browser. The first visit
automatically redirects to `/setup`, where you create the companion admin account. The
wizard verifies Navidrome connectivity with the env admin credentials, creates the admin,
and logs you in.

> **Headless alternative** (no browser available):
> ```bash
> docker compose exec \
>   -e ADMIN_USER=<login-you-want> -e ADMIN_PASS=<password-you-want> \
>   -e NAV_USER=<navidrome-admin-user> -e NAV_PASS=<its-password> \
>   companion node scripts/create-admin.js
> ```

## 3. Verify

- `curl -s -o /dev/null -w '%{http_code}\n' http://localhost/login` → `200`
- From your phone (on the VPN): open `http://<server-ip>/` (your `ORIGIN`), sign in,
  play a track, lock the phone, check lock-screen controls.
- Full phone checklist: Task 17 in `docs/design/plans/2026-06-10-phase1-pwa-player.md`.
- After a new user signs up via an invite link: `ls /path/to/music/users/<username>/` exists
  on the host, and the user logs in and sees only their personal library and the Shared pool.

## 4. Multi-user

> **Real-path mode required for share/claim:** the companion translates Navidrome absolute
> paths back to tree-relative paths when moving files between the shared pool and personal
> libraries. This requires Navidrome to report real paths via the Subsonic API. Set
> `ND_SUBSONIC_DEFAULTREPORTREALPATH=true` (env) or `Subsonic.DefaultReportRealPath = true`
> (navidrome.toml) and restart Navidrome before using share/claim. The bundled Navidrome
> (mode B) has this enabled automatically. Existing Navidrome installs (mode A) must add it.

### Minting invite links

Log in to the companion as admin, go to **Admin → Invites**, and click **Mint invite**. The
returned link is shown once — copy it and send it out of band (it is valid for 7 days, single-use).

### What signup creates

When a new user follows an invite link and creates an account, the companion automatically:

1. Creates `MUSIC_PATH/users/<username>/` on disk (the user's personal library folder).
2. Creates a non-admin Navidrome account with a machine-generated password (stored encrypted).
3. Creates a Navidrome library pointing at that folder (and the shared pool at `MUSIC_PATH/shared/`,
   creating it once if it doesn't exist yet).
4. Assigns the user access to exactly those two libraries.

All of this is transactional — a failure at any step rolls back and the invite is NOT consumed.

### Quotas

Default quota is configured in the companion source (`DEFAULT_QUOTA_BYTES`). Admins can adjust
per-user quotas from the admin panel. Quota covers files the user uploaded or claimed from the
shared pool.

### Uploads and scans

After a successful upload or share/claim operation, the companion triggers an **incremental global
scan** (debounced: one scan per batch, 3 s after the last file). New music typically appears in
the user's library within a minute or two. Note: Navidrome 0.58 has no per-library scan; the
global incremental scan is equivalent in effect but slightly broader.

### ND_MUSIC_ROOT explained

`ND_MUSIC_ROOT` is the path to the music tree **as Navidrome sees it from inside its own
container**. The companion uses it when constructing library `path` values sent to the Navidrome
API (e.g. `ND_MUSIC_ROOT=/music` → new library path `/music/users/alice`).

- **Bundled Navidrome (mode B):** both containers mount the same volume at `/music`, so
  `ND_MUSIC_ROOT=/music` is correct and is the default — omit it.
- **Existing Navidrome (mode A):** if Navidrome scans `/srv/music` on the host (not in Docker),
  set `ND_MUSIC_ROOT=/srv/music`. The companion container mounts the same directory at `/music`
  (`MUSIC_ROOT=/music`), so it can write there, but it tells the Navidrome API to create
  libraries under `/srv/music/users/…`.

## 5. Every subsequent release

```bash
cd flipside
git pull
docker compose up -d --build            # add --profile bundled if you use the bundled Navidrome
```

The SQLite database (and Caddy/Navidrome state, if bundled) live in named volumes and
survive rebuilds.

## 6. Operational notes

- **Backup:** what matters is the `companion_data` volume (accounts, sessions, stations,
  ratings), the music tree at `MUSIC_PATH` (uploaded files live there), and your `.env`
  (the `SECRET_KEY`).
  the app writes nightly snapshots to `/data/backups` on that volume. Copy the newest one out with:
  `docker run --rm -v flipside_companion_data:/d -v "$PWD:/out" alpine sh -c 'cp "$(ls -1 /d/backups/companion-*.db | tail -1)" /out/'`
  (Avoid copying the live `companion.db` while the app runs — WAL can make that copy stale or torn.)
- **Logs:** `docker compose logs -f companion` (or `caddy` / `navidrome`).
- **Existing-Navidrome upgrades (mode A):** Phase 3 automated provisioning uses
  Navidrome's internal admin API, which is version-pinned to 0.58. Upgrading Navidrome
  may break provisioning; check the changelog before bumping.
- **Bundled Navidrome upgrades (mode B):** the image tag is pinned in
  `docker-compose.yml` on purpose; bump it deliberately.
- **Going public:** full instructions in §7 below.

## 7. Going public

There are two ways to expose the companion to the internet. **Cloudflare Tunnel is
strongly recommended** — it requires no inbound firewall rules and no DNS gymnastics.
Direct TLS exposure is the fallback for those who prefer not to depend on Cloudflare.

In both cases, Navidrome stays unreachable from outside the server (its port is bound
to `127.0.0.1` only; the bundled mode keeps it off the public network entirely).

### A. Cloudflare Tunnel (recommended — no open ports required)

1. In the **Cloudflare Zero Trust dashboard**, create a new tunnel and copy its token.
2. Add `CF_TUNNEL_TOKEN=<your-token>` to `.env`.
3. Add a `cloudflared` service to `docker-compose.yml` (or a local override file):

   ```yaml
   cloudflared:
     image: cloudflare/cloudflared:latest
     command: tunnel run --token ${CF_TUNNEL_TOKEN}
     depends_on:
       - caddy
   ```

   No ports need to be published — the tunnel reaches `caddy` over the internal Docker
   network using `http://caddy:80` as the public-hostname origin in the Cloudflare
   dashboard.

4. In the Cloudflare tunnel settings, set the public hostname (e.g. `music.example.com`)
   to route to `http://caddy:80`.
5. Update `.env`:

   | Var | Value |
   |---|---|
   | `ORIGIN` | `https://music.example.com` (your tunnel public URL) |

6. Restart: `docker compose up -d`

> **Media-streaming note:** Cloudflare's terms of service restrict using their network
> primarily for video/audio streaming at large scale. Self-hosted personal use is
> generally fine, but review Cloudflare's ToS if you plan to serve many users or high
> traffic volumes.

### B. Direct TLS exposure (Caddy + Let's Encrypt)

1. Point your DNS A/AAAA record for `music.example.com` at the server's public IP.
2. Update `.env`:

   | Var | Value |
   |---|---|
   | `DOMAIN` | `music.example.com` |
   | `ORIGIN` | `https://music.example.com` |

3. In `docker-compose.yml`, update the caddy service to mount `Caddyfile.production`
   and publish port 443 (port 80 must also be published for the ACME HTTP-01 challenge):

   ```yaml
   caddy:
     image: caddy:2-alpine
     ports:
       - "80:80"
       - "443:443"
     volumes:
       - ./Caddyfile.production:/etc/caddy/Caddyfile:ro
       - caddy_data:/data
     depends_on:
       - companion
   ```

4. Restart: `docker compose up -d`

   Caddy automatically provisions and renews the Let's Encrypt certificate. First boot
   may take a few seconds while the ACME challenge completes.

---

### Go-live checklist (both paths)

- [ ] `ORIGIN` is the exact `https://` URL browsers will use — mismatches cause CSRF
  failures on login.
- [ ] Session cookies are automatically marked `Secure` when `ORIGIN` starts with
  `https://` — no extra config needed.
- [ ] Remove `ALLOW_HTTP_ORIGIN` from `.env` (or ensure it is not set to `true`) — the
  server will refuse to start if `ORIGIN` is not `https://` and this flag is absent,
  protecting against accidentally running production over plain HTTP.
- [ ] Navidrome is still **not reachable from outside**: the bundled Navidrome binds to
  `127.0.0.1:4533` only; existing-Navidrome installs (mode A) should confirm their
  Navidrome port is firewalled from the internet.
- [ ] Signup only works via a fresh invite link — open `/admin/invites`, mint one, and
  share it out of band. The link is single-use and expires after 7 days.
