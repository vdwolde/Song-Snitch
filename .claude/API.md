# API

Every route this project exposes — HTTP **and** the WebSocket protocol, which is where
almost all real traffic actually happens. Read this before adding or changing either;
add the row in the same change. For auth see [SECURITY.md](SECURITY.md).

## Response envelope

No single envelope — this isn't a CRUD/REST-shaped app. Every HTTP route returns a small
ad hoc JSON object (see the tables below), except the two login routes, which redirect. Errors return
`{ error: string }` with a non-2xx status; a failed login redirects to `/host?error=<code>` with one of our own codes (`LoginError`), never Spotify's; `src/phase-text.ts` holds the sentence for each, and an unknown code gets the general one. The real API is the WebSocket protocol: every message is
`{ t: '<verb>', ... }`-tagged, and `ClientMsg`/`ServerMsg` in `shared/types.ts` are
exhaustive discriminated unions on `t`.

## Conventions

- Every HTTP route is `GET` — no request body, query params only.
- The origin/host guard (`server/net.ts::registerGuard`) runs before every HTTP and WS
  request; a request whose `Host` header isn't loopback or a private-LAN address never
  reaches a route handler at all.
- Errors never leak internals — a caught exception becomes a generic message and status.

## Page routes

| Method | Path | Purpose | Auth |
| --- | --- | --- | --- |
| GET | `/host` | Host screen (shared display) | Loopback source only — a phone gets a 403 page with a link to the player screen, before the JS even loads |
| GET | `/` | Player screen | None |

`github-pages/callback.html` is a separate static page published to GitHub Pages (not
served by this server at all) — the Spotify OAuth bounce page for a top-tracks-mode
player's own login. See [DECISIONS.md](DECISIONS.md) ADR-006.

## HTTP API routes

| Method | Path | Purpose | Auth |
| --- | --- | --- | --- |
| GET | `/api/health` | `{ ok: true }` — liveness check for a hosting platform; the launcher does not use it | None |
| GET | `/auth/login` | Redirects to Spotify's consent screen (PKCE) | Loopback source only (403 otherwise) |
| GET | `/callback` | Spotify's OAuth redirect target — exchanges the code, verifies Premium, sets the host cookie | Loopback source only (403 otherwise); must match the `redirect_uri` that started the flow |
| GET | `/api/host/status` | `{ authed: boolean, user: string \| null, configured: boolean, redirectUri: string }` (`configured` false: no `SPOTIFY_CLIENT_ID`, the host screen shows the setup steps) — `Start Song Snitch.bat` reads it to recognise a running instance: keep the `authed` key | None |
| GET | `/api/host/token` | `{ accessToken: string }` — a short-lived Spotify token for the Web Playback SDK | Host cookie **and** loopback source, both required |
| GET | `/api/search?q=&token=` | `{ tracks: TrackInfo[] }` — Spotify catalog search, run on the host's token | Loopback, **or** a valid player token for the current room |
| GET | `/api/pkce` | `{ clientId, verifier, challenge }` — a fresh, stateless PKCE pair for a player's own Spotify login in `top-tracks` mode (see [DECISIONS.md](DECISIONS.md) ADR-004); the server never stores or uses this itself | None — a client id isn't a secret in PKCE, and this hands out no session or token |

## WebSocket protocol — `/ws`

Full state snapshots, not deltas — see `server/ws.ts`. On open, a connection has no role
until its first message; `host:*` messages are gated the same way as `/api/host/token`
(host cookie + loopback), enforced per-connection in `server/ws.ts::handle`.

`server/client-msg.ts` checks the shape of every message first. A message that does not fit gets no
reply. A frame over 256 KiB closes that socket. A track's `durationMs` that is not a number from 1000
(`MIN_DURATION_MS`) to one day does not drop the message: it is stored as 1000, which means "unknown".

### Client → server (`ClientMsg`)

| `t` | Sent by | Payload | Effect |
| --- | --- | --- | --- |
| `host:hello` | host | — | Replies with the current `host:state`, plus a pending `reveal` if one is in flight |
| `host:createRoom` | host | `{ songsPerPlayer, mode, autoNext, answerSeconds, theme }` | Replaces the room wholesale; `mode` is `'manual'` or `'top-tracks'`; `autoNext` counts only when it is `true`; `answerSeconds` is 30 or 60, anything else is 0 (no limit); `theme` is cut at 60 characters and dropped in `top-tracks` mode |
| `host:deviceReady` | host | `{ deviceId }` | Records the Web Playback SDK device; resumes playback at the correct offset if reconnecting mid-round |
| `host:start` | host | — | Builds and shuffles rounds, starts round 0 |
| `host:skip` | host | — | Ends the current round with reason `skipped` |
| `host:trackEnded` | host | — | Reported by the SDK; debounced against the spurious post-`play()` signal |
| `host:next` | host | — | Advances out of `reveal`, or to `finished` after the last round |
| `host:retry` | host | — | `playing` only: starts the current song again from the beginning, after Spotify refused it or stayed silent. The votes stay |
| `host:hold` | host | — | Stops the countdown to the next song; the answer stays until `host:next` |
| `host:endGame` | host | — | `playing` or `reveal` only: drops the songs that did not play. A playing song still gets its reveal, as the last round |
| `host:playAgain` | host | — | `finished` only: back to the lobby with the same code and players, without scores and songs |
| `host:newRoom` | host | — | `finished` only: closes the room. Every phone gets `bad-room`, the host state has `code: ''` |
| `host:remove` | host | `{ playerId }` | Lobby only: drops that player, their songs and their token. The player's socket stays open and gets `bad-room`. Outside the lobby, or for an unknown id, the host gets `action-rejected` |
| `host:setLeader` | host | `{ playerId }` | Lobby only: that player's phone may also run the game; `null` takes the job back. An unknown id gets `action-rejected` |
| `player:peek` | a phone on the join screen | `{ code }` | Answers `room:colours` for the current room, now and at every change until that phone joins. Any other code gets no reply |
| `player:join` | player | `{ code, name, colour }` | Validates uniqueness/capacity; on success, claims this connection as that player. A connection that already is a player of this room gets `action-rejected`, also on `player:rejoin` |
| `player:rejoin` | player | `{ code, token }` | Reattaches an existing player identity (from `sessionStorage`) to this connection |
| `player:submit` | player | `{ track }` | Lobby only; rejects past `songsPerPlayer` or a track already submitted room-wide |
| `player:unsubmit` | player | `{ trackId }` | Lobby only, your own submissions only; rejected in `top-tracks` mode — there's nothing to remove an auto-import FOR |
| `player:autoSubmit` | player | `{ candidates }` | `top-tracks` mode, lobby only — the player's own ordered Spotify top-tracks list (built client-side, see [DECISIONS.md](DECISIONS.md) ADR-004); the server reads at most 50 of them and takes the first `songsPerPlayer` that are playable in the host's market and not already submitted room-wide |
| `player:vote` | player | `{ guessId }` | `playing` only; first vote wins; the submitter can't vote; nobody can guess themselves |
| `player:start`, `player:reveal`, `player:next` | the game leader | — | The same as `host:start`, `host:skip` and `host:next`, from the leader's phone. Anybody else gets `action-rejected`. `player:next` does nothing while `revealInMs` still runs |

### Server → client (`ServerMsg`)

| `t` | Sent to | Notes |
| --- | --- | --- |
| `error` | The one socket that triggered it | `{ code, message }` — `code` is one of `bad-room \| action-rejected \| name-taken \| colour-taken \| room-full \| game-in-progress \| not-host \| not-premium \| spotify \| submit-rejected`. `bad-room` means there is no such room or player, also when the host removed them (the client clears its identity and returns to the join screen, where the message shows). `action-rejected` means the game refused a known player's or the host's action now, for example a vote that came too late. Every code except `bad-room` leaves the client as it was. |
| `room:colours` | Each phone that sent `player:peek` and has no seat yet | `{ code, taken }` — the taken colours, no names |
| `player:identity` | The joining socket only | `{ playerId, token }` — the only message that ever carries a player's token |
| `host:state` | Every host connection | `HostState` — nothing in it says who added a song before its reveal. `nextSongInMs` is the time left until the next song starts by itself, or null. `lanReachable` is true once another device than the laptop has reached the server. `round.playbackFailed` is true when Spotify refused the song. `recap` (setlist with who added what, awards) is null until the phase is `finished` |
| `player:state` | Each player, individually built | `PlayerState` — carries only that recipient's own submissions/vote. `round.remainingMs` (also in `HostState`) is the time left to answer, or null: no limit, or the song has not started |
| `reveal` | Every connection, identical payload | `Reveal` — the **only** type on the wire that carries `submitterId`, and the only one with the votes (`guesses`: who picked whom). `revealInMs` is how long the screen still holds the answer back; a client that comes back gets the rest of that time |
