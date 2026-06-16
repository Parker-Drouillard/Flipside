import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { reportDiagnostic, _setDiagDepsForTests } from './diagnostics';

// vitest runs in the 'node' environment (no DOM), so stub the one browser global
// reportDiagnostic needs: document.visibilityState. Control the clock + capture
// sends via injected deps.
describe('reportDiagnostic', () => {
  let sent: string[];
  let clock: number;

  beforeEach(() => {
    sent = [];
    clock = 0;
    (globalThis as unknown as { document: unknown }).document = { visibilityState: 'visible' };
    _setDiagDepsForTests({ now: () => clock, send: (b) => sent.push(b) });
  });
  afterEach(() => {
    _setDiagDepsForTests(null);
    delete (globalThis as unknown as { document?: unknown }).document;
  });

  it('beacons a payload tagged with visibilityState + context', () => {
    const ok = reportDiagnostic('stall', { source: 'queue', trackId: 't1', positionSec: 95, queueIndex: 2, detail: 'x' });
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    const body = JSON.parse(sent[0]);
    expect(body).toMatchObject({ event: 'stall', source: 'queue', trackId: 't1', positionSec: 95, queueIndex: 2, detail: 'x' });
    expect(typeof body.visibility).toBe('string'); // jsdom → 'visible'
  });

  it('dedupes identical event+track within the dedupe window', () => {
    expect(reportDiagnostic('stall', { trackId: 't1' })).toBe(true);
    clock += 5_000; // within 10s window
    expect(reportDiagnostic('stall', { trackId: 't1' })).toBe(false);
    clock += 6_000; // now past the window
    expect(reportDiagnostic('stall', { trackId: 't1' })).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('does not dedupe different events or different tracks', () => {
    expect(reportDiagnostic('stall', { trackId: 't1' })).toBe(true);
    expect(reportDiagnostic('play_rejected', { trackId: 't1' })).toBe(true);
    expect(reportDiagnostic('stall', { trackId: 't2' })).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it('rate-limits a flood within the rolling window', () => {
    let accepted = 0;
    for (let i = 0; i < 40; i++) {
      clock += 100; // distinct tracks so dedupe never triggers; stay within 60s window
      if (reportDiagnostic('stall', { trackId: `t${i}` })) accepted++;
    }
    expect(accepted).toBe(20); // MAX_PER_WINDOW
  });
});
