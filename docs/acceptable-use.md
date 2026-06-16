# Acceptable use

Flipside is a **self-hosted player and library manager** for music you already own or
otherwise have the right to use. It is intended for personal and small-group use on
infrastructure you control.

## Bring your own music

Flipside does **not** ship, bundle, or distribute any music, and it contains **no tooling to
acquire music**:

- No downloaders, scrapers, or rippers of online services.
- No torrent, Usenet, or peer-to-peer integration.
- No external catalog indexing or "search the internet for a track" feature.
- No public upload/ingest endpoint exposed to the internet.

All audio in a Flipside instance is content the operator and their users supply themselves —
by pointing Flipside at a music library they already maintain in Navidrome, or by uploading
files through the app. Audio is only ever streamed back to authenticated users through
Navidrome; it is never served as a public, anonymous file host.

## Your responsibilities as an operator

By running Flipside you are the operator of a private music service, and you are solely
responsible for ensuring that:

- You have the legal right to store, stream, and (where applicable) share every file you or
  your users add — for example because you own it, ripped it from media you own, or have a
  licence to use it.
- Your use complies with the copyright and other laws of your jurisdiction and those of your
  users.
- You honour the licences of the software Flipside builds on, including
  [Navidrome](https://www.navidrome.org/) (GPLv3) and Flipside itself (AGPL-3.0).

The "CD ingest" integration is for ripping **your own physical media**; the artwork backfill
tool only fetches **metadata/cover images** from public metadata providers (Cover Art Archive
via MusicBrainz, and optionally Last.fm) — it does not fetch audio.

## Not endorsed

The maintainers do not endorse or support using Flipside to store or distribute material you
do not have the right to use. Please don't request features whose primary purpose is acquiring
or redistributing copyrighted music — they are out of scope and will be declined.
