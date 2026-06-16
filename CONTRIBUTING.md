# Contributing

---

## Dev setup

Prerequisites: Node.js 22, npm, Docker (for a local Navidrome if needed).

```bash
git clone <repo-url> && cd flipside
npm install
cp .env.example .env
```

Edit `.env`:
- Set `SECRET_KEY` to any 64 hex characters for local dev (e.g. `aaaa...` times 64).
- Set `ORIGIN=http://localhost:5173`.
- Point `NAVIDROME_URL` at a reachable Navidrome instance. Without Navidrome,
  browsing/playback will show the "library engine offline" state but auth flows, uploads,
  station scoring, and all unit-tested server modules work without it.
- Set `ND_ADMIN_USER` and `ND_ADMIN_PASS` to your Navidrome admin account if you need
  provisioning (invite signup) or scan triggers to work locally.

Seed the first admin user:

```bash
ADMIN_USER=dev ADMIN_PASS=devpassword123 NAV_USER=nduser NAV_PASS=ndpassword \
  node --env-file=.env scripts/create-admin.js
```

Or start the dev server first and let the first-run wizard create the admin at
`http://localhost:5173/setup` (requires a reachable Navidrome for the ND connectivity check
in the wizard action).

```bash
npm run dev          # http://localhost:5173
```

---

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | SvelteKit dev server with HMR |
| `npm test` | Vitest unit suite (does not require Navidrome) |
| `npm run check` | svelte-check + TypeScript type-check |
| `npm run build` | Production build to `build/` |
| `npm run preview` | Preview the production build locally |

All of these must pass before a change is mergeable. CI runs them all on every push.

---

## Code conventions

**Server modules are pure and dependency-injected.** Functions in `src/lib/server/` take
their database handle and any external clients (Navidrome, etc.) as arguments rather than
reaching for singletons. This makes them straightforwardly unit-testable without mocking
module internals.

**TDD is expected for server-side logic.** Write a failing test first, confirm it fails
(`npm test`), implement, confirm it passes. This applies to new modules, bug fixes, and
edge-case coverage. The test file sits alongside the module (e.g. `backup.ts` /
`backup.test.ts`).

**Glass dark theme.** The UI uses a glassmorphism aesthetic: dark base palette, translucent
blurred panels, subtle borders, restrained accent color. Styling is centralized in shared
CSS custom properties and utility classes — not ad-hoc inline styles. New UI work must
follow the existing design language.

**No emojis.** UI controls use monochrome SVG icons. Docs use plain text. Do not add emoji
to any files in this repository.

**TypeScript throughout.** All `.ts` and `.svelte` files are typed. `any` is acceptable only
at narrow API boundary points (Subsonic/ND JSON responses) where the shape is not worth
modelling fully — always narrow quickly.

**Session and auth code:** changes here need careful review. The security invariants are
documented in `SECURITY.md`; any change that touches session cookies, invite tokens, or
password handling must explain why the invariants are preserved.

---

## Project structure

```
src/
  hooks.server.ts        — SvelteKit server hook: session validation, security headers,
                           setup guard, backup scheduler
  routes/
    (app)/               — Authenticated layout group: player, stations, admin, etc.
    api/                 — JSON API endpoints (auth-guarded server routes)
    login/ signup/       — Public auth routes
  lib/
    server/              — Server-only modules (DB, auth, crypto, engine, uploads, etc.)
    player/              — Client-side player store and components
scripts/
  create-admin.js        — Headless first-admin seeding (CLI alternative to the wizard)
docs/
  DEPLOY.md              — Deployment walkthrough
  configuration.md       — Full env-var reference
  architecture.md        — System design condensed
  troubleshooting.md     — Common failures and fixes
  navidrome-api-reference.md — Verified internal Navidrome API contract
```

---

## Touching the player

The client-side player (`src/lib/player/`) uses a single-writer architecture. Violating
the structural rules below is a CI build failure, not a review comment.

### Invariants (machine-enforced)

1. **Only `controller.ts` and `fakes.ts` may call `.play()`, `.pause()`, or assign `.src`.**
   `scripts/check-player-invariants.sh` greps `src/` and fails the build on any violation.

2. **`Player.svelte` is presentational.** It must not contain `<audio` tags or reference
   `navigator.mediaSession`. Both are checked by the same script.

3. **Exactly one circuit breaker.** `RUNAWAY_MAX` appears in `store.ts` only. The script
   counts occurrences and fails if the count is not 1.

### Required for any new playback behavior

- Add the feature to `PlaybackController` in `controller.ts`. Wire it via the `handleCommand`
  switch (a new `PlayerCommand` variant) or a new public method called from `Player.svelte`.
- Write a controller test against `FakeAudio` / `FakeTicker` / `FakeMediaSession` in
  `controller.test.ts` before the implementation. The test must fail before the implementation
  and pass after.
- If the feature changes when or how the next track is loaded, add it to the `StorePort`
  interface and implement both a real side (store) and a fake side (fakes).

### Manual release gate (iPhone)

Before merging any player change, run the acceptance script in
`docs/design/notes/player-acceptance.md` on a real iOS device. Items 1-5 are
revert-immediately on failure. Items 6-11 are fix-forward.

---

## How releases are cut

1. All CI checks pass on the target commit (unit tests, type-check, build, `npm audit`).
2. Docker image builds cleanly (`docker build .`).
3. `docker compose config -q` passes for both the default and `--profile bundled` modes.
4. The README status table is updated to reflect completed phases.
5. A git tag is pushed (`v<major>.<minor>.<patch>`). Publishing a prebuilt Docker image to a registry is optional; CI builds the image but does not push it.

The Navidrome version pin in `docker-compose.yml` is updated deliberately and documented in
the release notes — never bumped silently, because the internal admin API is not
stability-guaranteed.

---

## CI

CI runs on GitHub Actions (`.github/workflows/ci.yml`):

1. `npm ci`
2. `npm test`
3. `npm run check`
4. `npm run build`
5. `npm audit --omit=dev --audit-level=high`
6. `docker build .`

All steps must pass. There are no skipped checks on the main branch.

---

## License

Flipside is licensed under the **GNU Affero General Public License v3.0** (see
[LICENSE](LICENSE)). By contributing, you agree that your contributions are licensed under the
same terms (inbound = outbound).
