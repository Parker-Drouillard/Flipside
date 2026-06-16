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
