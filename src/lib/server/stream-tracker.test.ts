import { describe, it, expect, beforeEach } from 'vitest';
import { trackStream, activeStreamCount, _resetStreamCountForTests } from './stream-tracker';

function sourceOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(chunks[i++]);
      else controller.close();
    }
  });
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  try {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

describe('stream-tracker', () => {
  beforeEach(() => _resetStreamCountForTests());

  it('counts a stream as active while reading and clears it on completion', async () => {
    const wrapped = trackStream(sourceOf([new Uint8Array([1, 2, 3])]))!;
    expect(activeStreamCount()).toBe(1); // counted as soon as wrapped
    await drain(wrapped);
    expect(activeStreamCount()).toBe(0);
  });

  it('decrements on cancel (client disconnect)', async () => {
    const wrapped = trackStream(sourceOf([new Uint8Array([1])]))!;
    expect(activeStreamCount()).toBe(1);
    await wrapped.cancel('gone');
    expect(activeStreamCount()).toBe(0);
  });

  it('tracks multiple concurrent streams', async () => {
    const a = trackStream(sourceOf([new Uint8Array([1])]))!;
    const b = trackStream(sourceOf([new Uint8Array([2])]))!;
    expect(activeStreamCount()).toBe(2);
    await drain(a);
    expect(activeStreamCount()).toBe(1);
    await drain(b);
    expect(activeStreamCount()).toBe(0);
  });

  it('passes through a null body untracked', () => {
    expect(trackStream(null)).toBeNull();
    expect(activeStreamCount()).toBe(0);
  });

  it('never goes negative', async () => {
    const wrapped = trackStream(sourceOf([new Uint8Array([1])]))!;
    await drain(wrapped);
    await wrapped.cancel('again'); // double-finish is a no-op
    expect(activeStreamCount()).toBe(0);
  });
});
