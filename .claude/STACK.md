# STACK

Technologies, conventions, and code patterns. Read this before writing or changing code.
For system structure see [ARCHITECTURE.md](ARCHITECTURE.md); for endpoints see
[API.md](API.md); for secrets see [SECURITY.md](SECURITY.md).

## Languages & runtime

TypeScript (ESM) across the whole stack — one language, no compile step for
development (`tsx` runs `.ts`/`.tsx` directly). Node `>=22.12` (pinned in
`package.json`'s `engines`; Vite 8's minimum, and `process.loadEnvFile()` needs it too). React 19, Vite 8 for
the client build.

## Dependencies

| Concern | Choice | Version |
| --- | --- | --- |
| HTTP server | `fastify` | `5.12.7` |
| Static file serving (built client) | `@fastify/static` | `10.1.8` |
| Response compression | `@fastify/compress` | `9.3.0` |
| WebSocket transport | `@fastify/websocket` | `11.3.6` — runs inside Fastify's own lifecycle, so the origin guard covers the upgrade for free |
| Room-join QR code | `qrcode` | `1.5.4` — the one real friction point in a LAN party game is typing an IP into eight phones |
| UI | `react` / `react-dom` | `19.3.1` |
| Dev server / build | `vite` + `@vitejs/plugin-react` | `8.3.8` / `6.1.2` |
| Run TypeScript directly | `tsx` | `4.23.15` |
| Concurrent dev processes | `concurrently` | `10.0.6` |
| Cross-platform env vars in scripts | `cross-env` | `10.1.0` |
| Spotify Web Playback SDK types | `@types/spotify-web-playback-sdk` (dev) | `0.1.19` — the SDK is a global injected by a `<script>` tag; without this, `window.Spotify` is `any` at the riskiest boundary |
| UI primitives (2026-09-22) | `tw-animate-css`, `shadcn` (imported by `src/shadcn.css`) | `1.4.0` / `4.24.1` — no `components/ui/*` is in use, so `@base-ui/react`, `class-variance-authority` and `cn` were removed 2026-11-20; `npx shadcn add` brings them back with the first component. Personal-dev-base-wide shadcn/ui adoption, root `Development Base/CLAUDE.md` § Web UI baseline; base=`base` (Base UI), never Radix. Bridged onto the vdWolde Brand Guide tokens and Sora/DM Sans, not the generic preset — see `branding/DESIGN.md` |
| Styling (2026-09-22) | `tailwindcss`, `@tailwindcss/vite` | `4.3.3` / `4.3.3` — required by shadcn's generated components; isolated to `src/shadcn.css`, `src/styles.css` stays the one hand-written source of truth for this app's own colours |
| Brand tokens and fonts (2026-11-07) | `src/brand/` — `tokens.css` and the recipe `vdwolde.css` (Brand Guide v1.3), Sora and DM Sans woff2 (SIL OFL) | Copied from the Development Base's `branding/`, not an npm dependency; self-hosted, no CDN. The Base is the source: refresh by copying, do not edit `tokens.css` |
| Icons in the UI | `lucide-react` | Check, cross, trophy, music note and alert icons next to status words (status is never colour alone); already a dependency |

`package.json` owns the exact pins; the versions above were checked against it on 2026-12-12.
Pin exact versions — no ranges. Commit the lockfile. Justify any new dependency in one
sentence in this table, in the same change that adds it.

**Not in the stack:** no database (game state is in-memory, see ADR-001), no ORM, no
router (the whole client "route" is `location.pathname.startsWith('/host')`, see
`src/main.tsx`), no state-management library (the server's next broadcast is the only
source of truth — see `branding/DESIGN.md`), no test framework beyond Node's built-in
`node:test`, no client Spotify SDK dependency beyond the SDK's own script tag
(`src/spotify-player.ts` loads it directly — no npm wrapper package).

Package manager: **npm** — never yarn/pnpm in this project.

## Directory conventions

```text
shared/
  types.ts        The wire contract — types shared between server and client, dependency-free
  top-tracks.ts   Pure, RNG-injected top-tracks picker + the Spotify track -> TrackInfo mapper
server/
  config.ts       PORT — the one place the server reads it
  net.ts          LAN/loopback guard, cookie parsing, primaryLanUrl()
  client-msg.ts   parseClientMsg(): the shape check of every WebSocket message
  spotify.ts      The only SERVER file that knows a Spotify URL — PKCE auth, search, play/pause, playableIds
  game.ts         The one Room; every state transition; hostState()/playerState() view builders
  recap.ts        Pure: the setlist and the awards at the end of a game
  ws.ts           /ws route: socket<->identity registry, message dispatch, broadcast
  routes.ts       HTTP routes: health, auth, callback, search, pkce
  index.ts        Fastify bootstrap: env, bind, register everything, serve dist/
  game.test.ts    node:test over the pure state transitions
  net.test.ts     node:test over the guard helpers, the onRequest hook, the two login routes (Fastify inject) and the real server's caps
  bounce-page.test.ts  node:test over github-pages/: the files that go online, the sites they name, and the bounce page's
                  script. Node's own modules only: the deploy runs it without npm packages
  top-tracks.test.ts  node:test over the picker in shared/top-tracks.ts
  ws.test.ts      node:test over the message parser, the socket routing, removing a player, the taken colours,
                  the game leader, the song length, the time to answer, Try again and Pause (fake sockets, no port)
  spotify.test.ts node:test over the host login and the token refresh (a stand-in for fetch, never Spotify)
  leaderboard.test.ts  node:test: every top score wins (react-dom/server)
  phase-text.test.ts   node:test over the lobby task, the guesses per player and the screen reader's sentences
  standings.test.ts    node:test over the recap, the places, the lobby status and the copied results
  launcher.test.ts     node:test: the launcher's install rule and port check, and the build step
  playback.test.ts     node:test: a song Spotify refuses, and Try again
  screens.test.ts      node:test over both screens as they run: a lost connection, the keys, the wait for the answer
  fake-page.ts    The stand-in for the browser page that screens.test.ts renders on
  spotify-player.test.ts  node:test: what the host tab hears from Spotify's player (a stand-in, never Spotify)
  transition.test.ts   node:test: a cross-fade between phases never puts an older state back
  brand.test.ts   node:test: every player colour has a CSS rule, no page loads a CDN font
src/
  main.tsx        The whole router (host vs. player) + the attribution footer
  HostApp.tsx     Shared-screen display — one file, all phases
  PlayerApp.tsx   Phone screen — one file, all phases
  net.ts          useRoom() — WS connect/reconnect/send, surfaces a `stalled` flag if
                  connecting keeps failing
  spotify-player.ts     Web Playback SDK singleton loader (host tab)
  host-help.tsx   Host screen: the Spotify setup card and the "no phone yet" card
  host-parts.tsx  Host screen: theme, time to answer, game leader, who picked whom
  spotify-top-tracks.ts A player's own Spotify PKCE login + top-tracks import (top-tracks mode only)
  ui.tsx          Pieces both screens use (see branding/DESIGN.md)
  standings.ts    Pure: places, the lobby's status line, the copied results, the pace of the final standings
  phase-text.ts   Pure: the lobby task, the guesses per player, the screen reader's sentence per phase, the login errors
  tv-mode.tsx     Host screen on a TV: wake lock, full screen, one key or a remote
  transition.ts   Cross-fade between game phases (View Transitions API)
  styles.css      The app's own layout and player-colour aliases
  shadcn.css      Tailwind and shadcn layers; class names are read from src/ only
  brand/          Brand Guide tokens, recipe and fonts, copied from the Development Base
scripts/
  build-if-changed.mjs  The launcher's build: runs Vite only when an input of dist/ changed
github-pages/
  callback.html   The Spotify OAuth bounce page for a top-tracks player's own login —
                  deliberately NOT in Vite's public/ (an index.html there can clobber the
                  real build, see below); published standalone. See ADR-006.
  index.html      Tiny landing page for anyone who visits the bare Pages URL directly.
  mark.svg, fonts/     Copies of the mark and three brand fonts (with their licences), so the pages ask
                  no other site for anything
.github/workflows/
  ci.yml          typecheck, test, build on a push to main and on a PR, unless only docs or brand images changed
  pages.yml       Tests github-pages/, then publishes it as-is (no build step) whenever it or this
                  workflow changes — see .claude/DECISIONS.md ADR-006 and ADR-012
.github/dependabot.yml  A monthly pull request that raises the pinned actions; no npm packages
```

No `config/` directory: the game's constants (`DEFAULT_SONGS_PER_PLAYER`, `PLAYER_COLOURS`, the times) live in
`shared/types.ts`, where both server and client need them.

## Naming conventions

- WebSocket message `t` values are `role:verb` (`host:createRoom`, `player:vote`) — the
  prefix is also the authorization boundary `server/ws.ts` checks against.
- A player's `id` is `'p_' + 4 random bytes as hex` (e.g. `p_a1b2c3d4`); a player's
  `token` is 16 random bytes as hex — never derived from anything client-supplied.
- Room codes are 4 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ` (no `I`/`O` — easy to read
  aloud and unambiguous over a noisy room).

## Import patterns

```ts
// server/*.ts
import type { FastifyInstance } from 'fastify';
import * as game from './game';
import type { TrackInfo } from '../shared/types';

// src/*.tsx
import { useCallback, useState } from 'react';
import type { HostState, ServerMsg } from '../shared/types';
import { useRoom } from './net';
```

## Code patterns

**Server → client state is built field-by-field, never spread.** This is the mechanism
that keeps the submitter hidden until a reveal — see `.claude/SECURITY.md`.

```ts
// server/game.ts — correct
export function playerState(playerId: string): PlayerState | null {
  const you = room?.players.get(playerId);
  if (!you) return null;
  return { code: room.code, phase: room.phase, you: { id: you.id, name: you.name, ... }, ... };
}

// NEVER do this — a Room/Player/Round object carries fields (tokens, submitterId) that
// must never reach a client:
// return { ...room, you };
```

**A server mutation that can refuse a call returns a `Result`, never throws.** Only `skipRound`, `trackEnded`,
`nextRound`, `holdNextSong` and `retryPlayback` ignore a call that does not fit.

```ts
type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };
```

**A round only ever ends through one synchronous function** — see `server/game.ts::endRound`
and `.claude/ARCHITECTURE.md`'s concurrency model. Never call `room.phase = 'reveal'`
anywhere else.

## Commands

```text
npm run dev        # Vite on 127.0.0.1:5173 (LAN with BIND_LAN=1) + Fastify on :5178, concurrently
npm run build       # vite build -> dist/
npm run serve       # tsx server/index.ts (serves the built dist/)
npm start           # build then serve
npm run typecheck   # tsc --noEmit — the real gate, run after every edit
npm test            # tsx --test server/*.test.ts (Node's built-in test runner)
```

Node may not be on PATH in a fresh shell:
`$env:Path = "$env:ProgramFiles\nodejs;" + $env:Path`

## Quality gates (required before merge)

1. `npm run typecheck` — must stay clean.
2. `npm test` — must stay green, including the differential leak-check in
   `server/game.test.ts` (see ADR-003).
3. `npm run build` succeeds.

A review (`/code --changes`, config: [REVIEW.md](REVIEW.md)) is not a gate: run it only when the user
asks for one in that turn (see root `Development Base/CLAUDE.md` § Briefing an agent).

## Coding principles in practice

Anti-patterns for the four [coding principles](../CLAUDE.md#coding-principles):

| Principle | Anti-pattern | Fix |
| --- | --- | --- |
| Think before coding | Silently assumes format, fields, scope | List assumptions, ask before coding |
| Simplicity first | Strategy pattern for one calculation | One function until complexity is real |
| Surgical changes | Reformats quotes / adds type hints while fixing a bug | Change only the lines that fix the issue |
| Goal-driven | "I'll review and improve the code" | "Failing test for X → make it pass → check no regression" |
