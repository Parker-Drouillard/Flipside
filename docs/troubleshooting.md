# Troubleshooting

Common failures and how to resolve them. Check `docker compose logs -f companion` first —
most runtime errors are logged there.

---

## Login and authentication

### User locked out of 2FA

**Symptom:** A user can no longer log in because they have lost access to their TOTP
authenticator app (phone replaced, app deleted, etc.) and cannot pass the 2FA prompt.

**Recovery (primary path — admin panel):**

1. Sign in to the companion as an admin.
2. Go to the **Admin** page.
3. In the **Users** table, find the affected user — if they have 2FA enabled, a
   **Reset 2FA** button will be visible in their row.
4. Click **Reset 2FA** and confirm. This clears the user's TOTP enrollment, signs them
   out of all active sessions, and writes an audit-log entry (`user.2fa-reset`).
5. The user can now log in with their password alone and re-enroll in 2FA from their
   account settings.

Note: admins cannot reset their own 2FA this way (the self-modify guard blocks it). If
the **admin** account itself is locked out, use the CLI break-glass procedure below.

**Break-glass (CLI — use only when the admin account is locked out):**

Run the following one-liner from the host to clear the TOTP enrollment for any account.
Replace `USERNAME` with the affected user's username:

```sh
docker compose exec companion node -e "
const Database = require('better-sqlite3');
const db = new Database(process.env.DATABASE_PATH ?? '/data/companion.db');
db.prepare(\"UPDATE users SET totp_enabled=0, totp_secret_enc=NULL WHERE username=?\")
  .run('USERNAME');
console.log('TOTP cleared for', 'USERNAME');
db.close();
"
```

Alternatively, with direct SQLite access:

```sh
docker compose exec companion sqlite3 /data/companion.db \
  "UPDATE users SET totp_enabled=0, totp_secret_enc=NULL WHERE username='USERNAME';"
```

After running either command, the user can log in with their password alone and may
re-enroll in 2FA from their account settings. No restart is required.

---



### Login redirect loop (redirected to /login endlessly)

**Symptom:** After entering correct credentials, the browser is redirected back to `/login`
in a loop. No error message.

**Cause:** The session cookie cannot be set. The most common cause is a mismatch between
`ORIGIN` and the URL the browser is actually using, which causes the cookie's `Secure` flag
to be wrong, or the SvelteKit CSRF check to reject the form action.

**Fix:**
- Confirm `ORIGIN` in `.env` exactly matches the URL in the browser address bar, including
  the scheme (`http://` vs `https://`), hostname, and port.
- If you just switched to HTTPS, ensure `ORIGIN` starts with `https://` — this is also what
  sets `Secure` on the session cookie.
- Restart the companion after any `.env` change: `docker compose up -d`.

---

### 403 on login POST

**Symptom:** The login form returns HTTP 403.

**Cause:** SvelteKit's CSRF protection rejects the form action because the `Origin` or
`Referer` header from the browser does not match `ORIGIN`.

**Fix:** `ORIGIN` must equal the exact URL browsers use to reach the site, with no
trailing slash. Example: `ORIGIN=http://192.168.1.50` or `ORIGIN=https://music.example.com`.

---

### "Too many attempts. Try again in 15 minutes."

The per-IP + per-account login rate limiter has triggered. Wait 15 minutes, or restart the
companion to reset in-memory state (rate-limit state is not persisted).

---

## Uploads

### Uploads accepted but track never appears in the library

**Symptom:** The upload UI reports success, but the track is not visible when browsing.

**Possible causes and fixes:**

1. **Scan pending.** The companion queues a scan 3 seconds after the last upload in a batch.
   Navidrome processes it in the background. Wait 1-2 minutes and refresh. If the track still
   does not appear, check logs.

2. **Scan trigger failed.** Check `docker compose logs companion` for lines containing
   `scan trigger failed:`. This means the companion could not reach Navidrome's Subsonic
   scan endpoint. Verify `ND_ADMIN_USER` and `ND_ADMIN_PASS` are set correctly and that
   Navidrome is reachable at `NAVIDROME_URL`.

3. **Wrong Navidrome admin credentials.** `ND_ADMIN_USER` / `ND_ADMIN_PASS` must belong to
   a Navidrome admin account. Non-admin accounts cannot trigger scans or do provisioning.

4. **File under wrong destination.** Uploads go to the user's personal library or to shared.
   Check that the destination chosen in the UI is the one you expected.

---

### "TAGS_MISSING: file has no title/artist tags"

The uploaded audio file has no title or artist metadata. The companion cannot file it without
a title/artist path segment. Options:
- Tag the file locally and re-upload.
- Use the in-UI tag-fix step (MP3 only) — enter the title and artist, then re-submit.

---

### "TAGS_UNFIXABLE: only mp3 tags can be written here — tag this file locally and re-upload"

The file lacks tags and is not an MP3 (it is FLAC, M4A, or OGG). The companion can only
write ID3 tags to MP3 files. Tag the file locally with a tag editor and re-upload.

---

### "not a supported audio file (mp3/flac/m4a/ogg)"

The file failed magic-byte detection. Either it is not a supported audio format, or it is a
corrupt or renamed file. The extension is not trusted — the file content is inspected.
Supported formats: MP3 (ID3 header or sync frame), FLAC (fLaC), OGG (OggS), M4A (ftyp box).

---

### Upload stuck on "uploading" / "Upload failed — connection dropped"

**Symptom:** One or more files stay frozen on "uploading" with no progress, or the status
changes to "error" with the message "Upload failed — connection dropped (file too large for
the server limit?)".

**Cause:** adapter-node's `BODY_SIZE_LIMIT` (default 512 KB) is lower than the audio file
being uploaded. The server closes the connection mid-transfer before the application layer
ever sees the request, so no JSON error response is returned and the browser-side `fetch`
rejects with a network error.

**Fix:** The `BODY_SIZE_LIMIT` environment variable controls the limit. The Dockerfile and
`docker-compose.yml` default it to `600M`, so in a standard deploy this should not occur.
If you have overridden it (or are running the server outside Docker), ensure it is at least
as large as the largest file you intend to upload:

```env
BODY_SIZE_LIMIT=600M
```

Set it in `.env` and restart the companion: `docker compose up -d`.

---

## Share and claim

### Share/claim shows "track has no path" or "track path is outside the music tree"

**Cause:** `ND_SUBSONIC_DEFAULTREPORTREALPATH` is not enabled on Navidrome. Without it the
Subsonic API returns a fake tag-derived path (`Artist/Album/Title.mp3`) instead of the real
absolute filesystem path. The companion cannot translate a fake path to a real file.

**Fix (existing Navidrome, mode A):** Add `ND_SUBSONIC_DEFAULTREPORTREALPATH=true` to
Navidrome's environment and restart it. Or add `Subsonic.DefaultReportRealPath = true` to
`navidrome.toml`. The bundled Navidrome (mode B) has this enabled automatically.

**Still failing after setting the flag?** The flag only applies when a player record is
CREATED — clients that already talked to Navidrome have per-player records with the old
default baked in. In Navidrome's own UI: Settings → Players → for each `flipside`
entry, enable "Report Real Path" (or simply delete the rows — they regenerate with the
new default on the next request, nothing else is lost).

---

### Share/claim shows "track path is outside the music tree"

If the real path is being returned (above fix applied) but the path does not start with
`ND_MUSIC_ROOT`, the two services disagree on where the music tree is. Verify:
- `MUSIC_ROOT` — the path as the companion container sees it (always `/music` in compose).
- `ND_MUSIC_ROOT` — the path as Navidrome sees it from inside its own container. In the
  bundled case this is `/music` (default, can be omitted). In mode A with Navidrome scanning
  `/srv/music` on the host, set `ND_MUSIC_ROOT=/srv/music`.

---

## Stations

### Player shows "station engine offline — shuffling"

**Symptom:** The player bar shows the degraded-mode label; songs play but station learning
is inactive.

**Cause:** The companion's `/api/stations/<id>/next` endpoint returned an error. Most
commonly Navidrome is down or unreachable, which means `getRandomSongs` failed.

**Fix:** Check `docker compose logs companion` and `docker compose logs navidrome` (if
bundled). Verify `NAVIDROME_URL` is reachable from the companion container:
`docker compose exec companion curl -s http://navidrome:4533/ping` (or the equivalent for
your setup). Once Navidrome is reachable again, the player exits degraded mode automatically
on the next track advance.

---

## Setup wizard

### Setup page appears on every visit even after completing setup

**Cause:** The `companion_data` volume was wiped (or `DATABASE_PATH` points somewhere with
no persistent storage), so the database is empty on every boot and the server thinks setup
has not been completed.

**Fix:** Check that `DATABASE_PATH` points to a path inside a named Docker volume (default:
`/data/companion.db` inside `companion_data`). Run `docker volume ls` to confirm the volume
exists. If you intentionally wiped the volume and want to re-run setup, the wizard is
functioning correctly.

---

### Setup page never appears (database already has a user)

The setup guard is bypassed when the database contains at least one user row. If you want to
reset to a fresh state, stop the stack, remove the `companion_data` volume
(`docker volume rm flipside_companion_data`), and restart. This permanently deletes all
accounts, sessions, invites, and station data.

---

## Backups

### Where are backup files?

Backups are written to `BACKUP_DIR` (default `./data/backups` relative to the companion
working directory; `/data/backups` inside the `companion_data` Docker volume in compose).
Files are named `companion-<ISO-timestamp>.db`. The first backup runs approximately 60
seconds after the companion starts; subsequent backups run every 24 hours.

To confirm the backup scheduler is active, check `docker compose logs companion` for
`backup failed:` messages (absence of that line is normal — the scheduler runs silently on
success).

To disable backups, set `BACKUP_DIR=` (empty string) in `.env`.

---

## Navidrome library engine offline (browsing / player layout)

**Symptom:** The main layout shows "The music library engine is unreachable. Playback and
browsing will return once it is back."

**Cause:** The companion's server-side Navidrome/Subsonic requests are failing — Navidrome
is not reachable at `NAVIDROME_URL`.

**Fix:** Confirm Navidrome is running (`docker compose ps`), that `NAVIDROME_URL` is correct,
and that the companion container can reach it (use `docker compose exec companion curl ...`
as above). If using the bundled Navidrome, ensure you started with `--profile bundled`.

---

## General

- **Logs:** `docker compose logs -f companion` — most runtime errors are logged here.
- **Database inspection:** `docker compose exec companion sqlite3 /data/companion.db .tables`
  (or copy the file out first with `docker cp`).
- **Restart after .env changes:** `docker compose up -d` re-reads the env file.
- **Type errors on startup:** the companion will abort with an error message if `SECRET_KEY`
  is missing or not 64 hex characters, or if `ORIGIN` is missing in production mode.

## Deploying: clone and pull problems

**`Permission denied (publickey)` when cloning from your git host.** The deploy key
exists but ssh is not offering it. Check, in order:

1. `~/.ssh/config` (for the user running git) has a `Host` block whose name exactly
   matches the hostname in the clone URL, with the correct `User` (the SSH user shown in
   your Forgejo clone URL — often `git` or `forgejo`), the correct `Port` if non-standard,
   and `IdentityFile` pointing at the deploy key. Without it, ssh only offers default key
   names and the deploy key is never sent.
2. `ssh -T <host> -v` — look for `Offering public key: .../forgejo_deploy`. Missing →
   the Host block is not matching. Offered but denied → the server does not have that
   exact public key on this repository.
3. The public key must be in the **repository's** Deploy Keys (not your user account's
   SSH keys), and most Forgejo/Gitea instances refuse a key already registered anywhere
   else on the instance — generate a dedicated key per server.
4. `chmod 600` on the private key and config file; ssh ignores world-readable keys.

**Git host resolves to a CNAME but no address (Tailscale-only hosts).** A public CNAME
pointing into `*.ts.net` cannot be completed by public DNS, and tailnet split-DNS does
not chase CNAME targets. Check with `getent hosts <git-host>`. Fix by pinning the
tailnet IP in `/etc/hosts`, or replace the CNAME with a direct A record to the tailnet IP.

**Renamed or moved the clone directory and your data "disappeared".** Compose derives
volume names from the directory name (`<dirname>_companion_data`). The old volumes still
exist — `docker volume ls` — either rename the directory back, or set a fixed project
name (`name:` at the top of docker-compose.yml or `COMPOSE_PROJECT_NAME` in `.env`)
before migrating.

---

## Lyrics

### "No lyrics for this track" even though lyrics exist

**Symptom:** The Lyrics panel in the Now Playing sheet says "No lyrics for this track" for
files that have embedded lyrics or `.lrc` sidecar files.

**Cause:** Lyrics are served via the OpenSubsonic extension (`getLyricsBySongId`), which
requires **Navidrome 0.55 or later**. Older builds return an empty `lyricsList` for every
track regardless of file contents.

**Fix:** Upgrade Navidrome to 0.55+. For the bundled instance, update the image tag in
`docker-compose.yml` and run `docker compose pull && docker compose up -d`.

If Navidrome is already up-to-date, verify that the audio files have lyrics embedded (e.g.
via a tag editor like MusicBrainz Picard or beets) or that `.lrc` sidecar files are present
alongside the audio files in the music tree and that Navidrome has re-scanned after they
were added.
