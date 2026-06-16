# Phase 6 acceptance checklist (manual)

Distilled from plan Tasks 1-7 user-facing behaviors. Work through each item on a real
device (phone + desktop) with Navidrome running. Mark done when the behavior is confirmed.

---

## Task 1 + Task 3 — Repeat / shuffle modes

- [ ] **Repeat one loops a song:** tap repeat until the "one" icon is shown; let the
      current track end naturally; it replays from the beginning without advancing.
- [ ] **Repeat one: manual next skips past:** in repeat-one mode, press next; the queue
      advances normally (repeat-one does not block manual navigation).
- [ ] **Repeat all wraps an album:** play a playlist/album queue with repeat-all; let the
      last track end; playback wraps to the first track.
- [ ] **Repeat all: manual next at end:** press next on the last track; queue wraps to
      the first track.
- [ ] **Shuffle keeps current + permutes rest:** tap shuffle while a queue is playing;
      the currently playing track does not move; all other upcoming tracks are reordered;
      no tracks are lost (same set, different order).
- [ ] **Shuffle on playQueue:** start a new queue from an album while shuffle is on; the
      queue's upcoming portion is immediately shuffled.
- [ ] **Station mode disables both:** start a station; the shuffle and repeat buttons
      appear disabled (dimmed, non-interactive) — stations have their own selection logic.

---

## Task 2 — Playback persistence across refresh

- [ ] **Refresh restores paused at position:** start a track, let it play for ~10 seconds,
      then hard-refresh the page; the player reappears in paused state at approximately the
      same position (within a few seconds).
- [ ] **Correct track restored:** the track title, artist, and artwork match the track that
      was playing before the refresh.
- [ ] **Queue survives refresh:** after restoring, pressing next/prev navigates to the
      adjacent tracks that were in the queue before the refresh.
- [ ] **Station mode restores:** start a station, play for 30+ seconds, refresh; the
      station queue is restored and the track position is approximately correct.
- [ ] **Crossfade off-path:** with crossfade set to 0, refresh mid-track; position restores
      correctly (no crossfade artifact on the restored track).
- [ ] **State discarded after 7 days:** set system date > 7 days ahead (or manually corrupt
      the `savedAt` field in localStorage); refresh — the player starts empty rather than
      restoring stale state.
- [ ] **Autoplay not triggered:** restored state is always paused; the browser does not
      auto-play audio on page load (autoplay is blocked by browser policy — the play button
      must be tapped to resume).

---

## Task 3 — Queue panel

- [ ] **Queue panel opens:** tap the queue icon in the Now Playing sheet header; a
      "Playing next" panel slides up showing upcoming tracks with thumbnail, title,
      and artist.
- [ ] **Jump to track:** tap any row in the queue panel; playback immediately jumps to that
      track and begins playing.
- [ ] **Remove from queue:** tap the remove (X) icon on an upcoming track row; that track
      disappears from the queue; playback continues from the current track.
- [ ] **Station queue label:** while a station is playing, the queue panel shows upcoming
      station-prefetched tracks with a dim note indicating they were picked by the station.
- [ ] **Opening queue closes lyrics (and vice versa):** if the lyrics panel is open, tapping
      the queue icon closes lyrics and opens the queue; tapping Lyrics closes the queue and
      opens lyrics.

---

## Task 4 — Now-playing indicators

- [ ] **Now-playing mark follows playback:** while a track is playing, its row on the album
      or playlist page shows a small animated equalizer mark in place of the play button,
      and the title is highlighted in accent color.
- [ ] **Mark moves on track change:** advance to the next track; the mark moves to the
      new current track's row; the previous row returns to normal.
- [ ] **Tap mark to pause:** tap the now-playing indicator on the active row; playback
      pauses. Tap again — playback resumes.
- [ ] **Shuffle-play from album header:** on an album page, tap the Shuffle button next to
      Play; the album plays in shuffled order; the shuffle mode indicator in the player
      is lit.

---

## Task 5 — Options page + account menu + overlay contrast

- [ ] **Options page saves persist across sessions:** go to /account/options, toggle
      "Playlist suggestions" off; sign out, sign back in; navigate to a playlist —
      suggestions are still hidden. Toggle back on to restore.
- [ ] **Options page saves persist across devices:** change crossfade to 6s on one device
      (or browser profile); open the app in another browser/incognito; the crossfade
      setting reads 6s (server-persisted).
- [ ] **Menus readable over bright art:** on a page with bright album art visible in the
      background, open the account menu (desktop dropdown or mobile sheet) — text is
      clearly legible, the overlay has solid-enough background to prevent washout.
- [ ] **SongActions menu contrast:** right-click (desktop) or long-press (mobile) a song
      row over a bright background; the menu text is readable.
- [ ] **Account menu slim:** the desktop dropdown and mobile sheet show exactly: username
      header, Options, Two-factor authentication, Admin (admins only), Send feedback
      (when enabled), Sign out. No inline suggestion toggle or crossfade control.

---

## Task 6 — Library hub redesign

- [ ] **Six category cards render:** /library shows cards for Albums, Artists, Playlists,
      Genres, Stations, Upload; each is large, tappable (≥96px tall), and navigates
      correctly.
- [ ] **Quick-resume rows:** if the user has stations, a horizontal "Your stations" pill
      row appears above the cards; tapping a pill starts that station.
- [ ] **Recent playlists row:** if the user has playlists, a horizontal "Recent playlists"
      row appears showing up to 6 playlists with play button and link.
- [ ] **Graceful partial failure:** if one of the quick-resume fetches fails (e.g. Navidrome
      unreachable), the other row still renders; the page does not go blank.
- [ ] **Mobile 2-col grid, desktop 3-col:** at ≥900px viewport, cards arrange in a 3-column
      grid; below that, 2 columns.

---

## Task 7 — Admin 2FA reset

- [ ] **Reset 2FA forces re-login:** as admin, go to the admin panel, find a user with 2FA
      enabled, click "Reset 2FA" and confirm; the user's 2FA status changes to disabled;
      their existing sessions are invalidated (they are logged out).
- [ ] **Reset 2FA: target must re-enroll:** the affected user logs back in without a TOTP
      prompt (2FA is fully cleared); they can re-enroll via /account/2fa if desired.
- [ ] **Self-reset blocked:** the admin cannot reset their own 2FA via the panel (the
      button is not shown for the admin's own row); the normal disable flow via
      /account/2fa is the path for an admin's own account.
- [ ] **2FA reset button only for enabled users:** the "Reset 2FA" button only appears on
      rows where `totp_enabled` is true; users without 2FA do not show the button.
- [ ] **Audit log entry:** after a reset, an audit entry `user.2fa-reset` appears in the
      server logs (or audit table) with the acting admin's username and target user id.
