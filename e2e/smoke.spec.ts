import { test, expect } from '@playwright/test';

/**
 * E2E smoke suite — does NOT require Navidrome to be running.
 * Seeded credentials: username=e2eadmin  password=e2epassword1
 * Assertions are intentionally limited to navigation chrome and form errors,
 * never on library content (which requires Navidrome).
 */

const CREDS = { username: 'e2eadmin', password: 'e2epassword1' };

/** Log in with the seeded admin creds and land on /. */
async function login(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.fill('input[name="username"]', CREDS.username);
  await page.fill('input[name="password"]', CREDS.password);
  // The login button has no explicit type attribute; match by text instead.
  await page.click('button.btn-primary');
  await page.waitForURL('/');
}

// ---------------------------------------------------------------------------
// 1. Unauthenticated / redirects to /login
// ---------------------------------------------------------------------------
test('unauthenticated / redirects to /login', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
});

// ---------------------------------------------------------------------------
// 2. Wrong password shows error message
// ---------------------------------------------------------------------------
test('login with wrong password shows error', async ({ page }) => {
  await page.goto('/login');
  await page.fill('input[name="username"]', CREDS.username);
  await page.fill('input[name="password"]', 'wrongpassword');
  // The login button has no explicit type attribute; match by class.
  await page.click('button.btn-primary');
  await expect(page.locator('p').filter({ hasText: 'Invalid username or password.' })).toBeVisible();
});

// ---------------------------------------------------------------------------
// 3. Correct creds land on / and nav shows username
// ---------------------------------------------------------------------------
test('login with correct creds lands on home and nav shows username', async ({ page }) => {
  await login(page);
  // Home may show a load-error block because Navidrome is absent — that's fine.
  // Assert only that the authenticated nav bar rendered with the username.
  // Desktop: username appears in the account button in the top nav.
  await expect(page.locator('.account-btn .username').filter({ hasText: CREDS.username })).toBeVisible();
});

// ---------------------------------------------------------------------------
// 4. /signup without token shows invalid-invite message
// ---------------------------------------------------------------------------
test('/signup without token shows invalid-invite message', async ({ page }) => {
  await page.goto('/signup');
  await expect(
    page.locator('p').filter({ hasText: /invalid.*expired.*already used/i })
  ).toBeVisible();
});

// ---------------------------------------------------------------------------
// 5. /stations renders the create form when logged in
// ---------------------------------------------------------------------------
test('/stations renders create form when logged in', async ({ page }) => {
  await login(page);
  await page.goto('/stations');
  // The create form has a placeholder on the input and a Create button.
  await expect(page.locator('form.create input.input')).toBeVisible();
  await expect(page.locator('form.create button.btn-primary')).toBeVisible();
});

// ---------------------------------------------------------------------------
// 6. Logout returns to /login
// ---------------------------------------------------------------------------
test('logout returns to /login', async ({ page }) => {
  await login(page);
  // Sign out now lives in the account menu — open the menu first, then click.
  await page.click('button[aria-label="Account menu"]');
  await page.click('button[aria-label="Sign out"]');
  await expect(page).toHaveURL(/\/login/);
});

// ---------------------------------------------------------------------------
// 7. Creating a station works — REQUIRES hydration (client-side JS).
//    This guards against CSP/bootstrap regressions that kill all interactivity
//    while leaving server-rendered pages looking healthy.
// ---------------------------------------------------------------------------
test('creating a station works (requires hydration)', async ({ page }) => {
  await login(page);
  await page.goto('/stations');
  const name = `e2e-station-${Date.now()}`;
  await page.fill('form.create input.input', name);
  await page.click('form.create button.btn-primary');
  await expect(page.locator('.row .name').filter({ hasText: name })).toBeVisible({ timeout: 5000 });
});

// ---------------------------------------------------------------------------
// 8. /library hub renders all seven tiles including Upload and Shared pool
// ---------------------------------------------------------------------------
test('/library hub renders all seven tiles including Upload when logged in', async ({ page }) => {
  await login(page);
  await page.goto('/library');
  // The hub must render all seven tile labels.
  for (const label of ['Albums', 'Artists', 'Playlists', 'Stations', 'Genres', 'Upload', 'Shared pool']) {
    await expect(page.locator('.tile-label').filter({ hasText: label })).toBeVisible();
  }
});

// ---------------------------------------------------------------------------
// 9. No CSP violations during login + home render
// ---------------------------------------------------------------------------
test('hydration runs without CSP violations', async ({ page }) => {
  const cspErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.text().includes('Refused to')) cspErrors.push(msg.text());
  });
  await login(page);
  expect(cspErrors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 10. /account/options renders both settings for the seeded admin
// ---------------------------------------------------------------------------
test('/account/options renders playlist suggestions and crossfade settings', async ({ page }) => {
  await login(page);
  await page.goto('/account/options');
  // Toggle for playlist suggestions
  await expect(page.locator('button[aria-label="Toggle playlist suggestions"]')).toBeVisible();
  // Crossfade select
  await expect(page.locator('select#crossfade-select')).toBeVisible();
});

// ---------------------------------------------------------------------------
// Player: rapid play/pause spam stability (the C1 oscillation bug as an e2e).
//
// SKIPPED — genuinely untestable in this smoke harness: the player bar only
// renders when a track is loaded ($player.current), which requires real audio
// from Navidrome. Without Navidrome there is no audio element to drive, so a
// real play/pause-spam gesture cannot be exercised end-to-end here. We do NOT
// fake it. The oscillation invariant is covered at the unit/integration level:
//   - controller.test.ts › C1 oscillation (rapid pause/unpause)
//   - integration.test.ts › Critical 1: authoritative pause/play reflects to store
// When a Navidrome-backed e2e environment exists, un-skip and: log in, play a
// track, then hammer the play/pause button ~6× and assert the icon settles to a
// single stable state with no flicker.
// ---------------------------------------------------------------------------
test.skip('player: rapid play/pause spam stability (needs Navidrome for audio)', async () => {
  // Intentionally empty — see the comment above. Covered by unit + integration.
});

// ---------------------------------------------------------------------------
// 11. Account menu contains "Options" and no inline Playlist suggestions toggle
// ---------------------------------------------------------------------------
test('account menu has Options link and no inline playlist-suggestions toggle', async ({ page }) => {
  await login(page);
  // Open the account menu
  await page.click('button[aria-label="Account menu"]');
  // "Options" link must be present
  await expect(page.locator('[role="menu"] a').filter({ hasText: 'Options' })).toBeVisible();
  // No inline "Playlist suggestions" toggle row in the menu
  await expect(
    page.locator('[role="menu"]').filter({ hasText: 'Playlist suggestions' })
  ).toHaveCount(0);
});
