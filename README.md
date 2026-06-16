# Flipside

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![CI](https://github.com/OWNER/flipside/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/flipside/actions/workflows/ci.yml)

**A self-hosted, multi-user streaming front-end for [Navidrome](https://www.navidrome.org/).**
A single installable web app (PWA) that adds the things Navidrome deliberately leaves out.

> **Bring your own music.** Flipside is a player and library manager for music you
> already own or have the right to use. It does **not** download, scrape, index external
> catalogs, or otherwise help acquire music, and ships with no such tooling. See
> [docs/acceptable-use.md](docs/acceptable-use.md).

> Replace `OWNER` in the badges above with your GitHub user/org after you publish.

Features:

- **A real player UI** — browse, search, queue, and stream your library from any
  browser; installs to a phone home screen with lock-screen controls (iOS Media Session).
  Full-screen Now Playing sheet with seek bar, reversible like/dislike votes, and synced
  lyrics (requires Navidrome 0.55+ with OpenSubsonic support). Repeat (one/all) and
  shuffle modes, a queue panel with jump-to and remove, now-playing indicators on track
  lists, and playback position restored after a page refresh (restores paused).
- **Adaptive stations** — iPod-Genius/Pandora-style endless playlists: like/dislike
  each song *per station*, and the station learns what belongs there — biased toward your
  favorites, never collapsing into a 15-song loop. Start a station from any song.
- **Navidrome-backed playlists** — create, rename, and manage playlists stored in
  Navidrome; shared-pool vibe suggestions surface tracks that match the mood of the list.
- **Browse surfaces** — albums, genres, a multi-surface home page with horizontal rows
  (recently played, recently added, random picks, top genres), and an engaging library hub
  with quick-resume rows for stations and recent playlists.
- **In-app uploads** — per-user music libraries plus an opt-in shared pool, with quotas,
  dedup, and provenance tracking. No SSH, no file-manager side-channel. **Resumable**:
  large files and whole folders upload in chunks (past the Cloudflare edge cap) and resume
  after a dropped connection or page reload, memory-safe for multi-GB files.
- **Shared Pool browser** — browse the pool by album with cover art, search, and genre
  filters; Play-all / Shuffle the whole pool as a continuous queue. Switch **view modes**
  (group by Albums, Songs, or Collections-by-uploader; Large / Compact / Text density,
  remembered per device) and **quick-add (+) or quick-like (heart)** any album or song.
  Discs ripped by the companion CD-ingest service appear here automatically (CD-badged) via
  a sidecar the server sweeps.
- **Album artwork backfill** — an admin tool fetches missing pool covers from Cover Art
  Archive (optional Last.fm fallback via `LASTFM_API_KEY`) and saves a folder image
  Navidrome picks up on its next scan.
- **Streaming quality** — per-user Lossless / High / Data-saver tiers plus a per-session
  "Request lossless" toggle and a live quality badge; FLACs aren't pushed full-size to
  phones by default (Navidrome transcodes on demand).
- **Favourites & views** — like any song from anywhere (native per-user Navidrome stars),
  browse them in **Liked Songs**, and see your whole collection in the **Library** view.
  Independently configurable swipe-left / swipe-right quick actions on track rows
  (like / queue / add-to-library / off).
- **Listen across devices** — your position is saved server-side; open the app elsewhere
  and **Continue listening** from the same spot. A **Devices** page lists your signed-in
  sessions and can sign any of them out; **Remember me** keeps you logged in.
- **Invite-only signup** — users exist only via invite links; signup automatically
  provisions their Navidrome account, folder, and library.
- **Opt-in two-factor authentication** — TOTP (RFC 6238) support using any standard
  authenticator app; secrets encrypted at rest, login rate-limited, transitions audit-logged.
  Admins can reset a user's 2FA from the admin panel.
- **User feedback channel** — opt-in (env-gated) in-app feedback with optional screenshot
  attach, email notification, and an admin review panel.
- **Options page** — all account settings (playlist suggestions, crossfade) live on a
  dedicated /account/options page; changes save immediately and persist across
  sessions and devices.

Navidrome itself runs unmodified, version-pinned, and never exposed to the internet —
this app is the only public surface. Users never see Navidrome; existing Subsonic
clients keep working through paired accounts.

## Screenshots

> Shown with a small demo library of **original, royalty-free placeholder tracks** generated
> for these captures — Flipside ships no music.

| Home | Now Playing |
|---|---|
| ![Home](docs/screenshots/home.png) | ![Now Playing](docs/screenshots/now-playing.png) |

| Album | Adaptive station | Search |
|---|---|---|
| ![Album](docs/screenshots/album.png) | ![Adaptive station](docs/screenshots/station.png) | ![Search](docs/screenshots/search.png) |

**On a phone** — installs to the home screen as a PWA with lock-screen controls:

<p>
  <img src="docs/screenshots/mobile-home.png" width="240" alt="Flipside home on mobile" />
  <img src="docs/screenshots/mobile-now-playing.png" width="240" alt="Flipside now-playing sheet on mobile" />
</p>

## Status

**All six phases complete, plus the 0.1.0 feature release. Ready for self-hosted deployment.**

Releases are versioned ([CHANGELOG.md](CHANGELOG.md)); the running version shows in the
account menu and links to the in-app release notes. The host can auto-deploy new release
tags — see [deploy/README.md](deploy/README.md).

| Phase | Scope | Status |
|---|---|---|
| 1 | PWA player: login, browse, search, queue, streaming, lock-screen controls | done |
| 2 | Adaptive stations with per-station like/dislike learning | done |
| 3 | Multi-user: invites, automated provisioning, uploads, shared pool | done |
| 4 | Go-live hardening: setup wizard, nightly backups, security headers, TLS/Cloudflare Tunnel, full docs, CI, e2e smoke suite | done |
| 5 | UX iteration: now-playing sheet, playlists + suggestions, browse surfaces, bottom-tab nav, reversible votes, 2FA, feedback channel, lyrics, prefetch, crossfade | done |
| 6 | Player polish: repeat/shuffle, queue panel, now-playing marks, playback persistence, options page, library redesign, admin 2FA reset | done |

Suitable for personal/small-group self-hosted use.

## Relationship to Navidrome

Flipside is an **independent companion**, not a fork. It runs alongside a stock, unmodified
[Navidrome](https://www.navidrome.org/) and talks to it over Navidrome's Subsonic and admin
APIs. Navidrome stays version-pinned and is never exposed to the internet — Flipside is the
only public surface. Navidrome is GPLv3; Flipside is a separate work licensed under AGPL-3.0
(see [License](#license)).

## Known limitations

These are accepted deviations from the full spec, documented here rather than silently
worked around:

- **Global library scans.** Navidrome 0.58 has no per-library scan API. After an upload
  or share/claim, the companion triggers an incremental *global* scan. The effect is
  identical to a per-library scan; it is simply slightly broader.
- **MP3-only tag writing.** When an uploaded file is missing title/artist tags, the
  companion can write the tags and retry — but only for MP3 files (via `node-id3`). FLAC,
  M4A, and OGG files without tags are rejected with a clear message asking the user to
  tag them locally before uploading.
- **Browse-wide dedup.** When the same track or album exists more than once (e.g. in both
  a personal library and the shared pool, or in different audio qualities), every browse
  view — pool, library, album, and search — shows it once, keeping the highest-quality
  copy. A user's own personal library is intentionally not deduplicated.
- **Station pools span all accessible libraries.** Navidrome 0.58's `getRandomSongs`
  cannot filter by library, so a station's candidate pool includes all libraries the user
  can access (personal + shared). The "include shared" flag on stations is not yet
  functional — the pool is always the full accessible set.

## Quick start (deploy)

Requires Docker + Compose. There are two starting points — most people arrive with a
Navidrome server already running, and that path is the default.

> **New to Navidrome?** Navidrome is the music server that actually indexes and streams your
> library; Flipside is the front-end that runs in front of it. If you don't have Navidrome yet,
> read its [Overview](https://www.navidrome.org/docs/overview/) and
> [Installation guide](https://www.navidrome.org/docs/installation/) first (or use path **B**
> below, which runs a bundled Navidrome for you). Flipside is pinned to and tested against
> Navidrome **0.58+**.

**A. You already run Navidrome** — the companion attaches to your existing instance.
Your library, users, play counts, and ratings stay exactly where they are. (See Navidrome's
[configuration docs](https://www.navidrome.org/docs/usage/configuration-options/) if you need
to find your server URL or admin credentials.)

```bash
git clone <this-repo> && cd flipside
cp .env.example .env
# Fill in: SECRET_KEY, ORIGIN, MUSIC_PATH (the music tree Navidrome already serves),
#          NAVIDROME_URL (how the container reaches your instance), ND_ADMIN_USER/PASS,
#          and ND_MUSIC_ROOT if Navidrome sees the music at a different path.
# On your Navidrome: set ND_SUBSONIC_DEFAULTREPORTREALPATH=true and restart
# (needed for shared-pool file operations — see docs/DEPLOY.md §2A).
docker compose up -d --build
```

**B. Fresh install** — Compose also runs a bundled, version-pinned Navidrome:

```bash
git clone <this-repo> && cd flipside
cp .env.example .env        # fill in SECRET_KEY, ORIGIN, MUSIC_PATH; leave NAVIDROME_URL unset
docker compose --profile bundled up -d --build
```

Either way, open the site in a browser — the first visit walks you through the setup
wizard to create the admin account. Full walkthrough (including the bundled instance's
one-time admin creation, multi-user operations, and going public) in
**[docs/DEPLOY.md](docs/DEPLOY.md)**.

## Development

```bash
npm install
cp .env.example .env        # point NAVIDROME_URL at any reachable Navidrome
node scripts/create-admin.js  # with ADMIN_USER/ADMIN_PASS/NAV_USER/NAV_PASS env vars set
npm run dev                 # http://localhost:5173
npm test                    # vitest unit suite
npm run check               # svelte-check / typescript
```

Stack: SvelteKit 2 / Svelte 5 (TypeScript), better-sqlite3, argon2, Vitest;
deployed as Caddy → companion (Node) → Navidrome via Docker Compose.

## Architecture (short version)

```
phones / browsers ──► Caddy ──► companion app (this repo) ──► Navidrome (internal only)
                               · auth, sessions, invites          · scanning, metadata
                               · station engine, uploads          · streaming, transcoding
                               · SQLite (its own state)           · per-user libraries
```

Each app user is paired 1:1 with an auto-provisioned, non-admin Navidrome account;
paired credentials are AES-256-GCM encrypted at rest. Design details live in
[docs/design/specs/](docs/design/specs/) and implementation plans in
[docs/design/plans/](docs/design/plans/).

## Docs

| Document | Contents |
|---|---|
| [docs/user-guide.md](docs/user-guide.md) | End-user guide: uploading, the shared pool, stations, favourites, streaming quality |
| [CHANGELOG.md](CHANGELOG.md) | Release history (also shown in-app at `/releases`) |
| [deploy/README.md](deploy/README.md) | Auto-deploy setup (host systemd timer) and the tag-to-release flow |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Full deployment walkthrough: both modes, multi-user ops, going public |
| [docs/configuration.md](docs/configuration.md) | Every environment variable, default, and what it controls |
| [docs/cd-ingest-integration.md](docs/cd-ingest-integration.md) | Contract for the CD-ripper → companion sidecar ingestion |
| [docs/architecture.md](docs/architecture.md) | Services, account pairing, station engine, upload pipeline |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Common failures and fixes |
| [SECURITY.md](SECURITY.md) | Threat model and vulnerability reporting |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Dev setup, commands, and code conventions |
| [docs/acceptable-use.md](docs/acceptable-use.md) | Acceptable use and "bring your own music" policy |
| [docs/navidrome-api-reference.md](docs/navidrome-api-reference.md) | Verified internal Navidrome API contract (v0.58.0) |
| [AGENTS.md](AGENTS.md) | Orientation for AI coding agents and new contributors |
| [llms.txt](llms.txt) | LLM/search-engine doc index |

## License

Licensed under the **GNU Affero General Public License v3.0** — see [LICENSE](LICENSE).

In short: you may use, study, modify, and redistribute Flipside, including running it as a
network service, provided you keep it under AGPL-3.0 and make your source (including any
modifications) available to users who interact with it over a network. Contributions are
accepted under the same license (inbound = outbound).

Flipside is a separate work from Navidrome (GPLv3), which it runs unmodified and communicates
with over its APIs — see [Relationship to Navidrome](#relationship-to-navidrome).
