# CD-Ingest Integration Contract (ripper → Flipside)

How an optional CD-ripping service attributes machine-ingested discs so they fit
Flipside's existing "who added this" model (`file_provenance`) and show up in the
Shared Pool.

> **Scope.** This integration is for ripping **physical media you own**. The ripper is a
> separate, operator-supplied service; Flipside only reads a filesystem sidecar it drops
> (see below). Flipside ships no ripper and no music-acquisition tooling — see
> [acceptable-use.md](acceptable-use.md).

## Summary of decisions

- **Identity:** a single **service account** — `acting_username = "cd-ingest"`. No
  per-operator tracking. (It's a free-text label in `file_provenance`; no real mod
  user account is created.)
- **Destination:** the **shared pool**. Files land under `shared/<Artist>/<Album>/`
  so every member sees them, they appear in the Shared Pool browse, and they can be
  claimed into personal libraries.
- **Mechanism:** a hidden **`.ingest.json` sidecar file** dropped in each album
  directory on the shared filesystem. **No network endpoint, no shared secret** —
  the ripper and companion run on the same box and share the music tree, so the
  companion just sweeps for these files. (An earlier HTTP `POST /api/ingest` design
  was dropped: a public write endpoint was needless attack surface for two CTs on
  one host.)

## 1. File placement (ripper side)

Write the indexed/playable files under the **shared subtree** of the music root,
plus one sidecar per album:

```
<MUSIC_PATH>/shared/<Artist>/<Album>/01 - Title.flac
<MUSIC_PATH>/shared/<Artist>/<Album>/cover.jpg
<MUSIC_PATH>/shared/<Artist>/<Album>/.ingest.json          # attribution sidecar
<MUSIC_PATH>/shared/<Artist>/<Album>/.lossy/01 - Title.mp3 # hidden -> not indexed (optional; see §3)
```

`MUSIC_PATH` is the host music tree (the same dir mounted as `/music` in the Flipside
and Navidrome containers — e.g. `/tank/navidrome-music`). Ownership uid/gid
`100000` is fine — Flipside only `stat()`s/reads these paths.

## 2. The sidecar — `.ingest.json` (one per album)

Drop it in the album directory **after** the audio files are fully written. Tracks
are listed by **filename only** — the companion derives full paths from the
sidecar's own location, so you don't need to know Flipside's path layout.

```jsonc
{
  "source": "CD",
  "ingested_at": "2026-06-13T20:15:00Z",      // ISO 8601; stored as created_at
  "drive": "/dev/sr0",                         // optional, for the audit record
  "musicbrainz_album_id": "1a2b3c4d-…",        // optional but recommended
  "accuraterip": "12/12 confident",            // optional free-text status
  "artist": "Artist Name",
  "album": "Album Name",
  "tracks": [
    {
      "file": "01 - Title.flac",               // basename, in this same directory
      "title": "Title",
      "track": 1,
      "musicbrainz_recording_id": "5e6f7a8b-…", // optional; stored as mbid (dedup key)
      "size_bytes": 28475610
    }
    // … one entry per FLAC track
  ]
}
```

### How the companion processes it

A sweep runs on companion boot and every 5 minutes (`startIngestSweep` →
`processIngestSidecars`, in `src/lib/server/ingest.ts`). For each `.ingest.json`
found under `shared/`:

- Records one `file_provenance` row per track:

  | column | value |
  |---|---|
  | `file_path` | `<sidecar dir>/<file>` (absolute, container path) |
  | `mbid` | `musicbrainz_recording_id` |
  | `artist` / `title` / `album` | from the sidecar |
  | `action` | `'upload'` |
  | `source` | `'cd'` (manual uploads = `'web'`) |
  | `acting_username` | `'cd-ingest'` |
  | `size_bytes` | `size_bytes` |
  | `created_at` | `ingested_at` |

- Records one `ingest_events` audit row per album (source, mbid, AccurateRip,
  drive, track count, timestamp). Charges **no** user quota.
- De-dups against the shared pool (exact path + MusicBrainz/metadata via
  `findSharedDuplicate`), so re-running is safe.
- **Renames the sidecar** when done: `.ingest.json.done` on success, or
  `.ingest.json.bad` if the JSON is malformed (one bad file never aborts the rest
  of the sweep). A malformed sidecar can be fixed by writing a fresh
  `.ingest.json`.

> Timing: a sidecar is picked up within ~5 minutes of being written (next sweep).

## 3. FLAC vs `.lossy/` MP3 — how Flipside manages the two formats

**The FLAC is the single canonical track; lossy is a streaming-time transcode, not
a second file Flipside tracks.** Navidrome serves each track from its one indexed
file (the FLAC) and transcodes down on demand; Flipside exposes a per-user
**Streaming Quality** setting (`format=raw` for lossless, `format=opus&maxBitRate`
for data-saver) plus a player quality badge.

- **Exactly one indexed file per track.** Keep `.lossy/` hidden (leading dot) so
  Navidrome never double-indexes it.
- **Recommendation:** the ripper can **drop the `.lossy/` tree** — it's redundant
  (Navidrome transcodes+caches on demand). Keep it only for a future explicit
  "download MP3" action, or if the host CPU can't handle live transcoding.

## Mod-side implementation (done)

- Migration v5: `file_provenance.source` + `ingest_events` table.
- `src/lib/server/ingest.ts`: `ingestAlbum` (provenance + audit, idempotent,
  de-duped, no quota) and `processIngestSidecars` / `startIngestSweep` (the sweep).
- Shared Pool browse badges `source='cd'` items and groups the `cd-ingest`
  contributor distinctly.
