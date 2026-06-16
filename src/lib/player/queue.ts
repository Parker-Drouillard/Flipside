export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  coverArtId: string;
  /** Source container/codec (e.g. 'flac', 'mp3') — drives the player quality badge. Optional. */
  suffix?: string;
}

export class Queue {
  private _tracks: Track[] = [];
  private _index = -1;

  get tracks(): readonly Track[] { return this._tracks; }
  get index(): number { return this._index; }
  get current(): Track | null { return this._tracks[this._index] ?? null; }

  setQueue(tracks: Track[], startIndex = 0): void {
    this._tracks = [...tracks];
    this._index = tracks.length ? Math.max(0, Math.min(startIndex, tracks.length - 1)) : -1;
  }

  next(): Track | null {
    if (this._index + 1 >= this._tracks.length) return null;
    this._index += 1;
    return this.current;
  }

  prev(): Track | null {
    if (this._index <= 0) return null;
    this._index -= 1;
    return this.current;
  }

  addNext(track: Track): void {
    this._tracks.splice(this._index + 1, 0, track);
  }

  append(track: Track): void {
    this._tracks.push(track);
  }

  clear(): void {
    this._tracks = [];
    this._index = -1;
  }
}
