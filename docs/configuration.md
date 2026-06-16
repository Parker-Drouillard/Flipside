# Configuration reference

Every environment variable read by the companion. Generated from `grep -rn 'process.env.'`
across `src/` and `scripts/`. Variables are grouped by concern; the table columns are the
variable name, whether it is required, the runtime default, and what it controls.

---

## Core

| Variable | Required | Default | Notes |
|---|---|---|---|
| `SECRET_KEY` | **Yes** | none | 64 hex characters (32 bytes). AES-256-GCM key for encrypting paired Navidrome passwords at rest. Generate with `openssl rand -hex 32`. Back this up — losing it makes every paired credential unreadable. |
| `ORIGIN` | **Yes in production** | none | The exact URL browsers will load, e.g. `https://music.example.com` or `http://192.168.1.50`. Controls SvelteKit CSRF form-action checks and whether session cookies are set `Secure`. Wrong value = login 403 or insecure cookies. Startup aborts in `NODE_ENV=production` if unset. |
| `DATABASE_PATH` | No | `./data/companion.db` | Path to the SQLite database file. The parent directory is created automatically. In Docker Compose the default is `/data/companion.db` (inside the `companion_data` volume). |

---

## Navidrome connection

| Variable | Required | Default | Notes |
|---|---|---|---|
| `NAVIDROME_URL` | No | `http://localhost:4533` | Base URL the companion uses to reach Navidrome. Never public-facing. In compose with a bundled Navidrome: `http://navidrome:4533`. For an existing Navidrome on the host: `http://host.docker.internal:4533`. |
| `ND_ADMIN_USER` | **Yes** | none | Navidrome admin username. Used only for provisioning (create/delete users and libraries) and scan triggers. Create this account in Navidrome first. |
| `ND_ADMIN_PASS` | **Yes** | none | Password for `ND_ADMIN_USER`. |

---

## Filesystem

| Variable | Required | Default | Notes |
|---|---|---|---|
| `MUSIC_PATH` | **Yes** | none | Absolute host path of the music tree mounted into containers (e.g. `/srv/music`). Set in `.env`; referenced by `docker-compose.yml` as the bind-mount source for both the companion and bundled Navidrome volumes. This is the HOST-side path only — the compose file always mounts it to `/music` inside containers. |
| `MUSIC_ROOT` | No | `/music` | Path to the music tree **as the companion container sees it**. In compose this is always `/music`. Override only if running outside Docker with a non-standard layout. Governs upload destinations (`MUSIC_ROOT/users/<name>/` and `MUSIC_ROOT/shared/`) and the shared-pool path strip. |
| `ND_MUSIC_ROOT` | No | value of `MUSIC_ROOT`, then `/music` | Path to the same music tree **as Navidrome sees it from inside its container**. Used when constructing Navidrome library `path` values. In the bundled-Navidrome case both containers mount the same volume at `/music`, so the default is correct and this can be omitted. In mode A (existing Navidrome on host scanning `/srv/music`), set `ND_MUSIC_ROOT=/srv/music`. Required for share/claim path translation — see also `ND_SUBSONIC_DEFAULTREPORTREALPATH` below. |

---

## Backups

| Variable | Required | Default | Notes |
|---|---|---|---|
| `BACKUP_DIR` | No | `./data/backups` | Directory for nightly SQLite backup snapshots. Set to an empty string to disable backups entirely. The directory is created automatically. |
| `BACKUP_KEEP` | No | `7` | Maximum number of backup files to retain. Older backups are pruned after each run. Must be a positive integer; invalid values fall back to `7`. |

---

## User feedback channel

| Variable | Required | Default | Notes |
|---|---|---|---|
| `FEEDBACK_ENABLED` | No | `false` | Set to `true` to enable the user feedback channel. When disabled (the default), no feedback UI is shown anywhere and the API returns 404. |
| `FEEDBACK_DIR` | No | `<DATABASE_PATH parent>/feedback` | Directory where screenshot files are stored. Created automatically. Omit to use the default next to the database file. |
| `SMTP_URL` | No | none | SMTP connection URL for email notifications, e.g. `smtps://user:pass@mail.example.com:465`. Both `SMTP_URL` and `FEEDBACK_NOTIFY_EMAIL` must be set to enable email notifications. Missing either variable disables email silently (a one-time log message is emitted). Email errors never fail a submission. |
| `FEEDBACK_NOTIFY_EMAIL` | No | none | Address to send notification emails to when new feedback arrives. Subject: `[music] feedback from <username>`. Screenshot attached when present. |

**Agent access note:** Feedback is stored in the `feedback` table in the SQLite database and screenshot files are written to `FEEDBACK_DIR`. Server-side agents or automation scripts can read and act on feedback by querying the table and reading files from this directory directly.

---

## Album artwork (optional)

| Variable | Required | Default | Notes |
|---|---|---|---|
| `LASTFM_API_KEY` | No | none | Last.fm API key enabling an artwork fallback for the admin **Fetch missing covers** tool when Cover Art Archive (via MusicBrainz) has no match. Unset = Cover Art Archive only (no key needed for the default path). Get a free key at [last.fm/api](https://www.last.fm/api/account/create). |

---

## Script-only variables (create-admin.js)

These variables are read only by `scripts/create-admin.js` when seeding the first admin
user from the command line (an alternative to the first-run wizard).

| Variable | Required | Notes |
|---|---|---|
| `ADMIN_USER` | **Yes** | Username for the new admin account. |
| `ADMIN_PASS` | **Yes** | Password for the new admin account (must be at least 10 characters). |
| `NAV_USER` | **Yes** | Paired Navidrome username. |
| `NAV_PASS` | **Yes** | Password for the paired Navidrome user. |

---

## Navidrome-side requirement

This variable must be set on the Navidrome instance itself (not on the companion).

| Variable | Value | Notes |
|---|---|---|
| `ND_SUBSONIC_DEFAULTREPORTREALPATH` | `true` | Makes the Subsonic API return real absolute file paths instead of fake tag-derived paths. **Required for share/claim** — without it path translation fails and the UI shows "track has no path". Equivalent to `Subsonic.DefaultReportRealPath = true` in `navidrome.toml`. The bundled Navidrome in compose sets this automatically. Existing Navidrome installs must add it and restart. |

---

## Runtime-only (not in .env)

These are standard Node/SvelteKit variables — do not set them manually unless you know what you are doing.

| Variable | Set by | Notes |
|---|---|---|
| `NODE_ENV` | Docker/Node | When `production`, the companion aborts startup if `ORIGIN` is missing. |
| `BUILDING` | (reserved) | Not currently set by the build toolchain; referenced as a guard pattern in `hooks.server.ts`. |
