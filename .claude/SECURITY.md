# SECURITY

The security model and the controls **actually in the code** — keep this in sync with
reality, not with aspiration. Rationale for trust-boundary choices belongs in
[DECISIONS.md](DECISIONS.md).

## Threat model

LAN-only, semi-trusted: the realistic "attacker" is a curious or competitive player on
the same home WiFi, not an internet adversary. The server binds `0.0.0.0` only when
`BIND_LAN=1` is set: the launcher sets it, and so does the manual command in the README or a
`.env` entry. A bare `npm run serve` or `npm start` stays loopback-only. The
game itself — server, host screen, player screen — is never internet-exposed; there is
no deployment target (see [ARCHITECTURE.md](ARCHITECTURE.md)).

The one thing that IS on the public internet is the `github-pages/` folder (see
[ARCHITECTURE.md](ARCHITECTURE.md#deployment-topology)): static files with no server logic and
no secret in them (a Spotify client id isn't secret under PKCE). It changes nothing
about the threat model above.

## Authentication & authorization

The **host** authenticates via Spotify's Authorization Code + PKCE flow. The source of
truth for "is this the host" is **two things together**, both required
(`server/net.ts::isHostRequest`): an `HttpOnly; SameSite=Lax` `songsnitch_host` cookie
set at `/callback`, **and** the request originating from `127.0.0.1`. Neither alone is
trusted — a phone that somehow read the cookie still can't pass the loopback check.
`/auth/login` and `/callback` answer 403 to any other source, so only the host's own PC can
start or finish the host login.

**Dev-mode exception:** under `npm run dev` with `BIND_LAN=1`, Vite proxies every request from
`127.0.0.1`, so the server sees each phone as loopback. Then `/api/search` needs no player
token, the login routes are open to phones, and the host cookie alone gates `host:*` and
`/api/host/token`. Without `BIND_LAN=1`, Vite listens on `127.0.0.1` only.

Players have no account of Song Snitch's own. A player's identity is a random
32-hex-char token (`crypto.randomBytes(16)`), minted server-side at join and never
client-supplied for authentication — only echoed back for reconnect (`player:rejoin`).

In `top-tracks` mode only (see [DECISIONS.md](DECISIONS.md) ADR-004), a player
additionally authenticates **directly with Spotify, entirely client-side** —
`src/spotify-top-tracks.ts` completes its own PKCE exchange and calls the Spotify Web
API from the phone's browser. This is unrelated to Song Snitch's own player identity
above: the resulting Spotify access token never reaches `server/`, is used only to
build the ordered candidate list sent via `player:autoSubmit`, and is discarded once
that message is sent.

## Security controls

| Layer | Mechanism | Notes |
| --- | --- | --- |
| Authentication | Spotify PKCE, host only | No client secret anywhere in this project — see Secrets below |
| Authorization | `HttpOnly` cookie + loopback source | Gates every `host:*` WS message and `/api/host/token` |
| Game leader | Player token of the one player in `room.leaderId` | Allows only `player:start`, `player:reveal` and `player:next` (`server/ws.ts::handle`). Only the host names the leader, in the lobby. Making or closing a room, removing a player, ending the game and the Spotify token stay host only ([DECISIONS.md](DECISIONS.md) ADR-011) |
| CSRF | `SameSite=Lax` cookie + `Origin` check | `host:*` messages change state on a cookie-gated socket. The cookie stays off a cross-site socket, and the guard refuses a public `Origin`. The loopback check is no CSRF protection |
| Rate limiting | None | Threat model doesn't call for it — see Known accepted gaps |
| Input validation | Shape in `server/client-msg.ts`, rules in `server/game.ts` | Client-side checks are a UX affordance only |
| Output escaping | React's default JSX escaping | No `dangerouslySetInnerHTML` anywhere in this project |
| Transport | Plain HTTP over the LAN | Accepted — see Known accepted gaps |
| Payload limit | 64 KiB Fastify `bodyLimit`, 256 KiB WebSocket `maxPayload` | Every route is `GET`; the largest honest message is 50 auto-import candidates (85 KB with long Japanese titles) |
| Open host status | `GET /api/host/status` needs no cookie | It gives only `authed`, the host's Spotify display name when logged in, `configured` and `redirectUri`: never a token or the client ID |
| PII in logs | None logged | Spotify tokens and player names never reach a `console.log` |

## Trust boundaries

- **Browser → server:** every WS message is shape-checked in `client-msg.ts` and revalidated in
  `game.ts`, regardless of what the client claims (its own `phase`, its own `songsPerPlayer`, etc.).
  Track data (name, artists, art URL, duration) comes from the client; only type and length limits apply.
  The round timer takes Spotify's own song length over the client's when the server has it.
- **Server → Spotify:** only the host's short-lived access token ever leaves the server
  process. `/api/host/token` and `/api/search`'s loopback path both require a loopback
  source; a phone gets a valid `/api/search` response only with a real player token for
  the *current* room.
- **Host browser ← Web Playback SDK:** an accepted exception to "tokens stay
  server-side" — the SDK requires a bearer token inside the host tab; there is no
  server-side alternative. Bounded by: only the access token ever leaves the server
  (never the refresh token, which stays in `server/spotify.ts` alone); it reaches the
  tab only through the same cookie+loopback-gated `/api/host/token`; it's held in a
  closure in `src/spotify-player.ts`, never `localStorage`, never a URL, never logged.
- **Player browser ← Spotify, in `top-tracks` mode:** the second accepted exception,
  and a different shape — this token is never issued by `server/spotify.ts` at all.
  `src/spotify-top-tracks.ts` runs its own PKCE flow (via the stateless
  `GET /api/pkce` helper, which only ever hands out a fresh verifier/challenge — never a
  token) and talks to `accounts.spotify.com`/`api.spotify.com` directly from the phone.
  Bounded by: read-only scope (`user-top-read`); held in memory only, for the duration
  of one import; never sent to Song Snitch's own server, never `localStorage` (only the
  resulting track ids are, for the recently-used exclusion list), never logged. See
  [DECISIONS.md](DECISIONS.md) ADR-004.
- **The submitter → everyone else, before a reveal:** the hard constraint this codebase
  is built around. The `Reveal` leaves the server when voting is closed; its `revealInMs` wait is
  suspense, not secrecy. After the game, `HostState.recap` lists who added each song: it is null until
  the phase is `finished`, and by then every song in it had its reveal. During a game,
  `submitterId` exists in exactly two type positions —
  `Round.submitterId` (server-internal, never exported) and `Reveal.submitterId`
  (`shared/types.ts`) — and `Reveal` is constructed in exactly one place,
  `server/game.ts::endRound`, the same function that flips `phase` to `'reveal'`.
  `hostState()`/`playerState()` build their wire objects field by field; **never spread
  (`...`) a `Room`, `Player`, or `Round` into a wire type** — that's the rule that keeps
  this true as the code changes. Verified by `server/game.test.ts`'s differential test
  (mutating the current round's `submitterId` must not change `hostState()`'s output at
  all) rather than a substring search — every player id is legitimately public via the
  roster, so a naive "does the id string appear anywhere" check is not a valid test here.
- **Votes → everyone else:** who picked whom leaves the server only in `Reveal.guesses`, built in the same
  `endRound`. Until then a screen gets a count and a player gets their own vote. The game leader sees no more
  than any other player: they can end a round early, never see the answer early.

## Secrets

- `SPOTIFY_CLIENT_ID` only. PKCE needs no client secret at all — that's a stronger
  guarantee than handling one carefully, and it's why none exists in this project.
- Spotify's access/refresh tokens live in memory only (`server/spotify.ts`), never
  persisted to disk, never logged — a server restart requires the host to log in again.
- `.env` is gitignored; `.env.example` documents `SPOTIFY_CLIENT_ID` with a blank value.

## Rules for agents

See [CLAUDE.md § Hard rules](../CLAUDE.md#hard-rules) and
[§ Security must-knows](../CLAUDE.md#security-must-knows).

## Known accepted gaps

- **No HTTPS on the LAN.** Accepted because per-player Spotify login — the thing that
  would have required it — was cut for `manual` mode: Spotify rejects private-LAN
  redirect URIs even over HTTPS (see ADR-001, ADR-002). Nothing else on the wire is
  sensitive enough to justify the mkcert/cert-install friction for a living-room game.
  `top-tracks` mode's player-Spotify traffic goes over real HTTPS, direct from the
  phone to Spotify (see ADR-004) — the LAN itself still carries no HTTPS, but the
  sensitive leg (the login) never crosses it in the first place. A GitHub-Pages-hosted
  client shell was tried and reverted for exactly this reason — see ADR-006.
- **No rate limiting on `/api/search`.** It proxies the host's Spotify token, but is
  gated to loopback or a valid player token for the *current* room — a room only ever
  has as many valid tokens as players who joined it.
- **A phone with the room code sees which colours are taken** before it joins (`player:peek`). It gets no
  names and no count beyond that. A right code gives an answer and a wrong one none, which
  `player:join` already told.
- **The room code is in the QR link** (`/?code=`), so it stays in the phone's browser history. It opens
  one room for one evening.
- **No CSRF token.** `SameSite=Lax` and the `Origin` check protect the `host:*` messages.
- **`/api/search` needs no token from loopback.** Loopback is the host's own PC.
- **Any private-LAN `Origin` is accepted**, also another port or device. The host cookie still goes
  only with a same-site request, and a page on another port of the host PC needs a program there.
- **No `Content-Security-Policy` header.** React escapes all input, and the one third-party script
  is Spotify's SDK on the host screen.
- **The album art URL may point to any host.** A player can make the screens load an image from a
  server of their choice, which then sees their IP address. The players are a party of friends.
- **The player token is in the `/api/search` URL.** The server logs no requests (`logger: false`),
  and the token works only in the current room.
- **The room code is 4 characters from a 24-character alphabet** (`ABCDEFGHJKLMNPQRSTUVWXYZ`,
  no `I`/`O`) — guessable in principle by someone else on the same WiFi during the
  room's lifetime. The WiFi password is already the real access boundary for a LAN
  party game; this isn't hardened further.
