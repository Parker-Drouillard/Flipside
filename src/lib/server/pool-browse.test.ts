import { describe, it, expect } from 'vitest';
import { albumKey, partitionAlbums } from './pool-browse';

describe('albumKey', () => {
  it('normalises case and whitespace', () => {
    expect(albumKey('  The Band ', 'Greatest Hits')).toBe(albumKey('the band', 'GREATEST HITS'));
  });
  it('handles null artist/album', () => {
    expect(albumKey(null, null)).toBe('|');
  });
});

describe('partitionAlbums', () => {
  it('splits accessible albums by membership id set, not by tag strings', () => {
    const albums = [
      { id: 'A1', name: 'Hits', artist: 'Band' },
      { id: 'A2', name: 'Demos', artist: 'Band' }
    ] as any;
    const { shared, library } = partitionAlbums(albums, new Set(['A1']));
    expect(shared.map((a) => a.id)).toEqual(['A1']);
    expect(library.map((a) => a.id)).toEqual(['A2']);
  });
});
