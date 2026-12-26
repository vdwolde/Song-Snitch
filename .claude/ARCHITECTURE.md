# ARCHITECTURE

How Song Snitch is structured and how data flows. Audience: agents changing system
structure, concurrency, request flow, or deployment. For *why* specific choices were made
see [DECISIONS.md](DECISIONS.md); for business rules see [DOMAIN.md](DOMAIN.md); for
dependencies and commands see [STACK.md](STACK.md).

## System overview

One Fastify process serves the whole game: two React entry points (host screen, player
screen) over HTTP and one WebSocket for all real-time state. On the server, only
`server/spotify.ts` talks to Spotify; the host tab (Web Playback SDK) and, in top-tracks mode,
each player's phone also call Spotify directly. Everything runs on the host's own laptop; the
one exception is a small static page (see [Deployment topology](#deployment-topology)).

<!-- markdownlint-disable MD046 -->
```mermaid
graph LR
    H["Host browser<br/>(Web Playback SDK)"] <-->|"WS /ws"| S["Fastify server<br/>(in-memory room)"]
    P["Player browsers<br/>(phones, LAN)"] <-->|"WS /ws"| S
    H -->|"host token only"| SP["Spotify Web API"]
    P -.->|"top-tracks mode only,<br/>player's own token, via a<br/>GitHub Pages bounce page"| SP
    S -->|"search + play/pause,<br/>host token"| SP
```
<!-- markdownlint-enable MD046 -->

## Layers & dependency rules

A row imports only from rows above it. The client imports only from `shared/`.

| Layer | Folder | Responsibility |
| --- | --- | --- |
| Wire contract | `shared/types.ts` | Client/server message and state shapes. Imports nothing. |
| Helpers | `shared/top-tracks.ts`, `server/config.ts` | The top-tracks picker; the listening port. |
| Spotify | `server/spotify.ts` | The only server file that knows a Spotify URL: PKCE auth, token refresh, search, play/pause. |
| Network guard | `server/net.ts` | LAN/loopback checks, cookies, the LAN URL. |
| Recap | `server/recap.ts` | Pure: the setlist and the awards from the rounds that played. `game.ts` calls it when a game finishes. |
| Game state | `server/game.ts` | The one `Room`: `lobby → playing → reveal → finished`, scoring, round end. The only writer of game state. |
| Transport | `server/client-msg.ts`, `server/ws.ts`, `server/routes.ts` | Shape check of each client message; socket identity, dispatch, broadcast; HTTP routes. Call `game.ts`, hold no game state. |
| Bootstrap | `server/index.ts` | Wires everything above and binds the port. |
| Client | `src/` | Host screen (`HostApp.tsx`), player screen (`PlayerApp.tsx`), shared pieces (`ui.tsx`), the socket hook (`net.ts`). Renders what the server last sent. |
| Build step | `scripts/build-if-changed.mjs` | The launcher's build: skips Vite when no input changed. |

Entry point: `server/index.ts` → registers the net guard, routes, and WS handler, then
`app.listen()`.

## Concurrency model

Single Node process, single event loop. **One `Room`, held in a module-level variable in
`server/game.ts` — not a `Map<code, Room>`.** One host, one Premium account, one set of
speakers; two concurrent rooms would fight over the same playback device. See ADR-001.

The one real race: four round-end triggers (all connected non-submitters voted, the
track finished, the time to answer ran out, the host or game leader revealed the answer) can arrive in the same tick or interleave across an
`await`. `endRound()` is synchronous through the phase flip and the broadcast, so only
whichever trigger arrives first has any effect — every later one sees `round.endReason`
already set and no-ops.

## Request & data flow

1. **Host auth** (loopback only) — `/auth/login` → Spotify consent → `/callback` exchanges the PKCE code,
   checks the account is Premium, sets an `HttpOnly` cookie, redirects back to `/host`.
2. **Room creation** — host's WS sends `host:createRoom`; `game.createRoom()` replaces
   the module's `room` wholesale and broadcasts the new `HostState`.
3. **Player join** — player's WS sends `player:join`; `game.joinRoom()` validates
   uniqueness/capacity server-side and returns a random id+token, persisted client-side
   in `sessionStorage` for reconnect.
4. **Submission** — `player:submit`, validated against `songsPerPlayer` and cross-player
   duplicate tracks, all server-side.
5. **Start** — `host:start` builds one `Round` per submitted track, shuffles, and starts
   round 0; `armRound()` calls Spotify `play()` and arms a timer of the song's length (none when that
   length is unknown, see [DOMAIN.md](DOMAIN.md)).
6. **Round loop** — votes arrive over WS (`player:vote`); the track-ended signal arrives
   from either the SDK (client) or the server's own timer; whichever end trigger wins
   calls `endRound()`, which scores, builds the one `Reveal`, and pauses playback.
7. **Finish** — `nextRound()` past the last round sets `phase: 'finished'`; clients render
   the leaderboard from the roster's `score` field already broadcast throughout. The host also gets the
   `recap`. `playAgain()` reopens the lobby of the same room; `closeRoom()` removes the room.

## Where does a new file go?

| I am adding… | It goes in… |
| --- | --- |
| A new WS message type | `shared/types.ts` (`ClientMsg`/`ServerMsg`), `server/client-msg.ts` (shape check), `server/ws.ts` (dispatch), `server/game.ts` (the actual transition) |
| A new Spotify API call the SERVER makes | `server/spotify.ts` only |
| A new host-screen or player-screen UI piece | `src/HostApp.tsx` or `src/PlayerApp.tsx`, or `src/ui.tsx` when both use it |

## Integration points

| Integration | Purpose | Auth |
| --- | --- | --- |
| Spotify Web API + Web Playback SDK | Catalog search, playback control, in-browser audio | Host's own PKCE user token — no client secret exists in this project |
| Spotify Web API, `top-tracks` mode only | A player's own top-tracks fetch, direct from their phone (`src/spotify-top-tracks.ts`) | That player's own PKCE user token, held only in their browser's memory — see [SECURITY.md](SECURITY.md) |

## Deployment topology

There is no deployment target for the game itself. Song Snitch runs on the host's own laptop
for one game night. `Start Song Snitch.bat` builds and serves on `0.0.0.0:5178`, and phones join
over the same WiFi; a bare `npm start` stays on `127.0.0.1` unless `BIND_LAN=1` is set. No TLS.
`/api/health` is the standard health endpoint; the launcher does not use it.

The one exception is the `github-pages/` folder, published to **GitHub Pages** by
`.github/workflows/pages.yml` (its tests, then an upload, no build step) whenever it changes: `callback.html`,
the OAuth bounce page for a top-tracks player's own login (a LAN address can never be a
`redirect_uri`), and a small `index.html`. It has no server logic and no role in manual mode.
See [DECISIONS.md](DECISIONS.md) ADR-004 and ADR-006; ADR-006 also says why the two screens
were tried on GitHub Pages and reverted.

## Not in the architecture (yet)

No persistence layer of any kind (deliberate — see ADR-001); no queue; no auth beyond
the host's own Spotify session; no i18n; no multi-room support. What breaks first if
this scaled up: the single in-memory `Room` (one game at a time, full stop) and the
single Spotify Premium device (one audio output, full stop) — both are the actual
product, not accidental limits.
