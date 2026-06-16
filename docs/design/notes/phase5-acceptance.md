# Phase 5 acceptance checklist (manual)

Distilled from plan Tasks 1-19 user-facing behaviors. Work through each item on a real
device (phone + desktop) with Navidrome running. Mark done when the behavior is confirmed.

---

## Task 1 — Reversible votes + stuck-dislike bug

- [ ] **Stuck-dislike regression:** start a station, dislike a song (it skips), confirm
      the thumbs on the next track are both unlit (no red dislike carrying over).
- [ ] **Vote toggle:** like a song, tap like again — the like deselects (undo); confirm
      no extra POST is fired (only a DELETE retract); station still plays.
- [ ] **Vote → undo → re-vote:** like, undo like, like again — the station's bias is
      re-applied (the like count increases again in the station detail page).
- [ ] **Back-navigation vote undo:** navigate back in the station queue; confirm the
      earlier tracks still show their cached vote state; changing a vote on a past track
      updates it without skipping forward.
- [ ] **Dislike on track A never paints track B:** dislike track A (skip fires), confirm
      no thumbs are lit on track B immediately after the skip.

---

## Task 4 — Full-screen Now Playing sheet

- [ ] **Mini-bar → sheet:** tap the metadata area of the mini player bar on mobile; the
      full-screen sheet opens over the page content with large artwork.
- [ ] **Seek bar:** drag the seek bar; playback position jumps to match; elapsed and
      total time labels update correctly.
- [ ] **Seek while station plays:** seek mid-track in station mode; the track continues
      from the seeked position; like/dislike buttons remain functional.
- [ ] **Sheet → collapse:** tap the chevron (down arrow) or press Esc; the sheet collapses
      back to the mini bar; playback continues uninterrupted.
- [ ] **Audio element survives toggle:** expand and collapse the sheet several times;
      playback never restarts from the beginning (the audio element is not re-created).
- [ ] **Mobile scroll:** on a small viewport, the sheet content scrolls if it overflows;
      nothing is cut off.

---

## Task 5 — Station-from-song + add-to-playlist

- [ ] **Station from search:** tap "..." on a song row in search results, choose
      "Start station"; a new station named "{title} Radio" appears and begins playing from
      that song.
- [ ] **Station from album page:** same action via an album's song rows.
- [ ] **Add to playlist:** tap "..." on a song, choose "Add to playlist", select an
      existing playlist — confirm the song appears in that playlist's detail page (and in
      Navidrome's own UI, proving the Subsonic round-trip).
- [ ] **Add to new playlist:** choose "New playlist..." in the add menu, enter a name —
      the playlist is created, the track is added, and the playlist appears in /playlists.

---

## Task 6 — Library hub, Albums, Genres, Playlists pages

- [ ] **/library hub:** six tiles (Albums, Artists, Playlists, Stations, Genres, Upload)
      all render and navigate to their respective pages.
- [ ] **Albums page:** album grid loads; "Load more" button fetches the next page and
      appends rows without a full-page reload.
- [ ] **Genres page:** genre chips appear with album counts; tapping a chip opens the
      genre detail page showing albums for that genre.
- [ ] **Playlists create:** type a name in the create form, press Create; the playlist
      appears in the list and is visible in Navidrome's own UI.
- [ ] **Playlists rename:** open a playlist, tap the rename control, change the name —
      confirm the new name appears in both the app and Navidrome.
- [ ] **Playlists delete:** delete a playlist; it disappears from the list and from
      Navidrome.
- [ ] **Playlist play:** tap Play all on a playlist; tracks begin playing in order.
- [ ] **Playlist track remove:** tap the trash icon next to a track in the detail page;
      the track is removed from the playlist.

---

## Task 7 — Home page launch surfaces

- [ ] **Your stations row:** stations appear as pill buttons on the home page; tapping one
      starts that station immediately.
- [ ] **Recently played / Recently added rows:** album art rows appear and scroll
      horizontally on mobile; tapping an album opens the album page.
- [ ] **"Something different" row:** random album row renders; tapping the refresh icon
      replaces the row with a new random set without a full-page reload.
- [ ] **Genres chips row:** genre chips appear on the home page; tapping one navigates to
      the genre detail page.
- [ ] **Horizontal scroll on phone:** all rows scroll smoothly with snap behavior; no
      horizontal overflow breaks the page layout.

---

## Task 8 — Bottom-tab navigation and account menu

- [ ] **Bottom tabs on mobile:** at narrow viewport, Home / Library / Search / Account
      tabs appear at the bottom; the active tab is highlighted in accent color; tapping
      each navigates correctly.
- [ ] **Desktop top nav:** at wide viewport, top bar shows Home / Library / Search links
      and an account button (icon + username); no bottom tabs visible.
- [ ] **Account menu opens:** clicking/tapping the account button (desktop) or Account
      tab (mobile) opens a dropdown/menu with username header, Admin link (admins only),
      and Sign out.
- [ ] **Two-tap logout:** open the account menu, tap Sign out; confirm redirect to /login
      (two taps: one to open menu, one to confirm sign-out action).
- [ ] **Player bar clears bottom tabs:** the player bar sits above the bottom tab bar;
      neither overlaps the other; content is not obscured.
- [ ] **No "Flipside" text visible:** the nav brand shows only the icon glyph or
      chosen app name, not the working-title slug.

---

## Task 11 — Playlist suggestions + user toggle

- [ ] **Suggestions section:** open a playlist with tracks; a "Suggested — from the
      shared pool" section appears below the track list with songs matching the playlist
      vibe.
- [ ] **One-tap add:** tap the plus icon on a suggested track; it moves into the playlist
      track list without a page reload.
- [ ] **Suggestions toggle off:** in the account menu, toggle "Playlist suggestions" off;
      confirm the suggestions section disappears from playlist pages.
- [ ] **Suggestions toggle on:** toggle it back on; suggestions return.
- [ ] **Visible in Navidrome's own UI:** the playlist with added suggested tracks is
      visible and contains those tracks in Navidrome's playlist browser.

---

## Task 12 — Two-factor authentication (TOTP)

- [ ] **Enrolment:** go to account 2FA settings, tap Enable; a QR code and manual secret
      are shown; scan with an authenticator app (e.g. Google Authenticator); enter the
      6-digit code; confirm "2FA enabled" status.
- [ ] **Login with 2FA:** log out, log back in with correct password; a second step
      prompts for the TOTP code; entering a valid code from the authenticator app
      completes login.
- [ ] **Wrong TOTP code rejected:** enter an incorrect code; login is refused with a
      clear error; the account is NOT logged in.
- [ ] **Expired preauth rejected:** wait more than 5 minutes after entering the password
      before submitting the TOTP code; confirm the flow resets to step 1.
- [ ] **Disable 2FA:** while logged in, go to 2FA settings, tap Disable, enter a current
      TOTP code; status returns to "disabled"; next login skips the code step.

---

## Task 13 — Station detail page

- [ ] **Station detail opens:** from /stations, click a station name; the detail page
      loads with the station name, a Play button, and a three-dot menu.
- [ ] **Liked / Disliked sections:** songs voted on during playback appear in the
      respective sections with accurate counts.
- [ ] **Density toggle:** three segments (text / compact / cozy) change the row height;
      choice persists after a page reload (localStorage).
- [ ] **Variety slider:** drag the slider toward "discovery"; start the station and
      observe broader track selection; drag toward "favorites" and observe it leans on
      voted tracks. Setting persists.
- [ ] **Rename via menu:** open the three-dot menu, choose Rename, change the name;
      the new name appears on the page and in /stations.
- [ ] **Delete via menu:** open the three-dot menu, choose Delete, confirm; redirected
      to /stations and the station is gone.

---

## Task 14 — User feedback channel

- [ ] **Gated by env:** with FEEDBACK_ENABLED unset/false, no feedback UI appears
      anywhere; POST /api/feedback returns 404.
- [ ] **Submit feedback:** with FEEDBACK_ENABLED=true, "Send feedback" appears in the
      account menu; tapping it opens /feedback; submit a message; a thank-you state
      appears.
- [ ] **Screenshot attach:** attach an image to the feedback form; submit; the admin
      panel shows a screenshot link that opens the image.
- [ ] **Email notification:** submit feedback with SMTP_URL and FEEDBACK_NOTIFY_EMAIL
      set; the notification email arrives at the configured address with the message and
      screenshot attached.
- [ ] **Admin view:** as admin, open the Feedback section on the admin page; all
      submitted feedback entries appear with username, timestamp, message, and screenshot
      links.
- [ ] **Admin delete:** click the delete button on a feedback entry; it is removed from
      the list.
- [ ] **Rate limit:** submit more than 5 feedback items within 15 minutes from the same
      account; additional submissions are rejected with a rate-limit error.

---

## Task 15 — Station prefetch + next-track preload

- [ ] **Seamless skip:** start a station that has been playing for a few tracks; skip
      forward; the next track begins with no perceptible buffer pause (pre-fetched).
- [ ] **Queue lookahead:** after a station starts, the queue holds at least 3 entries
      (current + 2 ahead) before the first skip — no blank/wait on first tap of next.
- [ ] **Dislike seamless skip:** dislike a song; it skips immediately into the
      already-fetched next track with no loading delay.

---

## Task 16 — Toasts, right-click song menu, add-to-playlist

- [ ] **Queue toast:** tap the queue-plus button on a song row; a "Added to queue" toast
      appears at the bottom of the screen and auto-dismisses after ~3 seconds.
- [ ] **SongActions toasts:** start a station from a song, add to a playlist, share to
      pool — each action produces a clear success (or error) toast instead of a silent
      status line.
- [ ] **Right-click menu (desktop):** right-click a song row on desktop; the SongActions
      context menu opens at the pointer position; Esc or click-outside closes it.
- [ ] **Add-to-playlist works end-to-end:** use the SongActions menu to add a track to a
      playlist; the playlist detail page confirms the track was added; no silent failure.

---

## Task 17 — Personal library for library-less accounts

- [ ] **Admin share to pool:** a wizard-created admin account (which starts with no
      personal library) uploads or shares a song; the operation succeeds without a 400
      error; the personal library folder and Navidrome library entry are auto-created on
      first use.
- [ ] **Idempotent:** repeat the above a second time; no duplicate library entry is
      created; operation still succeeds.
- [ ] **Invite signup (0.61 fix):** a new user signs up via invite link; their Navidrome
      account, personal folder, and library are provisioned automatically; they can
      immediately upload a file.

---

## Task 18 — Lyrics in Now Playing

- [ ] **Synced lyrics:** open the full-screen Now Playing sheet for a song with embedded
      .lrc or synced lyrics; tap the Lyrics button; a scrollable line list appears with
      the current line highlighted in accent color and auto-scrolling.
- [ ] **Unsynced lyrics:** for a song with only plain-text lyrics, the lyrics panel shows
      the full text as a scrollable block (no line highlights).
- [ ] **No lyrics:** for a song without lyrics, the panel shows "No lyrics for this
      track" in dim text.
- [ ] **Auto-scroll pause:** manually scroll the lyrics panel; auto-scroll pauses for ~3
      seconds, then resumes following the playback position.
- [ ] **Track change clears lyrics:** advance to the next track; the lyrics panel fetches
      the new track's lyrics (or shows the no-lyrics note).

---

## Task 19 — Per-user crossfade

- [ ] **6s crossfade audible:** set crossfade to 6 seconds in the account menu; play a
      station; near the end of a track, the incoming track fades in while the current one
      fades out over a ~6-second overlap.
- [ ] **0s = hard cut:** set crossfade to 0; tracks transition with no overlap; behavior
      is byte-identical to the pre-crossfade default.
- [ ] **Skip mid-fade no double-advance:** trigger a manual skip while a crossfade is in
      progress; only one track advance occurs; the incoming track does NOT advance again.
- [ ] **iOS graceful no-op:** on iOS Safari where a second audio element cannot start
      outside a user gesture, crossfade gracefully falls back to a hard cut; no error
      toast; console.debug message only.
- [ ] **Crossfade setting persists:** set crossfade to 9s, refresh the page; the setting
      is still 9s; playback continues to use 9s crossfade.

---

## Upload (Task 10)

- [ ] **Large file upload succeeds:** upload a multi-MB MP3 file; the upload completes
      without hanging on "uploading..." and the file appears in the user's library after
      a scan.
- [ ] **Upload via Library tile:** from the /library hub, tap the Upload tile; the upload
      page opens; upload a file successfully.
- [ ] **Error surface:** if the server limit is exceeded, an error message is shown ("Upload
      failed — connection dropped") instead of the item hanging forever on "uploading...".
- [ ] **Multi-file resilience:** upload three files where the second fails; the first and
      third still complete (the loop continues past the failed item).
