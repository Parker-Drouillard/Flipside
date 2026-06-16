# Player Acceptance Checklist (iPhone)

Standing release gate for any player change. Run on a real iOS device before merging.
Items 1-5: revert immediately on failure. Items 6-11: fix-forward.

Ordered by risk (highest-impact regressions first).

---

## 1. Rapid pause/unpause stability

- [ ] Play a track. Skip to the next track. Immediately toggle play/pause six times in
  quick succession (roughly one press per second).
- **Pass:** Audio settles in the expected state (playing if the last press was play, paused
  if pause). The play/pause button does not flicker. The widget on the lock screen matches.
- **Fail:** Audio oscillates, button flickers, or the final state does not match the last
  intent.

## 2. Lock-screen natural advance

- [ ] Start a station. Lock the phone. Wait for a track to end naturally.
- **Pass:** The lock-screen widget updates to the new track's title and artist at the moment
  the new track begins playing. The progress bar resets to 0:00.
- **Fail:** Widget shows the previous track's metadata after the advance, or the progress
  bar continues from the old track's position.

## 3. Lock-screen pause, wait, resume, skip, prev

- [ ] Start a track. Lock the phone. Press pause on the lock-screen widget. Wait 10 seconds.
  Press play. Press next. Press previous.
- **Pass:** Each action takes effect immediately (within 1 second). Audio starts, stops,
  advances, and goes back correctly. Widget metadata stays in sync throughout.
- **Fail:** Any action has no effect, or takes more than 2 seconds to respond, or leaves the
  widget showing stale metadata.

## 4. Kill and reopen (restore)

- [ ] Start playing a track, seek to roughly the middle. Lock the screen. Force-quit the
  app from the app switcher. Reopen the app.
- **Pass:** The player restores paused at the saved position (within 2 seconds of the actual
  elapsed time). The following track shows in the queue panel starting at 0:00. No rapid
  track flipping occurs during restore.
- **Fail:** Wrong track restored, position wrong by more than 5 seconds, rapid advance
  cascade, or player ends up in an unpaused state.

## 5. Crossfade: commit at fade-in start, locked-phone advance

- [ ] Enable crossfade (e.g. 5 seconds). Start a station. Let a track approach its end.
  Observe the fade-in start. Then run the locked-phone variant: lock the phone before the
  crossfade window opens and wait for the natural advance.
  - Unlocked fade: the lock-screen widget and the player UI flip to the new track's metadata
    at the moment the fade-in begins (not at the end of the fade). Pausing mid-fade silences
    cleanly; skipping mid-fade cuts to the next track cleanly.
  - Locked fade: the advance still happens while locked. The widget updates to the new track.
    The outgoing track does not continue playing after the window closes.
- **Pass:** All three variants (unlocked, pause mid-fade, locked) complete correctly.
- **Fail:** Widget flips at the wrong time, pause mid-fade leaves audio in a bad state, or
  locked-phone advance does not happen.

---

## 6. Station votes: like, dislike, un-vote, back-nav

- [ ] Start a station. Like the current track. Skip. Dislike the new track. Verify the
  track advances immediately on dislike. Go back to the previous page and return to the
  player. Un-vote (press the same vote button again).
- **Pass:** Votes register (button highlights), dislike-skip advances instantly, returning
  to the player shows the correct state, un-vote clears the highlight.
- **Fail:** Vote button does not respond, dislike does not skip, state is wrong after nav.

## 7. Hammer next x5: queue and station

- [ ] Load a queue with at least 6 tracks. Press next five times quickly.
  Repeat with a running station.
- **Pass:** Each skip takes effect; the player arrives at the correct track. Circuit breaker
  does not trip (manual skips must not count against the breaker).
- **Fail:** Player stops early, shows an error state, or skips fewer than five tracks.

## 8. AirPods remove, reinsert, stem controls

- [ ] Start a track with AirPods connected. Remove one AirPod. Put it back in. Use the
  stem (pause, play, next, prev).
- **Pass:** Removing triggers pause; reinserting does not auto-play (iOS default); stem
  controls are responsive and in sync with the UI.
- **Fail:** Remove causes oscillation, reinserting starts unwanted playback, or stem
  controls have no effect.

## 9. Queue panel: jump, remove, armed next track

- [ ] Open the queue panel while a track is playing with crossfade enabled (so the standby
  slot is armed). Remove the armed next track from the queue. Verify the removed track's
  stream stops (no background network activity). Jump to a track further down the queue.
- **Pass:** Remove stops the preload immediately. Jump loads and plays the target track
  without a crossfade artifact.
- **Fail:** Removed track's stream continues, jump causes a double-advance or picks the
  wrong track, or crossfade triggers for the unrelated jump.

## 10. Repeat and shuffle

- [ ] Set repeat-one. Let a track end naturally. Verify it replays from the start.
  Set repeat-all with a two-track queue. Let both end; verify it wraps. Shuffle-play a list
  from the library.
- **Pass:** Repeat-one replays without advancing the queue. Repeat-all wraps correctly.
  Shuffle-play starts a shuffled queue.
- **Fail:** Repeat-one advances to the next track, repeat-all stops at the end, or
  shuffle-play starts in order.

## 11. NowPlayingMark row toggle

- [ ] Navigate to the library while a track is playing. Find the now-playing indicator on
  the current track's row. Press it to pause. Press it again to play.
- **Pass:** Pause and play toggle correctly; the indicator reflects the current state.
- **Fail:** Toggle has no effect or shows the wrong state.
