# Phase 4: Go-Live Hardening & Release — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything spec §7/§8 requires for public release: first-run setup wizard, nightly backups, security headers, production TLS / Cloudflare Tunnel path, complete self-hoster documentation with `llms.txt`, CI, and a minimal e2e smoke suite.

**Architecture:** All server additions are small, self-contained modules wired through `hooks.server.ts` (backup scheduler, security headers, setup-redirect). Docs are the bulk of this phase. Two items remain owner decisions and are NOT in scope: the public project name and the license (both flagged in README).

---

### Task 1: Backup module + scheduler

**Files:**
- Create: `src/lib/server/backup.ts`
- Test: `src/lib/server/backup.test.ts`
- Modify: `src/hooks.server.ts` (start scheduler), `.env.example` (BACKUP_DIR/BACKUP_KEEP)

- [ ] **Step 1: Failing test** — `src/lib/server/backup.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from './db';
import { runBackup, pruneBackups } from './backup';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bak-'));
  return () => rmSync(dir, { recursive: true, force: true });
});

describe('runBackup', () => {
  it('produces a valid sqlite snapshot', async () => {
    const dbPath = join(dir, 'live.db');
    const db = openDb(dbPath);
    db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`).run();
    const out = await runBackup(db, dir);
    const copy = new Database(out, { readonly: true });
    expect((copy.prepare('SELECT COUNT(*) c FROM users').get() as any).c).toBe(1);
    copy.close();
  });
});

describe('pruneBackups', () => {
  it('keeps only the newest N backups', () => {
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `companion-2026-01-0${i + 1}T00-00-00.db`), 'x');
    pruneBackups(dir, 2);
    const left = readdirSync(dir).filter((f) => f.startsWith('companion-'));
    expect(left.length).toBe(2);
    expect(left.sort().pop()).toContain('2026-01-05');
  });

  it('ignores unrelated files', () => {
    writeFileSync(join(dir, 'notes.txt'), 'x');
    pruneBackups(dir, 1);
    expect(readdirSync(dir)).toContain('notes.txt');
  });
});
```

- [ ] **Step 2:** FAIL. **Step 3: Implementation** — `src/lib/server/backup.ts`:

```ts
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db';

const PREFIX = 'companion-';

/** Online snapshot via better-sqlite3's backup API. Returns the snapshot path. */
export async function runBackup(db: Db, backupDir: string): Promise<string> {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const out = join(backupDir, `${PREFIX}${stamp}.db`);
  await db.backup(out);
  return out;
}

export function pruneBackups(backupDir: string, keep: number): void {
  const backups = readdirSync(backupDir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith('.db'))
    .sort(); // ISO stamps sort chronologically
  for (const f of backups.slice(0, Math.max(0, backups.length - keep))) {
    unlinkSync(join(backupDir, f));
  }
}

let started = false;

/** Nightly backups; first run shortly after boot. Idempotent. */
export function startBackupScheduler(db: Db): void {
  if (started || process.env.BACKUP_DIR === '') return; // empty string disables
  started = true;
  const dir = process.env.BACKUP_DIR ?? './data/backups';
  const keep = Number(process.env.BACKUP_KEEP ?? '7') || 7;
  const tick = () =>
    runBackup(db, dir)
      .then(() => pruneBackups(dir, keep))
      .catch((e) => console.error('backup failed:', e?.message ?? e));
  setTimeout(tick, 60_000).unref?.();
  setInterval(tick, 24 * 3600_000).unref?.();
}
```

- [ ] **Step 4:** Wire in `src/hooks.server.ts`: import `getDb`/`startBackupScheduler`; call `startBackupScheduler(getDb())` at module scope AFTER the existing ORIGIN production assertion, guarded so it doesn't run during `npm run build` (`if (process.env.NODE_ENV !== 'test' && !process.env.BUILDING) ...` — SvelteKit sets nothing during build; module scope in hooks only executes at server RUNTIME, so a plain call is fine — confirm by checking `npm run build` doesn't create ./data). Add to `.env.example`:

```bash
# Directory for nightly SQLite backups (set empty to disable); how many to keep.
BACKUP_DIR=./data/backups
BACKUP_KEEP=7
```

- [ ] **Step 5:** 3 tests pass; full suite green; build clean. **Step 6: Commit** — `feat: nightly sqlite backups with retention`

---

### Task 2: Security headers

**Files:**
- Modify: `src/hooks.server.ts`

- [ ] **Step 1:** Extend `handle` to set response headers on every HTML/API response:

```ts
  const response = await resolve(event);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'same-origin');
  response.headers.set('X-Frame-Options', 'DENY');
  // CSP: self-hosted app, no third-party origins. unsafe-inline is required by
  // Svelte's inline styles in components; no inline/eval SCRIPT is allowed.
  response.headers.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'"
  );
  return response;
```

- [ ] **Step 2:** Verify with dev server: `curl -sI http://localhost:5173/login | grep -i 'content-security\|nosniff\|frame'` shows all headers; click through login/player in a browser (`npm run dev`) watching the console for CSP violations — fix only by adjusting the policy if a legitimate Svelte/Vite dev need appears (note dev-mode Vite may need looser rules; if so, apply the strict policy only when `!dev` using `$app/environment`'s `dev` flag, and verify via `npm run build && npm run preview` instead).
- [ ] **Step 3:** Full suite + build green. **Commit** — `feat: strict security headers on all responses`

---

### Task 3: First-run setup wizard

**Files:**
- Create: `src/routes/setup/+page.server.ts`, `src/routes/setup/+page.svelte`
- Modify: `src/hooks.server.ts` (redirect-to-setup guard)
- Test: extend `src/lib/server/db.test.ts`? No — wizard logic lives in the action; add `src/lib/server/setup.ts` with a testable core:

`src/lib/server/setup.ts`:

```ts
import type { Db } from './db';
import { createUser } from './auth';
import { encryptSecret, secretKey } from './crypto';

export function needsSetup(db: Db): boolean {
  return (db.prepare('SELECT COUNT(*) c FROM users').get() as { c: number }).c === 0;
}

/** Creates the first admin, paired with the Navidrome admin account (env creds). */
export async function createFirstAdmin(
  db: Db,
  input: { username: string; password: string; ndUser: string; ndPass: string }
): Promise<number> {
  if (!needsSetup(db)) throw new Error('setup already completed');
  if (input.password.length < 10) throw new Error('password must be at least 10 characters');
  return createUser(db, {
    username: input.username.trim().toLowerCase(),
    password: input.password,
    role: 'admin',
    navUser: input.ndUser,
    navPasswordEnc: encryptSecret(input.ndPass, secretKey())
  });
}
```

- [ ] **Step 1 (TDD):** `src/lib/server/setup.test.ts` — needsSetup true on empty db / false after; createFirstAdmin creates an admin row with encrypted pairing; second call throws /already completed/; short password rejected. (4 tests; set `process.env.SECRET_KEY` in beforeEach like crypto tests.)

- [ ] **Step 2: Wizard route.** `+page.server.ts`: load → `if (!needsSetup(getDb())) redirect(303, '/')`; return nothing. Action: read username/password/confirm; verify ND connectivity with the env admin creds before creating anything: `await ndAdmin().listLibraries()` inside try/catch → on failure `fail(502, { message: 'Cannot reach Navidrome with ND_ADMIN_USER/ND_ADMIN_PASS — check the env and that Navidrome is up.' })`; then `createFirstAdmin(db, { username, password, ndUser: process.env.ND_ADMIN_USER!, ndPass: process.env.ND_ADMIN_PASS! })`, create a session cookie exactly like login does, `redirect(303, '/')`. `+page.svelte`: glass card matching the signup page's structure — heading "First-run setup", explainer ("Creates the administrator account for this server, paired with the Navidrome admin from your .env"), username/password/confirm fields, error display.

- [ ] **Step 3: Hooks guard.** In `handle`, after resolving locals.user: if `needsSetup(getDb())` and the path is not `/setup` and doesn't start with `/_app` or `/favicon` or `/icons` or `/manifest`, `redirect(303, '/setup')`. Cache the needsSetup answer in a module-level boolean once it flips to false (`let setupDone = false; if (!setupDone) { if (needsSetup(...)) {...} else setupDone = true; }`) so steady-state requests skip the COUNT query.

- [ ] **Step 4:** Verify: with a FRESH `DATABASE_PATH`, dev server redirects `/` and `/login` to `/setup` (curl -L shows the setup page); after submitting (mock ND unreachable → shows the 502 message — acceptable to verify the failure path locally without ND). Existing dbs (any user present) never see /setup. Update `docs/DEPLOY.md`: both modes' "seed your companion login" sections now lead with the wizard ("open http://<server>/ — the first visit walks you through creating the admin"), keeping `scripts/create-admin.js` documented as the headless alternative.
- [ ] **Step 5:** Full suite + check + build. **Commit** — `feat: first-run setup wizard replacing manual seeding`

---

### Task 4: Production TLS + Cloudflare Tunnel deployment path

**Files:**
- Create: `Caddyfile.production`
- Modify: `docs/DEPLOY.md`, `docker-compose.yml` (comment pointing at the production file)

- [ ] **Step 1:** `Caddyfile.production`:

```
{$DOMAIN} {
	encode gzip
	header Strict-Transport-Security "max-age=31536000; includeSubDomains"
	reverse_proxy companion:3000
}
```

with a comment header explaining: mount it over /etc/caddy/Caddyfile and add `DOMAIN=music.example.com` + ports `443:443` to compose; Caddy auto-provisions Let's Encrypt certs (port 80 must also be published for the ACME challenge).

- [ ] **Step 2:** DEPLOY.md gains "## 7. Going public" with two sub-paths:
  - **A. Cloudflare Tunnel (recommended, no open ports):** create the tunnel in the Cloudflare dashboard, add a `cloudflared` service to compose (`image: cloudflare/cloudflared`, `command: tunnel run --token ${CF_TUNNEL_TOKEN}`, no ports) pointing the tunnel's public hostname at `http://caddy:80`; set ORIGIN to the public `https://` URL (Secure cookies flip on automatically); note the media-streaming gray-area caveat at large scale.
  - **B. Direct exposure:** swap in Caddyfile.production, publish 443 (+80 for ACME), set DOMAIN and ORIGIN, point DNS at the server.
  Both end with the same checklist: ORIGIN is https → cookies Secure; Navidrome still unreachable from outside; signup link only works with a fresh invite.
- [ ] **Step 3:** `docker compose config -q` still passes (no required changes to the default compose — production bits are opt-in documentation). **Commit** — `feat: production TLS config and cloudflare tunnel go-live path`

---

### Task 5: Documentation set + llms.txt

**Files:**
- Create: `llms.txt`, `SECURITY.md`, `CONTRIBUTING.md`, `docs/configuration.md`, `docs/architecture.md`, `docs/troubleshooting.md`
- Modify: `README.md` (link the new docs; "Docs" section)

- [ ] **Step 1:** `docs/configuration.md` — full env-var reference table generated by READING the actual code (grep `process.env.` across src/ and scripts/): every var, required/optional, default, what it controls, which mode needs it. Group: core (DATABASE_PATH, SECRET_KEY, ORIGIN), Navidrome (NAVIDROME_URL, ND_ADMIN_USER/PASS, ND_MUSIC_ROOT), filesystem (MUSIC_ROOT/MUSIC_PATH), backups (BACKUP_DIR/KEEP), plus Navidrome-side requirements (ND_SUBSONIC_DEFAULTREPORTREALPATH=true, version pin 0.58.0).
- [ ] **Step 2:** `docs/architecture.md` — condensed from the spec: the three-service diagram, account pairing, station engine in ~10 sentences (scoring/generalization/selection), upload + share/claim data flow, the four known limitations, link to docs/navidrome-api-reference.md and the full spec.
- [ ] **Step 3:** `docs/troubleshooting.md` — at minimum: login redirect loop (ORIGIN/Secure mismatch), 403 on login POST (ORIGIN ≠ browser URL), uploads accepted but never appear (scan pending, ND admin creds wrong, check `docker compose logs companion` for "scan trigger failed"), share/claim "no path" (DefaultReportRealPath not set), station "engine offline — shuffling" (Navidrome down), setup page won't go away (db volume wiped vs intended), where backups live.
- [ ] **Step 4:** `SECURITY.md` — threat model summary (invite-gated signup, session/token storage, upload validation, path guards, Navidrome isolation, what an attacker with a user account CAN do — fill their quota, see shared pool), reporting instructions (placeholder contact pointing at the repo issue tracker marked private-preferred), supported-versions note (latest release only).
- [ ] **Step 5:** `CONTRIBUTING.md` — dev setup (npm install, .env from example, needs a reachable Navidrome for full function; npm test / check / build), code conventions (server modules pure + DI, TDD expected, glass theme tokens, no emojis), how releases are cut.
- [ ] **Step 6:** `llms.txt` at repo root, following the llms.txt convention:

```
# Flipside

> Self-hosted multi-user music server companion: a PWA player with adaptive
> stations (per-station like/dislike learning), invite-only signup with automated
> Navidrome provisioning, in-app uploads with quotas, and a copy-based shared pool.
> Runs alongside a pinned, unmodified Navidrome which is never publicly exposed.

## Docs

- [README](README.md): overview, status, quick start
- [Deployment guide](docs/DEPLOY.md): both deployment modes, multi-user ops, going public
- [Configuration reference](docs/configuration.md): every environment variable
- [Architecture](docs/architecture.md): services, data flow, station engine
- [Troubleshooting](docs/troubleshooting.md): common failures and fixes
- [Security policy](SECURITY.md): threat model and reporting
- [Navidrome API notes](docs/navidrome-api-reference.md): verified internal-API contract (v0.58.0)

## Optional

- [Design spec](docs/design/specs/2026-06-10-music-system-design.md): full system design
- [Contributing](CONTRIBUTING.md): dev setup and conventions
```

- [ ] **Step 7:** README gains a Docs section linking all of the above. **Commit** — `docs: full self-hoster documentation set with llms.txt`

---

### Task 6: CI

**Files:**
- Create: `.forgejo/workflows/ci.yml`, `.github/workflows/ci.yml` (identical content)

- [ ] **Step 1:** Workflow (both paths, same YAML): on push + pull_request → ubuntu-latest, actions/checkout, actions/setup-node node 22 with npm cache, `npm ci`, `npm test`, `npm run check`, `npm run build`, `npm audit --omit=dev --audit-level=high`, then `docker build .` (in a separate job, continue-on-error: false; skip gracefully on runners without docker by `if: ${{ !env.ACT }}`? Keep simple: same job, and if Forgejo runners lack docker the job fails visibly — add a comment telling the operator they can delete the docker step).
- [ ] **Step 2:** Validate YAML (`npx yaml` or python). Note in CONTRIBUTING that CI runs on Forgejo Actions and GitHub Actions identically. **Commit** — `ci: test, typecheck, build, audit on every push`

---

### Task 7: Playwright e2e smoke (no Navidrome required)

**Files:**
- Create: `playwright.config.ts`, `e2e/smoke.spec.ts`
- Modify: `package.json` (script `test:e2e`, devDep @playwright/test)

- [ ] **Step 1:** `npm i -D @playwright/test && npx playwright install chromium` (if browser download is blocked in this environment, report DONE_WITH_CONCERNS and leave config + spec in place for CI).
- [ ] **Step 2:** `playwright.config.ts`: webServer block runs `DATABASE_PATH=./data/e2e.db SECRET_KEY=<64 a's> ORIGIN=http://localhost:43173 node build` after a globalSetup that deletes ./data/e2e.db* and seeds an admin via `scripts/create-admin.js` (NAV creds dummy); port 43173; one chromium project.
- [ ] **Step 3:** `e2e/smoke.spec.ts` — flows that don't need Navidrome:
  - unauthenticated `/` redirects to `/login`;
  - login with wrong password shows "Invalid username or password.";
  - login with seeded creds lands on `/` (home may show a load error block from ND being absent — assert the NAV bar renders with the username, not page content);
  - `/signup` without token shows the invalid-invite message;
  - `/stations` renders the create form when logged in;
  - logout returns to `/login`.
  Keep assertions on elements this suite owns (nav username, form errors) — NOT on library content.
- [ ] **Step 4:** `npm run test:e2e` passes locally. Add an `e2e` job to both CI workflow files (build, install chromium with deps, run). **Commit** — `test: playwright smoke suite for auth and shell flows`

---

### Task 8: Release readiness

**Files:**
- Modify: `README.md`, `docs/design/notes/` (phase4-acceptance)

- [ ] **Step 1:** Full verification: `npm test`, `npm run check`, `npm run build`, `npm run test:e2e` (if installed), `docker build .`, emoji sweep, `docker compose config -q` both modes.
- [ ] **Step 2:** README: status table Phase 4 → done; add an explicit "Before you publish this repo" owner checklist box: choose a license (file LICENSE), choose the public name (rename repo + the two UI strings: nav brand in "(app)/+layout.svelte", manifest name fields), set SECURITY.md contact. These are OWNER decisions — do not invent them.
- [ ] **Step 3:** `docs/design/notes/phase4-acceptance.md`:

```markdown
# Phase 4 acceptance checklist (manual)

- [ ] Fresh deploy on the server: first visit shows the setup wizard; creating the admin
      lands on the (empty) home page; second visit never shows the wizard again.
- [ ] After 24h (or trigger by restarting): a backup file exists in BACKUP_DIR; copying it
      over companion.db on a scratch deploy restores accounts.
- [ ] curl -I shows CSP/nosniff/frame headers on / and /api responses.
- [ ] Cloudflare Tunnel or direct TLS: site loads over https, login works (Secure cookies),
      Navidrome still unreachable from outside, lock-screen controls still work over https.
- [ ] llms.txt + docs render correctly on Forgejo; an LLM given the repo answers
      "how do I set up quotas" and "why does share/claim need DefaultReportRealPath" correctly.
- [ ] CI green on Forgejo Actions for a test push.
- [ ] Owner items done: LICENSE chosen, public name decided, SECURITY contact set.
```

- [ ] **Step 4: Commit** — `docs: phase 4 status and release checklist`

---

## Self-review (completed during plan writing)

- **Spec §7 coverage:** setup wizard (T3 — replaces manual seeding; spec's "first visit triggers a setup wizard"), versioned releases/prebuilt images intentionally reduced to CI + docker build (publishing target depends on the owner's Forgejo/registry choice — flagged in T8 owner checklist rather than guessed), docs set + llms.txt (T5), README quickstart already exists.
- **Spec §8 coverage:** nightly SQLite backups with retention (T1); error states were done in earlier phases.
- **Spec §6 leftovers:** security headers incl. CSP (T2), HSTS in production Caddyfile (T4), SECURITY.md threat model (T5), CI dependency audit (T6).
- **Spec §9 leftover:** Playwright smoke (T7) scoped to flows that run without Navidrome; library-dependent flows remain covered by the per-phase manual acceptance checklists (documented limitation, not silence).
- **Owner decisions (name, license, security contact, registry) are surfaced, not invented.**
- **Type consistency:** setup.ts reuses createUser/encryptSecret/secretKey signatures as they exist on main; hooks changes are additive; no cross-task type contracts beyond that.
- **Placeholder scan:** clean.
