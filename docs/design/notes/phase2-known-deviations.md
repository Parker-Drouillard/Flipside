# Phase 2 — known deviations and deferrals (input for the Phase 3 plan)

From the Phase 2 final integration review (2026-06-10). None block merge; all should be
addressed or consciously re-deferred in Phase 3.

1. **Era/decade generalization dropped.** Spec §4 lists artist → genre → era propagation;
   scoring implements artist + genre only, and `station_feedback` snapshots no year.
   Phase 3: add a `year` column to feedback snapshots (needs ALTER TABLE migration) and a
   weak decade aggregate in scoring, or formally amend the spec.
2. **No degrade-to-shuffle on engine failure.** Spec §8 says playback never halts because
   the smart part failed. Today, when `/api/stations/[id]/next` fails, station playback
   stops silently. Phase 3: fall back to a random library track client-side and surface a
   small "station paused — engine unreachable" notice.
3. **MusicBrainz re-link job missing.** Feedback rows already snapshot `mbid` + tags, but
   nothing re-links scores when a Navidrome rescan changes track IDs. Phase 3: post-scan
   re-link pass matching mbid (fallback artist+title+album) and rewriting `track_id`.
4. **`prev()` clears `currentMeta`.** Voting on a revisited track posts feedback without
   tag metadata (track id still recorded). Low impact; fix by caching meta per track id
   in the store.
5. **Schema migrations.** `db.ts` is `CREATE TABLE IF NOT EXISTS` only; Phase 3 adds
   columns/tables (invites, provenance, `include_shared` on stations, feedback `year`),
   so it needs a minimal versioned-migration mechanism (PRAGMA user_version).
6. **Feedback table is fully loaded per `/next`.** Fine at current scale; revisit (or add
   the spec's `station_scores` cache) if a station's feedback exceeds ~50k rows.
