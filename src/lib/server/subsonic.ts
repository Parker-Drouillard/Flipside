import { createHash, randomBytes } from 'node:crypto';
import { decryptSecret, secretKey } from './crypto';
import type { SessionUser } from './auth';

export interface SubsonicSong {
  id: string;
  title: string;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  duration?: number;
  coverArt?: string;
  track?: number;
  year?: number;
  genre?: string;
  musicBrainzId?: string;
  path?: string;
  /** Source container/codec, e.g. 'flac' | 'mp3' — used to tell if lossless is available. */
  suffix?: string;
  /** Source bitrate in kbps. */
  bitRate?: number;
}

/** Per-user streaming fidelity tiers. */
export type StreamQuality = 'lossless' | 'high' | 'saver';

const STREAM_QUALITIES: StreamQuality[] = ['lossless', 'high', 'saver'];

/** Resolve the effective quality: a valid per-request override wins, else the
 *  stored per-user setting, else the 'high' default. */
export function pickQuality(stored?: string | null, override?: string | null): StreamQuality {
  if (override && STREAM_QUALITIES.includes(override as StreamQuality)) return override as StreamQuality;
  if (stored && STREAM_QUALITIES.includes(stored as StreamQuality)) return stored as StreamQuality;
  return 'high';
}

/** Map a quality tier to Subsonic `stream` transcoding params. */
export function streamParamsForQuality(q: StreamQuality): { format?: string; maxBitRate?: string } {
  switch (q) {
    case 'lossless':
      return { format: 'raw' }; // untouched original (FLAC stays lossless)
    case 'saver':
      return { format: 'mp3', maxBitRate: '128' };
    case 'high':
    default:
      return { format: 'mp3', maxBitRate: '320' };
  }
}

export interface SubsonicAlbum {
  id: string;
  name: string;
  artist?: string;
  artistId?: string;
  coverArt?: string;
  songCount?: number;
  year?: number;
  genre?: string;
  song?: SubsonicSong[];
}

export interface SubsonicArtist {
  id: string;
  name: string;
  coverArt?: string;
  albumCount?: number;
  album?: SubsonicAlbum[];
}

export type AlbumListType = 'newest' | 'recent' | 'frequent' | 'random' | 'alphabeticalByName';

export interface SubsonicPlaylist {
  id: string;
  name: string;
  songCount?: number;
  duration?: number;
  song?: SubsonicSong[];
}

export class SubsonicClient {
  constructor(
    private baseUrl: string,
    private user: string,
    private password: string
  ) {}

  private authParams(): URLSearchParams {
    const salt = randomBytes(8).toString('hex');
    const token = createHash('md5').update(this.password + salt).digest('hex');
    return new URLSearchParams({
      u: this.user, t: token, s: salt,
      v: '1.16.1', c: 'flipside', f: 'json'
    });
  }

  private url(endpoint: string, params: Record<string, string> = {}): string {
    const qs = this.authParams();
    for (const [k, v] of Object.entries(params)) qs.set(k, v);
    return `${this.baseUrl}/rest/${endpoint}?${qs}`;
  }

  private async call(endpoint: string, params: Record<string, string> = {}): Promise<any> {
    const res = await fetch(this.url(endpoint, params));
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${endpoint}`);
    let parsed: any;
    try {
      parsed = await res.json();
    } catch {
      throw new Error(`Non-JSON response from ${endpoint}`);
    }
    const body = parsed['subsonic-response'];
    if (body.status !== 'ok') {
      throw new Error(body.error?.message ?? `Subsonic error on ${endpoint}`);
    }
    return body;
  }

  async ping(): Promise<void> {
    await this.call('ping');
  }

  /** Artists grouped A-Z, flattened. Optionally scoped to one library. */
  async getArtists(musicFolderId?: string): Promise<SubsonicArtist[]> {
    const body = await this.call('getArtists', musicFolderId ? { musicFolderId } : {});
    return (body.artists?.index ?? []).flatMap((ix: any) => ix.artist ?? []);
  }

  async getArtist(id: string): Promise<SubsonicArtist> {
    return (await this.call('getArtist', { id })).artist;
  }

  async getAlbum(id: string): Promise<SubsonicAlbum> {
    return (await this.call('getAlbum', { id })).album;
  }

  /** type: 'newest' | 'recent' | 'frequent' | 'random' | 'alphabeticalByName'.
   *  Optionally scoped to one Navidrome library via musicFolderId. */
  async getAlbumList(type: AlbumListType, size = 40, offset = 0, musicFolderId?: string): Promise<SubsonicAlbum[]> {
    const params: Record<string, string> = { type, size: String(size), offset: String(offset) };
    if (musicFolderId) params.musicFolderId = musicFolderId;
    const body = await this.call('getAlbumList2', params);
    return body.albumList2?.album ?? [];
  }

  async search(query: string, musicFolderId?: string): Promise<{ artist?: SubsonicArtist[]; album?: SubsonicAlbum[]; song?: SubsonicSong[] }> {
    const params: Record<string, string> = { query, artistCount: '10', albumCount: '15', songCount: '30' };
    if (musicFolderId) params.musicFolderId = musicFolderId;
    const body = await this.call('search3', params);
    return body.searchResult3 ?? {};
  }

  /** Random sample of the library — the station candidate pool. Max 500 per Subsonic API. */
  async getRandomSongs(size = 300, musicFolderId?: string): Promise<SubsonicSong[]> {
    const params: Record<string, string> = { size: String(Math.min(500, size)) };
    if (musicFolderId) params.musicFolderId = musicFolderId;
    const body = await this.call('getRandomSongs', params);
    return body.randomSongs?.song ?? [];
  }

  async getSong(id: string): Promise<SubsonicSong> {
    return (await this.call('getSong', { id })).song;
  }

  /**
   * Signed stream URL. With no opts Navidrome serves the original file; pass
   * `format`/`maxBitRate` (e.g. from streamParamsForQuality) to transcode on the
   * fly. `format: 'raw'` forces the untouched original (lossless for a FLAC).
   */
  streamUrl(id: string, opts: { format?: string; maxBitRate?: string } = {}): string {
    const params: Record<string, string> = { id };
    if (opts.format) params.format = opts.format;
    if (opts.maxBitRate) params.maxBitRate = opts.maxBitRate;
    return this.url('stream', params);
  }

  coverArtUrl(id: string, size = 300): string {
    return this.url('getCoverArt', { id, size: String(size) });
  }

  /** Incremental global scan. Requires a Navidrome ADMIN account (per-library scans don't exist in 0.58). */
  async startScan(): Promise<void> {
    await this.call('startScan', { fullScan: 'false' });
  }

  // ── Playlists ──────────────────────────────────────────────────────────

  async getPlaylists(): Promise<SubsonicPlaylist[]> {
    const body = await this.call('getPlaylists');
    return body.playlists?.playlist ?? [];
  }

  async getPlaylist(id: string): Promise<SubsonicPlaylist> {
    const body = await this.call('getPlaylist', { id });
    const playlist = body.playlist;
    // Subsonic returns songs under `entry`; normalise to `song` for all consumers.
    playlist.song = playlist.entry ?? [];
    delete playlist.entry;
    return playlist;
  }

  async createPlaylist(name: string): Promise<SubsonicPlaylist> {
    const body = await this.call('createPlaylist', { name });
    return body.playlist;
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.call('deletePlaylist', { id });
  }

  async addToPlaylist(id: string, songId: string): Promise<void> {
    await this.call('updatePlaylist', { playlistId: id, songIdToAdd: songId });
  }

  async removeFromPlaylist(id: string, index: number): Promise<void> {
    await this.call('updatePlaylist', { playlistId: id, songIndexToRemove: String(index) });
  }

  async renamePlaylist(id: string, name: string): Promise<void> {
    await this.call('updatePlaylist', { playlistId: id, name });
  }

  // ── Genres ─────────────────────────────────────────────────────────────

  async getGenres(): Promise<Array<{ value: string; albumCount: number }>> {
    const body = await this.call('getGenres');
    return body.genres?.genre ?? [];
  }

  async getAlbumsByGenre(genre: string, size = 40, offset = 0, musicFolderId?: string): Promise<SubsonicAlbum[]> {
    const params: Record<string, string> = { type: 'byGenre', genre, size: String(size), offset: String(offset) };
    if (musicFolderId) params.musicFolderId = musicFolderId;
    const body = await this.call('getAlbumList2', params);
    return body.albumList2?.album ?? [];
  }

  // ── Favourites + scrobble ────────────────────────────────────────────────
  // Subsonic annotations (star/rating/play-count) are per-user, keyed to the
  // authenticated account — so these are naturally isolated per member.

  async star(id: string): Promise<void> {
    await this.call('star', { id });
  }

  async unstar(id: string): Promise<void> {
    await this.call('unstar', { id });
  }

  async getStarred2(): Promise<{ song?: SubsonicSong[]; album?: SubsonicAlbum[]; artist?: SubsonicArtist[] }> {
    const body = await this.call('getStarred2');
    return body.starred2 ?? {};
  }

  /** Record a play. submission=false is a "now playing" ping; true (default) counts the play. */
  async scrobble(id: string, opts: { submission?: boolean; time?: number } = {}): Promise<void> {
    const params: Record<string, string> = { id };
    if (opts.submission !== undefined) params.submission = String(opts.submission);
    if (opts.time !== undefined) params.time = String(opts.time);
    await this.call('scrobble', params);
  }

  // ── Lyrics ─────────────────────────────────────────────────────────────

  /** OpenSubsonic getLyricsBySongId — returns the first synced entry, else the first
   *  unsynced entry, else null.  Each line's `start` (ms) maps to `startMs`; null for
   *  unsynced lines that carry no timestamp. */
  async getLyricsBySongId(id: string): Promise<LyricsResult | null> {
    const body = await this.call('getLyricsBySongId', { id });
    const entries: RawLyricsEntry[] = body.lyricsList?.structuredLyrics ?? [];
    if (entries.length === 0) return null;
    const pick = entries.find((e) => e.synced) ?? entries[0];
    return {
      synced: pick.synced,
      lines: (pick.line ?? []).map((l) => ({
        startMs: pick.synced ? (l.start ?? null) : null,
        text: l.value,
      })),
    };
  }
}

// ── Lyrics types ──────────────────────────────────────────────────────────

interface RawLyricsEntry {
  lang?: string;
  synced: boolean;
  line?: Array<{ start?: number; value: string }>;
}

export interface LyricsResult {
  synced: boolean;
  lines: Array<{ startMs: number | null; text: string }>;
}

/** Build a client for the logged-in user's paired Navidrome account. */
export function subsonicFor(user: SessionUser): SubsonicClient {
  const base = process.env.NAVIDROME_URL ?? 'http://localhost:4533';
  return new SubsonicClient(base, user.navUser, decryptSecret(user.navPasswordEnc, secretKey()));
}
