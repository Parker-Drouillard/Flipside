/**
 * CD-ingest: record machine-ingested discs (from the ripper service) into the
 * same `file_provenance` "who added this" model manual uploads use, so they show
 * up in the Shared Pool with attribution. See docs/cd-ingest-integration.md.
 *
 * Ingested files are attributed to the `cd-ingest` service account, tagged
 * source='cd', and never charge a user's quota. The ripper sends paths RELATIVE
 * to the music root (starting with `shared/`); we store the absolute path Flipside
 * sees by prefixing MUSIC_ROOT.
 */
import { join, normalize, relative, dirname, extname } from 'node:path';
import { readdirSync, readFileSync, renameSync } from 'node:fs';
import { getDb, type Db } from './db';
import { findSharedDuplicate } from './shared-pool';
import { rebuildMembership } from './pool-membership';
import { isQualityUpgrade } from '$lib/dedupe';

const SIDECAR_NAME = '.ingest.json';

export const INGEST_USERNAME = 'cd-ingest';

export interface IngestTrack {
  /** Path relative to the music root, e.g. "shared/Artist/Album/01.flac". */
  path: string;
  title: string;
  track?: number;
  musicbrainz_recording_id?: string;
  size_bytes: number;
}

export interface IngestPayload {
  source: string; // "CD"
  ingested_at: string; // ISO 8601
  drive?: string;
  musicbrainz_album_id?: string;
  accuraterip?: string;
  artist: string;
  album: string;
  tracks: IngestTrack[];
}

export interface IngestResult {
  inserted: number;
  skipped: number;
  album: string;
}

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

/** Resolve a ripper-supplied relative path to the absolute path Flipside stores. */
function resolveTrackPath(relative: string): string {
  const base = normalize(musicRoot());
  const full = normalize(join(base, relative));
  if (!full.startsWith(base + '/')) throw new Error(`path escapes music root: ${relative}`);
  return full;
}

export function ingestAlbum(db: Db, payload: IngestPayload): IngestResult {
  const insertProv = db.prepare(
    `INSERT INTO file_provenance
       (file_path, mbid, artist, title, album, action, source, acting_username, source_path, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, 'upload', 'cd', ?, ?, ?, ?)`
  );

  const existsAtPath = db.prepare('SELECT 1 FROM file_provenance WHERE file_path = ? LIMIT 1');

  // Resolve (and path-guard) every track up front so a bad path aborts the whole
  // album before any rows are written.
  const resolved = payload.tracks.map((t) => ({ t, filePath: resolveTrackPath(t.path) }));

  let inserted = 0;
  let skipped = 0;
  db.transaction(() => {
    for (const { t, filePath } of resolved) {
      // Idempotent re-POST: this exact file already has a provenance row.
      if (existsAtPath.get(filePath)) { skipped++; continue; }
      // Already in the shared pool under a different path (same recording / metadata).
      const dup = findSharedDuplicate(db, {
        mbid: t.musicbrainz_recording_id ?? null,
        artist: payload.artist,
        title: t.title,
        album: payload.album
      });
      if (dup) {
        // A higher-fidelity rip is recorded ALONGSIDE the lower-quality copy: the
        // browse/display layer (dedupeSongs) prefers it without touching files on
        // disk. An equal-or-lower-quality copy is a true duplicate — skip it.
        const incoming = { suffix: extname(filePath).slice(1).toLowerCase(), size: t.size_bytes };
        if (!isQualityUpgrade(incoming, { suffix: dup.suffix, size: dup.sizeBytes })) {
          skipped++;
          continue;
        }
      }

      insertProv.run(
        filePath,
        t.musicbrainz_recording_id ?? null,
        payload.artist,
        t.title,
        payload.album,
        INGEST_USERNAME,
        payload.drive ?? null,
        t.size_bytes,
        payload.ingested_at
      );
      inserted++;
    }

    // Only record an album-level audit row when something new actually landed.
    if (inserted > 0) {
      db.prepare(
        `INSERT INTO ingest_events
           (source, operator, artist, album, musicbrainz_album_id, accuraterip, drive, track_count, ingested_at)
         VALUES ('cd', NULL, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        payload.artist,
        payload.album,
        payload.musicbrainz_album_id ?? null,
        payload.accuraterip ?? null,
        payload.drive ?? null,
        inserted,
        payload.ingested_at
      );
    }
  })();

  // A disc whose every track was skipped writes no provenance, so it never
  // appears in the shared pool (provenance is the pool's authority). Surface it
  // rather than failing silently — this is the "the disc didn't ingest" case.
  if (inserted === 0 && skipped > 0) {
    console.warn(
      `ingest: "${payload.artist} — ${payload.album}" added nothing (${skipped} track(s) already in the pool); album will not appear`
    );
  }

  return { inserted, skipped, album: payload.album };
}

// ── Sidecar sweep ───────────────────────────────────────────────────────────
//
// The ripper drops a hidden `.ingest.json` in each album dir under shared/ (it
// shares the filesystem — no network endpoint). We sweep for them, record
// provenance via ingestAlbum, and rename each consumed file so it isn't
// reprocessed: `.done` on success, `.bad` on malformed input.

export interface SweepResult {
  processed: number;
  inserted: number;
  skipped: number;
  failed: number;
}

/** Recursively collect every `.ingest.json` under `dir` (ignores `.done`/`.bad`). */
function findSidecars(dir: string): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out; // dir missing / unreadable
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...findSidecars(full));
    else if (e.isFile() && e.name === SIDECAR_NAME) out.push(full);
  }
  return out;
}

/** Map a raw sidecar (tracks listed by filename) to an IngestPayload. Throws if malformed. */
function sidecarToPayload(raw: any, albumRelDir: string): IngestPayload {
  if (!raw || typeof raw !== 'object') throw new Error('sidecar must be a JSON object');
  if (typeof raw.artist !== 'string' || !raw.artist) throw new Error('artist is required');
  if (typeof raw.album !== 'string' || !raw.album) throw new Error('album is required');
  if (!Array.isArray(raw.tracks) || raw.tracks.length === 0) throw new Error('tracks[] is required');
  const tracks: IngestTrack[] = raw.tracks.map((t: any) => {
    if (!t || typeof t.file !== 'string' || typeof t.title !== 'string' || typeof t.size_bytes !== 'number')
      throw new Error('each track needs file (string), title (string), size_bytes (number)');
    return {
      path: join(albumRelDir, t.file),
      title: t.title,
      track: t.track,
      musicbrainz_recording_id: t.musicbrainz_recording_id,
      size_bytes: t.size_bytes
    };
  });
  return {
    source: typeof raw.source === 'string' ? raw.source : 'CD',
    ingested_at: typeof raw.ingested_at === 'string' ? raw.ingested_at : new Date().toISOString(),
    drive: raw.drive,
    musicbrainz_album_id: raw.musicbrainz_album_id,
    accuraterip: raw.accuraterip,
    artist: raw.artist,
    album: raw.album,
    tracks
  };
}

/**
 * Sweep MUSIC_ROOT/shared for `.ingest.json` sidecars and record each album's
 * provenance. Each file is consumed (renamed) so repeat sweeps are no-ops; a
 * malformed sidecar is set aside (`.bad`) without aborting the rest of the run.
 */
export function processIngestSidecars(db: Db): SweepResult {
  const root = normalize(musicRoot());
  const result: SweepResult = { processed: 0, inserted: 0, skipped: 0, failed: 0 };

  for (const sidecarPath of findSidecars(join(root, 'shared'))) {
    const albumRelDir = relative(root, dirname(sidecarPath)); // e.g. shared/Artist/Album
    try {
      const raw = JSON.parse(readFileSync(sidecarPath, 'utf8'));
      const payload = sidecarToPayload(raw, albumRelDir);
      const r = ingestAlbum(db, payload);
      result.inserted += r.inserted;
      result.skipped += r.skipped;
      result.processed++;
      try { renameSync(sidecarPath, sidecarPath + '.done'); } catch { /* best-effort */ }
    } catch (e) {
      result.failed++;
      console.warn(`ingest: setting aside malformed sidecar ${sidecarPath}.bad —`, e);
      try { renameSync(sidecarPath, sidecarPath + '.bad'); } catch { /* best-effort */ }
    }
  }

  return result;
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;

const SWEEP_INTERVAL_MS = 5 * 60 * 1000; // every 5 minutes

/** Sweep CD-ingest sidecars on boot and every 5 minutes thereafter, rebuilding
 *  the pool membership index whenever a sweep changed provenance (or the index
 *  is empty, e.g. first boot after deploy). */
export function startIngestSweep(): void {
  if (sweepTimer) return;
  const run = async () => {
    try {
      const db = getDb();
      const r = processIngestSidecars(db);
      const empty = (db.prepare('SELECT count(*) AS c FROM pool_album').get() as { c: number }).c === 0;
      if (r.inserted > 0 || r.failed > 0 || empty) {
        await rebuildMembership(db);
      }
    } catch (e) {
      console.error('ingest: sweep cycle failed —', e);
    }
  };
  void run();
  sweepTimer = setInterval(() => void run(), SWEEP_INTERVAL_MS);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
}
