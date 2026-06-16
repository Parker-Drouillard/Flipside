import { describe, it, expect } from 'vitest';
import { Queue, type Track } from './queue';

const t = (id: string): Track => ({ id, title: id, artist: 'a', album: 'al', durationSec: 100, coverArtId: id });

describe('Queue', () => {
  it('starts empty with no current track', () => {
    const q = new Queue();
    expect(q.current).toBeNull();
    expect(q.next()).toBeNull();
  });

  it('plays through a set queue', () => {
    const q = new Queue();
    q.setQueue([t('1'), t('2'), t('3')], 0);
    expect(q.current?.id).toBe('1');
    expect(q.next()?.id).toBe('2');
    expect(q.next()?.id).toBe('3');
    expect(q.next()).toBeNull(); // end of queue
    expect(q.current?.id).toBe('3'); // stays on last track
  });

  it('starts mid-queue and goes backwards', () => {
    const q = new Queue();
    q.setQueue([t('1'), t('2'), t('3')], 2);
    expect(q.current?.id).toBe('3');
    expect(q.prev()?.id).toBe('2');
    expect(q.prev()?.id).toBe('1');
    expect(q.prev()).toBeNull(); // start of queue
  });

  it('queues a track to play next', () => {
    const q = new Queue();
    q.setQueue([t('1'), t('2')], 0);
    q.addNext(t('9'));
    expect(q.next()?.id).toBe('9');
    expect(q.next()?.id).toBe('2');
  });

  it('appends to the end', () => {
    const q = new Queue();
    q.setQueue([t('1')], 0);
    q.append(t('9'));
    expect(q.next()?.id).toBe('9');
  });

  it('clears', () => {
    const q = new Queue();
    q.setQueue([t('1')], 0);
    q.clear();
    expect(q.current).toBeNull();
    expect(q.tracks.length).toBe(0);
  });

  it('clamps negative start index to first track', () => {
    const q = new Queue();
    q.setQueue([t('1'), t('2')], -1);
    expect(q.current?.id).toBe('1');
  });
});
