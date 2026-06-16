/** Temperature-controlled weighted sampling with guardrails (spec §4). */
export interface Candidate {
  id: string;
  artist: string | null;
  effectiveScore: number; // 0..1
  banned: boolean;
}

export interface PickOpts {
  temperature: number;          // 0.05 (greedy) .. 2 (near-uniform)
  recentIds: Set<string>;       // no-repeat window (last ~30 served)
  lastArtist: string | null;    // artist spacing
  rng: () => number;            // injected for determinism
}

/** Floor: every eligible track keeps at least this fraction of the mean weight. */
const FLOOR_FRACTION = 0.05;

export function pickNext(candidates: Candidate[], opts: PickOpts): Candidate | null {
  let pool = candidates.filter((c) => !c.banned && !opts.recentIds.has(c.id));
  if (pool.length === 0) return null;

  const spaced = opts.lastArtist
    ? pool.filter((c) => (c.artist ?? '').trim().toLowerCase() !== opts.lastArtist!.trim().toLowerCase())
    : pool;
  if (spaced.length > 0) pool = spaced;

  const weights = pool.map((c) => Math.exp(c.effectiveScore / opts.temperature));
  const mean = weights.reduce((a, b) => a + b, 0) / weights.length;
  const floored = weights.map((w) => Math.max(w, mean * FLOOR_FRACTION));

  const total = floored.reduce((a, b) => a + b, 0);
  let roll = opts.rng() * total;
  for (let i = 0; i < pool.length; i++) {
    roll -= floored[i];
    if (roll <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}
