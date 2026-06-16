# Phase 3 acceptance checklist (manual, with live Navidrome + two devices)

Provisioning
- [ ] Admin panel mints an invite; the link opens the signup page.
- [ ] Signup with the invite creates the account and logs straight in.
- [ ] In Navidrome (admin escape hatch): the new ND user exists, with access to exactly
      their library + Shared.
- [ ] /music/users/<name>/ exists on disk. Re-using the invite link fails.
- [ ] A failed signup (e.g. taken username) does NOT burn the invite.

Uploads
- [ ] Upload a tagged mp3 + flac to "My library" → appears in the uploader's library
      within a couple of minutes; NOT visible to another user.
- [ ] Upload to "Shared pool" → visible to both users.
- [ ] An untagged mp3 prompts for tags, retries successfully, and plays.
- [ ] A renamed .exe/.txt is rejected. A file pushing past quota is rejected with a clear message.

Shared pool
- [ ] Share a personal track → second user sees it in Shared; provenance shows uploader + sharer.
- [ ] Sharing the same song again reports "already in the shared pool" (no duplicate file).
- [ ] Claim a shared track → copy appears in personal library; quota increased.
- [ ] Search shows one row for a song existing in both personal and shared.

Admin
- [ ] Users table shows storage meters; quota edit takes effect (next upload enforces it).
- [ ] Disabling a user kills their session immediately (their next request lands on /login).
- [ ] Provenance search answers "where did this file come from?" for an uploaded + shared file.
- [ ] Removing a shared file deletes it and logs admin_remove.

Stations (deviation fixes)
- [ ] With Navidrome stopped, a playing station degrades to shuffle with the notice,
      and recovers when Navidrome returns.
- [ ] After a library reorganization + re-link, a station still biases toward its likes.
