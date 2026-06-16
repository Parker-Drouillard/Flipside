# User guide

A tour of the app for everyday listeners. (Admin/operator topics live in
[DEPLOY.md](DEPLOY.md).)

## Getting in

- **Invites only.** You join by opening an invite link from your admin and choosing a
  username + password. That automatically sets up your personal library.
- **Install to your phone.** Open the site in your mobile browser and "Add to Home
  Screen" — it runs full-screen like a native app, with lock-screen play/pause/skip.
- **Two-factor (optional).** Turn on TOTP under the account menu → *Two-factor
  authentication* for an extra login step with any authenticator app.

## Finding music

- **Home** shows quick-access cards (Liked Songs, Library), your stations, and rows of
  recently played / recently added / random albums and top genres.
- **Library** (home card or `/library/all`) lists your entire personal collection; search
  within it from the box at the top.
- **Search** finds albums, artists, and songs across what you can access.
- Tap any album for its track list, with **Play** and **Shuffle**.

## Playing music

- Tap a song to play; the queue continues through the rest of the list (album, playlist,
  or the shared pool) — playback doesn't stop after one track.
- The **Now Playing** sheet (tap the player bar) has a seek bar, **shuffle** and **repeat**
  (off → all → one), a **queue** panel (jump to or remove upcoming tracks), and synced
  **lyrics** when available.
- Your place is remembered across refreshes (resumes paused).

## Favourites (the heart)

- Tap the **heart** on any track — in a list, the Now Playing sheet, or the ⋯ menu — to
  like it. Likes are private to you.
- Browse everything you've liked under **Liked Songs** (heart card on the home screen),
  with Play / Shuffle.

## The shared pool

A communal library everyone can browse and pull from.

- Open **Shared pool** to browse by **album** (with cover art), filter by **genre**, or
  **search**. **Play all** / **Shuffle** plays the whole pool.
- **Change the view:** group by **Albums**, **Songs**, or **Collections** (grouped by who
  uploaded them), and pick a density — **Large** (big covers), **Compact** (small cover +
  row), or **Text** (list only). Your choice is remembered on each device.
- **Quick actions:** every album and song has a **+** (add to your library) and a **heart**
  (like). On large album cards these sit in the top-left of the cover.
- Albums marked **CD** were ripped from physical discs by the server.
- **Add to your library** ("claim") a shared track from its ⋯ menu, or with a swipe (see
  below). **Share** your own tracks/albums to the pool from their ⋯ / album menu.

## Playlists

- Create and manage playlists (stored in Navidrome). Add a **single song** from its ⋯
  menu, or an **entire album** from the album's ⋯ menu.

## Stations

- Start an endless, adaptive **station** from any song's ⋯ menu. **Like/dislike** tracks as
  they play and the station learns your taste for *that* station — it won't collapse into a
  short loop. Votes are reversible.

## Streaming quality

Under the account menu → **Options** → *Streaming quality*:

- **Lossless** — original files (FLAC stays lossless).
- **High (320k)** / **Data saver (128k)** — transcoded on the fly to save mobile data.

You can also flip a **Request lossless** toggle for the current session right in the Now
Playing sheet; the badge there shows what you're hearing (e.g. `FLAC · Lossless`, `320k`).

## Swipe gesture

Options → *Swipe gesture* lets you swipe a track row to run a quick action. You can set an
independent action for **swipe left** and **swipe right** — each can be **Add to my
library**, **Like**, **Add to queue**, or **None**.

## Devices & continue listening

- **Devices** (account menu) lists everywhere you're signed in, with when each was last
  seen, and lets you **sign out** any device remotely.
- When you open the app on a different device, if you were recently listening elsewhere
  it offers **"Continue listening"** to resume the same track at the same spot.
- **Remember me** at sign-in keeps you logged in, and your session renews itself as you
  keep using the app.

## Other settings (account → Options)

- **Playlist suggestions** — show AI suggestions on the home screen.
- **Crossfade** — blend the end of one track into the next.
- **Share your entire library** — a toggle that keeps your whole library in the Shared
  pool, including everything you upload from now on, until you turn it off. A **Share once**
  button does a single one-time snapshot instead.

## Feedback

If your admin enabled it, **Send feedback** (account menu) lets you report issues with an
optional screenshot.

## Version & what's new

The account menu shows the app **version**; tap it for the **release notes**
([/releases](/releases)).
