# Security policy

## Supported versions

Only the latest release is actively maintained. Security fixes are not backported to older
versions. Update to the latest release before reporting a vulnerability.

---

## Threat model

### What the system protects

**Signup is invite-only.** There is no open registration endpoint. Invite tokens are
crypto-random, single-use, hashed at rest (never stored in plaintext), 7-day expiry,
revocable, and audit-logged. An attacker without a valid invite token cannot create an
account.

**Session cookies** are httpOnly, SameSite=lax, and Secure when `ORIGIN` starts with
`https://`. Sessions are stored as argon2-derived token hashes in SQLite; the raw token
is never persisted. Sessions can be revoked per device from the account settings page.

**Passwords** are hashed with argon2. A leaked database does not expose plaintext passwords.

**Paired Navidrome credentials** (machine-generated passwords the human never sees) are
encrypted at rest with AES-256-GCM using the `SECRET_KEY` environment variable. Losing
`SECRET_KEY` makes existing paired credentials unreadable; the companion cannot stream for
existing users until the database is reseeded.

**Navidrome is never publicly reachable.** Caddy routes all public traffic to the companion.
Navidrome binds on the internal Docker network only. Paired Navidrome accounts are non-admin
and scoped to the user's personal library and the shared pool; a compromised user session can
touch only that user's data.

**Upload validation** is the riskiest surface. Files are type-checked by magic bytes (not
extension), quota-checked before bytes are accepted, written atomically (temp-then-rename),
and never executed. Archive formats are not accepted. The audio is only ever streamed back
through Navidrome, not served directly from the companion.

**Path safety.** All tag-derived filesystem path segments are sanitized: non-alphanumeric
characters replaced, directory traversal sequences rejected, path length capped at 80
characters per segment. Share and claim operations resolve paths under known tree roots and
reject any path that escapes.

**Login rate limiting** is applied per IP address and per account username. Exceeding the
limit returns HTTP 429 and a 15-minute lockout message.

**Two-factor authentication (TOTP).** Users may opt in to time-based one-time passwords
(RFC 6238 / TOTP) using any standard authenticator app (Google Authenticator, Authy, etc.).
When enabled, a correct password alone is insufficient to obtain a session; the user must also
provide a valid TOTP code within the 30-second window (+-1 step tolerance). The TOTP secret is
generated server-side, encrypted at rest with AES-256-GCM (same `SECRET_KEY` as Navidrome
credentials), and never transmitted to the client in plaintext after enrolment. Pre-authentication
grants (issued between password success and TOTP verification) expire in 5 minutes and are
single-use. TOTP code attempts are rate-limited per IP via the same login limiter. Enable/disable
transitions are audit-logged.

**Security headers** are set on all responses: `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, and a strict
`Content-Security-Policy` (no third-party origins; no inline scripts).

**HTTPS and HSTS.** In production the Caddyfile adds `Strict-Transport-Security` with a
one-year max-age. The `ORIGIN` env var controls whether cookies are `Secure`; setting it to
an `https://` URL flips Secure cookies automatically.

### What a compromised user account can do

An attacker who obtains a valid user session can:

- Access and stream that user's personal library and the shared pool.
- Upload files (subject to the user's quota) and share them to the shared pool.
- Claim files from the shared pool into their library.
- Read and modify their own station feedback.

They cannot access other users' personal libraries, mint invite tokens, see other users'
sessions, modify other users' data, or reach Navidrome's admin API.

### Known limitations and accepted risks

- **Navidrome's internal admin API** is used for provisioning and is version-pinned to 0.58.
  It is not a public, stability-guaranteed API. Upgrading Navidrome may break provisioning.
  The version is pinned in `docker-compose.yml` and integration tests run against it.
- **Cloudflare Tunnel gray area.** Sustained large-scale media streaming is a soft gray area
  on Cloudflare's free tier. At 5-20 users this is not a practical concern; at larger scale
  use direct TLS exposure or a paid plan.
- **Rate-limit state is in-memory.** Restarting the companion resets rate-limit counters.

---

## Reporting a vulnerability

Please report security vulnerabilities privately before public disclosure.

**Preferred:** Use GitHub's private vulnerability reporting on this repository —
**Security → Report a vulnerability** (the "Report a vulnerability" button). This opens a
private security advisory visible only to you and the maintainers. Please do **not** open a
public issue for security problems.

> Maintainer note: enable this under the repository's **Settings → Code security and analysis
> → Private vulnerability reporting** after publishing.

Please include:
- A description of the vulnerability and its potential impact.
- Steps to reproduce or a proof-of-concept (without causing harm to live systems).
- Any suggested mitigations.

We aim to acknowledge reports within 3 business days and to provide a fix or mitigation plan
within 30 days for confirmed vulnerabilities.

Public disclosure is welcome once a fix is available or after 90 days, whichever comes first.
