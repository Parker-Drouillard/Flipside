/**
 * Shared de-duplication for browse/search views.
 *
 * The same track can land in the pool (or a user's accessible libraries) more
 * than once — uploaded twice, shared twice, or present in two audio qualities
 * (e.g. a FLAC and an MP3 of the same song). We collapse those to a single UI
 * entry WITHOUT touching files on disk: the highest-quality copy is kept as the
 * canonical entry, and the per-user `stream_quality` transcoding still applies
 * to whatever we play. See plan item 1.
 */

export interface DedupeSong {
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  musicBrainzId?: string;
  suffix?: string;
  bitRate?: number;
  size?: number;
}

export interface DedupeAlbum {
  id: string;
  name?: string;
  artist?: string;
  coverArt?: string;
}

const LOSSLESS_SUFFIXES = new Set(['flac', 'wav', 'alac', 'aiff', 'ape', 'wv']);

const norm = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();

/** Case/space-insensitive album identity (artist|album). */
export function albumKey(artist: string | null | undefined, album: string | null | undefined): string {
  return `${norm(artist)}|${norm(album)}`;
}

/**
 * Identity for a song. Prefers the MusicBrainz recording id (stable across
 * re-tags and re-encodes); otherwise artist|title|album plus a coarse duration
 * bucket so two genuinely different same-named tracks aren't merged, while two
 * quality variants of the same recording (whose durations match to the second)
 * are. Bucket = whole seconds, ±1s tolerance handled by callers via rounding.
 */
export function songKey(song: DedupeSong): string {
  if (song.musicBrainzId) return `mb:${song.musicBrainzId.trim().toLowerCase()}`;
  const dur = Number.isFinite(song.duration) ? Math.round(Number(song.duration)) : '';
  return `${norm(song.artist)}|${norm(song.title)}|${norm(song.album)}|${dur}`;
}

/** The quality-bearing fields of a copy: format suffix, bitrate, and byte size. */
export type QualityInfo = Pick<DedupeSong, 'suffix' | 'bitRate' | 'size'>;

/**
 * Order two copies by fidelity: lossless > bitrate > size. Returns >0 when `a`
 * is higher-fidelity than `b`, <0 when lower, 0 when of equal rank. Shared by
 * the display layer (which copy to show) and the storage layer (whether an
 * incoming copy should upgrade & supersede an existing one).
 */
export function compareQuality(a: QualityInfo, b: QualityInfo): number {
  const al = LOSSLESS_SUFFIXES.has(norm(a.suffix));
  const bl = LOSSLESS_SUFFIXES.has(norm(b.suffix));
  if (al !== bl) return al ? 1 : -1;
  const ab = a.bitRate ?? 0;
  const bb = b.bitRate ?? 0;
  if (ab !== bb) return ab > bb ? 1 : -1;
  const asz = a.size ?? 0;
  const bsz = b.size ?? 0;
  if (asz !== bsz) return asz > bsz ? 1 : -1;
  return 0;
}

/**
 * True when `incoming` is a meaningful fidelity gain over `existing` and should
 * upgrade & supersede it on disk. Unlike {@link compareQuality} this ignores the
 * byte-size tiebreak: superseding deletes a file, so a same-format re-rip whose
 * bytes merely jitter must NOT trigger churn — only lossless-over-lossy or a
 * genuinely higher bitrate counts.
 */
export function isQualityUpgrade(incoming: QualityInfo, existing: QualityInfo): boolean {
  const il = LOSSLESS_SUFFIXES.has(norm(incoming.suffix));
  const el = LOSSLESS_SUFFIXES.has(norm(existing.suffix));
  if (il !== el) return il;
  return (incoming.bitRate ?? 0) > (existing.bitRate ?? 0);
}

/** True when `a` is a higher-fidelity copy than `b` (lossless > bitrate > size). */
function higherQuality(a: DedupeSong, b: DedupeSong): boolean {
  return compareQuality(a, b) > 0;
}

/**
 * Collapse duplicate songs by identity, keeping the highest-quality copy as the
 * canonical entry. Order of the first occurrence of each key is preserved.
 */
export function dedupeSongs<T extends DedupeSong>(songs: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  const order: string[] = [];
  for (const s of songs) {
    const k = songKey(s);
    const existing = byKey.get(k);
    if (!existing) {
      byKey.set(k, s);
      order.push(k);
    } else if (higherQuality(s, existing)) {
      byKey.set(k, s);
    }
  }
  return order.map((k) => byKey.get(k)!);
}

/**
 * Collapse duplicate albums by identity, preferring the entry that actually has
 * cover art. First-occurrence order is preserved.
 */
export function dedupeAlbums<T extends DedupeAlbum>(albums: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  const order: string[] = [];
  for (const a of albums) {
    const k = albumKey(a.artist, a.name);
    const existing = byKey.get(k);
    if (!existing) {
      byKey.set(k, a);
      order.push(k);
    } else if (!existing.coverArt && a.coverArt) {
      byKey.set(k, a);
    }
  }
  return order.map((k) => byKey.get(k)!);
}
