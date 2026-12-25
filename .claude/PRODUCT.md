# PRODUCT

Why Song Snitch exists, who it serves, and what it is (and is not) meant to do.
Audience: stakeholders and agents implementing user-facing behavior. For *how* it works
see [ARCHITECTURE.md](ARCHITECTURE.md); for domain rules see [DOMAIN.md](DOMAIN.md).

## Vision

A room full of friends turns their own Spotify libraries into a party guessing game —
one shared screen, everyone's own phone, no app install.

## Problem

Kahoot/Jackbox-style party games are great for a shared screen + phone controllers, but
none of them are *about your own music* — the trivia has to be pre-written by someone.
Song Snitch turns songs the room already picked into the game itself.

## Target users

- **The host** — one person, on a laptop, with a Spotify **Premium** account. Runs the
  shared screen and plays the music.
- **Players** — up to 8, each on their own phone, on the same WiFi. No app install, and in
  manual mode no Spotify account or login of any kind.

## Core workflow

1. The host connects Spotify (Premium) on the laptop and creates a room: songs per player
   (default 3), the mode, **manual** (default) or **top-tracks**, an optional theme and time to answer,
   and whether the next song starts by itself.
2. Players join by QR code or room code. They search for their songs, or in top-tracks mode
   connect their own Spotify, which submits their most-played songs.
3. The host starts when every player has enough songs. In the lobby the host can remove a player,
   for example one who left, and can name a game leader who runs the game from their phone.
4. Each round plays one track; every phone guesses who added it. The answer shows when all have
   voted, the time to answer is over, the host chooses Reveal the answer or the track ends. Everybody then
   sees who picked whom. The host can end the game early.
5. The final scores follow the last round; every top score wins. Four awards and the setlist close the
   evening, and the host can copy them.
6. The host plays again with the same players, or opens a new room.

## Goals

1. A full game — submit, play every round, reveal, final leaderboard — works
   end-to-end on one home WiFi network with zero setup beyond the host's Spotify login.
2. No player needs their own Spotify account, login, or app install — **in manual
   mode.** Top-tracks mode is an opt-in exception the host chooses at room creation;
   see ADR-004.

## Non-goals

Deliberately out of scope today. **Do not build these without a product decision** —
they are choices, not omissions.

- **Browsing a player's own playlists, or anything beyond their top tracks.**
  Top-tracks mode (ADR-004) reversed the flat "no player Spotify login" rule for the
  narrow case of auto-importing top tracks; it did not open the door to arbitrary
  per-player Spotify browsing, which stays out of scope.
- More than one concurrent room — one host, one Premium account, one set of speakers.
- Joining mid-game — a late joiner has submitted nothing and would be an impossible
  answer in every round's guess grid.
- Speed/streak scoring, changing a vote once cast, or tie-breakers — a tie is a tie,
  both names are shown.
- Persisting a game across a server restart — the process lifetime *is* the party.
- Remote/internet play — LAN only, by design.

## Known gaps

| Gap | Impact | Status |
| --- | --- | --- |
| Server restart loses all game state (room, scores, Spotify session) | Have to start over | Accepted — see ADR-001 |
| The server cannot check a song length for a song that Spotify never sent it (a failed `top-tracks` playability check, or a self-made client) | A wrong length above 1 s from that phone can still end that round early; 1 s or less gives no timer | Open, low priority |
| Windows Firewall's first-LAN-connection prompt can be dismissed silently | Game looks broken with no error shown | Start Song Snitch.bat warns before serving; the lobby lists the likely causes when no other device has reached the server after a minute. The app never changes the firewall |
| AP/client isolation on some routers blocks phone-to-host LAN traffic entirely | Game unplayable on that network | Untested — verify a phone can reach `/api/health` days before a party, not at it |
| `npm audit --omit=dev` reports 5 moderate entries (2026-12-22): `shadcn`, `ts-morph` and `@ts-morph/common` come in only through `shadcn`, `minimatch` through `shadcn` and `@fastify/static`, `glob` through `@fastify/static` | None seen at runtime: the server does not import `shadcn` (the build reads its CSS), and `@fastify/static` calls `glob` only with `wildcard: false`, which this app does not set | Open, waits for upgrades of those two packages |
| Vite 8.3.5's dev server has a critical advisory (GHSA-p4f5-76q4-ffq7, `npm audit` without `--omit=dev`) | `npm run dev` only; the launcher never starts the dev server, and it listens on `127.0.0.1` unless `BIND_LAN=1` | Open — do not use `BIND_LAN=1 npm run dev` until Vite is upgraded |
| Never verified end-to-end with real phones (only desktop multi-tab) | Phone-only failure modes (screen-lock WS drop, iOS Safari layout) unconfirmed | Open: play one round with two real phones |
| Top-tracks mode's player login needs internet on that phone (GitHub Pages + Spotify itself) | "LAN-only party game" doesn't hold for that one login step specifically | Accepted for that step only — see ADR-004/ADR-006; manual mode and the rest of the game are unaffected and LAN-only |
| Top-tracks mode's recently-used exclusion list (`localStorage`) is keyed to the phone's origin | A new DHCP lease for the host, or using `npm run dev` instead of `npm start`, silently resets a player's variety history with no error shown | Open, low priority |
| Top-tracks mode's OAuth bounce page has not been tested against Chrome's Local Network Access prompt | May eventually gate the page's return navigation to the LAN | Untested |
| Top-tracks mode's login round trip through iOS's "Open in Spotify?" interstitial is untested | If it returns the player in a new tab, they lose their `sessionStorage` identity | Untested |
| Top-tracks mode has not been verified end-to-end with two real Spotify accounts | The core "different songs each repeat game" requirement is unconfirmed against real listening history | Open: play one round with two real phones and two real accounts |

## Success metrics

A group of 3+ friends completes one full game — submit, play every round, see a final
leaderboard — in one sitting without anyone needing to read this doc.
