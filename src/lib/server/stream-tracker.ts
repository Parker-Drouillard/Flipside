/**
 * In-flight stream accounting for zero-downtime ("connection-drained") deploys.
 *
 * The blue-green deploy must NOT stop an instance while it is still streaming
 * audio to someone — that would pause their music. So the stream route wraps its
 * proxied body with `trackStream`, which counts active responses; the deploy
 * script polls `/healthz` (which reports `activeStreamCount()`) and only stops the
 * old instance once it has drained to zero.
 *
 * Plain process-local counter (one per instance) — exactly what we want, since we
 * drain per-instance.
 */

let active = 0;

/** Current number of in-flight proxied streams on THIS instance. */
export function activeStreamCount(): number {
  return active;
}

/** Test seam. */
export function _resetStreamCountForTests(): void {
  active = 0;
}

/**
 * Wrap a proxied response body so the active-stream counter is incremented while
 * it is being read and decremented exactly once when it finishes, errors, or is
 * cancelled (client disconnect). Returns the original value unchanged when there
 * is no body to track (null/undefined).
 */
export function trackStream(body: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> | null {
  if (!body) return body;

  active++;
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    active = Math.max(0, active - 1);
  };

  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          finish();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        finish();
        controller.error(err);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    }
  });
}
