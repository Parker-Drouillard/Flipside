import { test, expect } from '@playwright/test';
import NodeID3 from 'node-id3';

/**
 * E2E for the resumable (tus) upload path. Exercises the real /api/upload/tus
 * endpoint and @tus/server's handleWeb wiring end-to-end through the browser tus
 * client — a tiny mp3 round-trips to "done".
 *
 * Uploads to the SHARED pool to avoid personal-library provisioning, which would
 * call Navidrome (absent in this harness). The >100 MB chunked + forced-disconnect
 * resume case is a manual acceptance item (docs/design/notes/upload-acceptance.md).
 */

const CREDS = { username: 'e2eadmin', password: 'e2epassword1' };

async function login(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.fill('input[name="username"]', CREDS.username);
  await page.fill('input[name="password"]', CREDS.password);
  await page.click('button.btn-primary');
  await page.waitForURL('/');
}

/** Minimal valid MP3 with title/artist tags so finalize doesn't ask for tags. */
function taggedMp3(): Buffer {
  const frame = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]);
  return NodeID3.write({ title: 'E2E Song', artist: 'E2E Artist', album: 'E2E Album' }, frame) as Buffer;
}

test('tus upload: a small mp3 round-trips to done through the resumable endpoint', async ({ page }) => {
  await login(page);
  await page.goto('/upload');

  // Shared pool avoids the personal-library provisioning path (needs Navidrome).
  await page.click('input[type="radio"][value="shared"]');

  // The "Choose files" input is the one carrying an accept filter (the folder
  // picker has none). Feed it a small in-memory mp3.
  await page.setInputFiles('input[type="file"][accept]', {
    name: 'e2e.mp3',
    mimeType: 'audio/mpeg',
    buffer: taggedMp3()
  });

  await page.click('button.btn-primary:has-text("Upload all")');

  await expect(page.locator('.row .status').filter({ hasText: 'done' })).toBeVisible({ timeout: 20_000 });
});
