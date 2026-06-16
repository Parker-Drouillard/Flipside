# Navidrome v0.58.0 admin API reference (verified from source)

Verified against github.com/navidrome/navidrome tag v0.58.0. The companion's
provisioning depends on these internal endpoints — re-verify before bumping the
pinned Navidrome version.

## Auth

- `POST /auth/login` body `{username, password}` → `{id, name, username, isAdmin, token, subsonicSalt, subsonicToken}`.
- Subsequent native-API calls: header `X-ND-Authorization: Bearer <token>`.
- Token expiry 48h (ND_SESSIONTIMEOUT); every response carries a refreshed token in
  the same header — clients should adopt it.
- `POST /auth/createAdmin` body `{username, password}` — works ONLY while the user
  table is empty (first boot); afterwards returns 403. Same response as login.
- No CSRF anywhere; `POST /auth/login` rate limit off by default (ND_AUTHREQUESTLIMIT=0).

## Endpoints used by provisioning

| Method | Path | Body | Returns | Notes |
|---|---|---|---|---|
| POST | `/api/user` | `{userName, name?, email?, isAdmin?, password}` | User with `id` | password plaintext in body (HTTPS!), encrypted server-side (reversible — Subsonic needs it) |
| PUT | `/api/user/{id}` | same | User | admin can omit currentPassword |
| DELETE | `/api/user/{id}` | — | `{id}` | rollback path |
| GET/POST | `/api/library` | `{name, path, remotePath?, defaultNewUsers?}` | Library with int `id` | **admin-only**; creation auto-triggers an incremental GLOBAL scan (background) |
| PUT/DELETE | `/api/library/{id}` | same | Library | path of library id=1 cannot change |
| GET/PUT | `/api/user/{id}/library` | `{libraryIds: [int]}` | Library[] | **admin-only**; CANNOT target admin users (they always get all libraries); non-admin must keep ≥1 library |
| GET | `/rest/startScan.view` | `fullScan=bool` | scan status | Subsonic auth, **admin account only**; ALWAYS scans all libraries (no per-library scan in 0.58) |
| GET | `/rest/getScanStatus.view` | — | scan status | any user |

## Facts that shape the companion design

1. **Scans are global** — "targeted rescan" is impossible; use incremental
   (`fullScan=false`) global scans after uploads. Cheap: only changed files are read.
2. **Library creation auto-scans**, so provisioning needs no explicit scan call.
3. **Admin users cannot be assigned libraries** — paired companion accounts must stay
   non-admin (they already are), and the ND admin account is used only by the companion.
4. `defaultNewUsers` on a library auto-assigns it to new non-admin users at creation
   time; we instead assign explicitly (`[userLibId, sharedLibId]`) for determinism.
5. Subsonic `createUser`/`updateUser`/`deleteUser` return **501** — native API is the
   only programmatic user path (confirmed; spec's "internal API risk" stands).
6. Subsonic song payloads include a `path` field. **By default it is a fake tag-derived
   path** (artist/album/title — useless for file operations; see `server/subsonic/helpers.go`
   `fakePath`). With `Subsonic.DefaultReportRealPath=true` (env `ND_SUBSONIC_DEFAULTREPORTREALPATH=true`)
   it becomes the **ND-side ABSOLUTE path** (`LibraryPath + Path`, i.e. `AbsolutePath` in the
   source). This is never library-relative. The companion requires this mode: it strips the
   `ND_MUSIC_ROOT` prefix to obtain a tree-relative path, then resolves files for share/claim.

## Open risks

- `POST /api/user` sits outside `adminOnlyMiddleware`; repository-level enforcement for
  non-admin callers was not fully traced. We always call with the admin JWT; the
  integration test should confirm a non-admin JWT is rejected.
- All of this is internal API — pin Navidrome, re-verify on every bump (CI integration
  test against the pinned container is the early-warning system).
