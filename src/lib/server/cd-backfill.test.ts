import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { restoreSidecars, runBackfill } from './cd-backfill';

let db: Db;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'backfill-'));
  db = openDb(':memory:');
  process.env.MUSIC_ROOT = root;
  return () => rmSync(root, { recursive: true, force: true });
});

function writeSidecar(rel: string, name: string, body: string) {
  const dir = join(root, 'shared', rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), body);
}

const goodSidecar = JSON.stringify({
  source: 'CD', artist: 'Band', album: 'Album',
  tracks: [{ file: '01.flac', title: 'One', size_bytes: 1000 }]
});

describe('restoreSidecars', () => {
  it('renames .bad (and .done when asked) back to .ingest.json', () => {
    writeSidecar('Band/Album', '.ingest.json.bad', '{bad');
    writeSidecar('Other/Disc', '.ingest.json.done', goodSidecar);
    const restored = restoreSidecars(root, { includeDone: true });
    expect(restored).toHaveLength(2);
    expect(existsSync(join(root, 'shared/Band/Album/.ingest.json'))).toBe(true);
    expect(existsSync(join(root, 'shared/Other/Disc/.ingest.json'))).toBe(true);
  });

  it('leaves .done alone when includeDone is false', () => {
    writeSidecar('Other/Disc', '.ingest.json.done', goodSidecar);
    expect(restoreSidecars(root, { includeDone: false })).toHaveLength(0);
    expect(existsSync(join(root, 'shared/Other/Disc/.ingest.json.done'))).toBe(true);
  });
});

describe('runBackfill', () => {
  const fakeClient = { async getAlbumList() { return []; }, async getAlbum() { return { song: [] }; } } as any;

  it('restores a previously-bad sidecar, re-sweeps it into provenance, and reports counts', async () => {
    // Was set aside as malformed; now its content is valid (the fix landed).
    writeSidecar('Band/Album', '.ingest.json.bad', goodSidecar);
    // The track file must exist for the re-sweep to record it.
    writeFileSync(join(root, 'shared/Band/Album/01.flac'), 'x'.repeat(1000));

    const res = await runBackfill(db, fakeClient, {});
    expect(res.restored).toBe(1);
    expect(res.processed).toBe(1);
    expect(res.inserted).toBe(1);

    const prov = db.prepare("SELECT count(*) AS c FROM file_provenance WHERE source='cd'").get() as { c: number };
    expect(prov.c).toBe(1);
  });

  it('dry-run reports restorable sidecars without renaming or writing', async () => {
    writeSidecar('Band/Album', '.ingest.json.bad', goodSidecar);
    const res = await runBackfill(db, fakeClient, { dryRun: true });
    expect(res.restored).toBe(1);
    expect(res.inserted).toBe(0);
    expect(existsSync(join(root, 'shared/Band/Album/.ingest.json.bad'))).toBe(true); // untouched
    const prov = db.prepare('SELECT count(*) AS c FROM file_provenance').get() as { c: number };
    expect(prov.c).toBe(0);
  });
});
