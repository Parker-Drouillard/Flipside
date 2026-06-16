# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/), and the project aims to follow
[Semantic Versioning](https://semver.org/). The version shown in the account
menu links to this page.

## 0.5.5

Music no longer dies mid-song when your phone is locked.

### Fixed

- **Playback stopping while the screen is locked** — on mobile the browser suspends a
  backgrounded tab's network, which starves the audio stream and fires a "stall". The
  player treated that transient hiccup as a permanent stop, so playback would die
  mid-track (and a follow-up tap on play could be silently rejected). Stalls are now
  treated as recoverable: the player keeps your intent to play, and reloads + resumes
  from where it left off — on its own (a short watchdog), the moment you return to the
  app, or when you press play. Affected every phone; Android and iPhone alike.

## 0.5.4

Shared Pool albums show who actually added them.

### Fixed

- **"Unknown" contributor labels** — Shared Pool albums whose tags drifted from what
  was recorded at rip/upload time were labelled with no contributor. Attribution now
  resolves by the track's file location rather than by fuzzy artist/album matching, so
  CD-ingested discs show **cd-ingest** and personal uploads show the **uploading user**
  even when the tags don't line up exactly. (Albums with no recorded provenance at all
  still show no contributor — that's a separate, genuine gap.)

## 0.5.3

Ripped CDs land in the shared pool again — and stop duplicating into personal libraries.

### Fixed

- **Ripped CDs missing from the collection** — discs ingested from the CD service were
  being filed into your personal **Library** instead of the CD-badged **Shared Pool**
  whenever their tags drifted from what was recorded at rip time (compilations,
  multi-disc `(Disc 1)` titles, accents/punctuation), or when a disc's ingest had
  quietly failed. Pool membership is now decided by where a track's file actually
  lives (under `shared/`), so those CDs show up where they belong.
- **Duplicate albums in your library** — a CD copy in the shared pool sitting next to a
  personal copy no longer both appear in Library as look-alike duplicates; the shared
  copy now moves into the pool, leaving a single entry.

### Added

- **Admin CD repair** — a maintenance action (`POST /api/admin/cd-backfill`, with a
  `?dryRun=1` preview) that reprocesses discs whose ingestion previously failed and
  rebuilds the pool view, so existing missing CDs can be recovered without re-ripping.

### Changed

- **Shared-pool membership** is now path-based (an album is in the pool if its files
  live under `shared/`); CD-ingest records are used for the CD badge and uploader
  attribution rather than to decide pool membership.

## 0.5.2

Jukebox controls and a friendlier "currently listening" card.

### Fixed

- **Jukebox swipe (mobile)** — swiping no longer slides the whole carousel away and
  snaps to a random album; it now scrubs one cover at a time in the direction you
  swipe, a flick nudges a couple more, and a vertical swipe scrolls the page as
  normal.
- **Jukebox arrows (desktop)** — the previous/next arrows work again.

### Changed

- **Jukebox arrows** now advance one cover per click, or keep advancing while you
  press and hold. The desktop scroll-wheel navigation was removed.
- **"Currently listening" card** — the cross-device prompt now sits in the bottom-left
  and slides up from below, shows a live "playing" indicator, scrolls a long title
  into view, is titled "Currently listening on <device>", uses a simple ✕ to dismiss,
  and its action button is now "Switch".

## 0.5.1

Jukebox polish, a tidier album page, and a clearer Library.

### Changed

- **Jukebox coverflow** — it now drifts on its own (pausing the moment you touch,
  hover, or scroll it, then resuming), shows many more covers to each side on wide
  screens while still keeping at least three per side on a phone, and you can swipe
  through it with momentum on mobile, step through it with the scroll wheel on
  desktop, or click a side cover to bring it to centre.
- **Album page layout** — the album title now sits at the top, with the cover and
  the album details (artist, year, track count, genre) lined up beneath it and the
  Play / Shuffle buttons below that, instead of the cramped earlier arrangement.
- **"Library" goes one place** — the home-screen Library shortcut and the nav
  Library link now open the same Library hub, instead of two different pages.

## 0.5.0

Report problems, browse like a jukebox, and clearer lossless.

### Added

- **Report a problem** — flag an issue on any album or song (wrong label, wrong
  album, bad art, wrong song, quality, long trailing silence, …) from its menu,
  with a short note and an optional image. Reports land in the existing feedback
  inbox tagged with the item.
- **Jukebox / coverflow view** — a new "Jukebox" layout on the shared-pool browse
  page and on the home screen's "Recently added": album art glides past in 3D with
  the centred cover in focus.
- **"Something different" now flips** — the home-screen discovery section flips
  through albums like a split-flap board. It pauses the moment you point at it, the
  shown cover is always one click away, and the set cycles so nothing is lost.

### Changed

- **Clearer lossless badge** — the Now Playing quality badge now reflects what's
  actually streaming: it shows "FLAC · Lossless" (with the rainbow) only when a
  true lossless source is playing, "Original" when no FLAC exists for the track,
  and "FLAC available" only when you could switch up. The rainbow animation is
  softer (bright outline and text over a subtle background), and your lossless
  choice is remembered between sessions.

## 0.4.2

Another blue-green cut-over fix: the active-upstream snippet was written with
`printf '…:3000\n'`, but the `\n` survived shell-quoting as a literal `n`, so
Caddy parsed the port as `3000n` and crash-looped. Switched the snippet writes
(compose seed + deploy script) to `echo`, which appends a real newline. No app
changes.

## 0.4.1

Fixes the blue-green cut-over: the Caddy container needed a shell entrypoint
override (its image entrypoint is `caddy`, so the startup script was being passed
to `caddy` as arguments and the proxy crash-looped). No app changes.

## 0.4.0

Smoother updates and a friendly welcome.

### Added

- **"What's new" welcome** — the first time you open the app after an update, a
  small "Welcome to v0.x.x" message appears with a link to these release notes
  and a dismiss button.

### Changed

- **Updates no longer interrupt you** — new versions now roll out with a
  zero-downtime (blue-green) deploy: your music keeps playing and you stay signed
  in while the update goes live, instead of a brief drop while the app restarts.

## 0.3.0

Polish, playback bugfixes, cross-device listening, and admin reporting.

### Added

- **Listen across your devices** — your spot is saved to the server as you play,
  so opening the app on another device offers **"Continue listening"** to pick up
  the same track at the same place. A new **Devices** page (in the account menu)
  lists everywhere you're signed in and lets you sign out a device remotely.
- **Stay signed in** — a **"Remember me"** option at login, and your session now
  renews itself as you keep using the app, so active users don't get logged out.
- **Configure both swipe directions** — set an independent quick action for
  **swipe left** and **swipe right** (add to library, like, or add to queue), or
  leave a direction off.
- **Get back to where you were** — a mobile **Back** control plus scroll
  restoration; and re-opening the album or playlist you're already playing now
  **resumes** instead of restarting and losing your place.
- **Shiny lossless badge** — the lossless indicator shimmers with a moving
  rainbow when active (and stays still if you prefer reduced motion).
- **Admin dashboard** — at a glance: people listening now, logins today, devices
  streaming, plays per day, top listeners, and storage use.

### Changed

- **No more repeats in "Recently Added"** — the home rows de-duplicate albums and
  simply show fewer items rather than padding with copies.
- **Tidier Shared Pool** — the cluttered control rows are now **segmented tabs**
  (Albums / Songs / Collections) plus one slim toolbar (search, a filter popover,
  and a density toggle).
- **App version on mobile** — the version number now appears in the mobile
  account menu (it was desktop-only).

### Fixed

- **End time no longer shows "NaN"** and the progress bar no longer resets to the
  start while showing partial progress.
- **No more two songs at once** — closed a case where a backgrounded/locked phone
  could resume a second audio track invisibly.

### Internal

- Added **playback diagnostics**: when playback stalls or is refused (often on a
  locked phone), the app records an anonymous, low-volume event — visible to the
  admin — to help track down hard-to-reproduce playback issues.

## 0.2.0

Shared Pool, sharing, artwork, and player improvements.

### Added

- **Shared Pool view modes** — switch how you browse: **by Albums, by Songs, or
  by Collections** (grouped by who uploaded them), each in **Large**, **Compact**,
  or **Text** density. Your choice is remembered.
- **Quick actions everywhere** — a **+** (add to your library) and a **heart**
  (like) on every album and song in the pool. On large album cards they appear in
  the top-left of the cover.
- **Find missing album covers** — an admin tool fetches artwork for pool albums
  that have none (Cover Art Archive, with optional Last.fm when a `LASTFM_API_KEY`
  is configured) and saves a `cover.jpg` into the album folder, then rescans.
- **Share your entire library (toggle)** — replaces the one-shot button with a
  continuous toggle that keeps your whole library in the pool, including future
  uploads, plus a **Share once** button for a one-time snapshot.

### Changed

- **No more duplicates in browse views** — the same track or album (including
  copies in different audio qualities) now shows once; the highest-quality copy is
  used and your streaming-quality setting still applies. Covers the pool, library,
  album, and search views.
- **Live lock-screen sync** — the phone lock-screen scrubber now tracks playback
  near-live and updates immediately on play, pause, and seek.
- **More visible play bar** — the bottom now-playing bar is no longer near-transparent.

## 0.1.0

The first formally versioned release. Highlights:

### Added

- **Resumable uploads** — large files and whole folders upload in 64 MB chunks
  (under the Cloudflare 100 MB edge cap), 3 at a time, and resume automatically
  after a dropped connection or page reload. Memory-safe for multi-GB files.
- **Shared Pool, reworked** — browse the pool by album with cover art, search,
  and genre filters; **Play all** and **Shuffle** the whole pool as a continuous
  queue (previously a tap played only a single track).
- **CD ingestion** — discs ripped by the companion ripper service appear in the
  shared pool, attributed to a `cd-ingest` service account, via a `.ingest.json`
  sidecar the server sweeps every few minutes. CD-sourced albums show a **CD**
  badge.
- **Streaming quality** — choose Lossless / High (320k) / Data-saver (128k) in
  Options, with a per-session **Request lossless** toggle and a quality badge in
  the player. FLACs no longer stream full-size to phones by default.
- **Favourites** — tap the heart anywhere to like a song (backed by native,
  per-user Navidrome stars); browse them in the new **Liked Songs** view.
- **Library view** — see your entire personal library in one place.
- **Add a whole album to a playlist** from the album menu.
- **Configurable swipe gesture** on track rows — like, add to queue, or add to
  your library (set the action and direction in Options).
- **Listening history** is now captured for a future "Wrapped"-style recap.
- **Version + release notes** — the account menu shows the running version and
  links here.

### Fixed

- Continuous playback / repeat from the shared pool (root cause: single-track
  queues; the pool now plays full queues).

### Changed

- The shuffle icon is now the standard crossing-arrows glyph.
