# DOMAIN

The business rules, the data model, and the lifecycle of the core entity. Read this before
changing validation, scoring, or anything that decides what a value *means*. For structure
see [ARCHITECTURE.md](ARCHITECTURE.md); for terminology see [GLOSSARY.md](GLOSSARY.md).

## Core entity

The **Room** — one per server process, held in `server/game.ts`'s module-level `room`
variable. Its identity is a 4-character code (e.g. `QXKM`), not a persisted id — nothing
survives a restart (see [DECISIONS.md](DECISIONS.md) ADR-001).

## Data model

All in-memory (`Map`/array), never normalized, never persisted:

| Type | Field | Notes |
| --- | --- | --- |
| `Player` | `id`, `token` | Random, server-minted. `token` is a bearer secret for reconnect — never a client-chosen value. |
| | `name`, `colour` | Unique within the room, both server-enforced. |
| | `connected`, `score`, `submissions` | `submissions: TrackInfo[]`, capped at `songsPerPlayer`. |
| `Round` | `track`, `submitterId` | `submitterId` is the one field that must never reach a client before its `Reveal` — see [SECURITY.md](SECURITY.md). |
| | `seq` | Monotonic, never reset — guards a stale timer/play callback from a superseded round, safely even across a `createRoom()` reset. |
| | `votes` | `Map<voterId, guessedPlayerId>`. |
| | `answerBy` | When the time to answer is over; 0 without a limit, or before the song starts |
| | `endReason` | `null` until the round is over; non-null makes `endRound()` idempotent. |
| `Room` | `autoNext`, `nextSong` | The room option, and the planned start of the next song (null when none is planned) |
| | `answerSeconds`, `theme` | Room options: the time to answer (0, 30 or 60) and what everyone picks songs for (`''` is none; `manual` mode only) |
| | `leaderId` | The player whose phone may also start the game, reveal the answer and play the next song; null is nobody |
| | `revealAt` | When the screens may show the answer of `lastReveal` |
| | `recap` | The setlist and the awards, built once when the game finishes |
| | `code`, `songsPerPlayer`, `mode`, `phase` | `mode` is `'manual'` or `'top-tracks'` (see [DECISIONS.md](DECISIONS.md) ADR-004), set once at `createRoom()` and never changed after |
| | `players`, `rounds`, `roundIndex` | `rounds` is built and shuffled once, at `startGame()`. |
| | `lastReveal` | Kept so a reconnecting client during the `reveal` phase gets resent the answer. |
| | `removedTokens` | Tokens of players the host removed, so a phone that comes back with one is told why. |

The Spotify playback device id is deliberately **not** part of `Room` — it's a
module-level variable in `server/game.ts`, because it's a server-session resource (tied
to the host's browser tab), not a per-game one; starting a new room shouldn't require
reconnecting Spotify.

## Lifecycle

**Room:** `lobby → playing → reveal → finished` (`Phase` in `shared/types.ts`).
`playing ⇄ reveal` repeats once per round; there is no `submitting` phase — players
search and submit the moment they join, and "lock submissions" and "start" are one host
action (`host:start`).

From `finished` the host has two ways on (ADR-010):

- **Play again** (`host:playAgain`): back to `lobby` in the same room. The code, the players and their
  tokens stay; scores, songs, rounds and the recap are gone. New guests can join.
- **New room** (`host:newRoom`): the room is gone. The phones get `bad-room` and the host gets the
  Create room form.

**End game** (`host:endGame`) drops the songs that did not play yet. During a song the round ends
through `endRound`, so it stops the timer, pauses Spotify, counts the votes and shows the answer as the
last one. During a reveal the final scores follow at once.

**The reveal has a wait:** the answer goes out with `revealInMs` (`REVEAL_SUSPENSE_MS`, 1.5 s) and every
screen shows it when that time is over. A screen that comes back gets only what is left.

**Next song:** the host or the game leader starts it, or, with the room option `autoNext`, a timer does so 10 s after the
answer shows (`AUTO_NEXT_MS`). Pause (`host:hold`) stops the timer for this answer. The last answer
always waits for one of them.

In the lobby, and only there, the host can remove a player (`host:remove`). The player's songs leave
the game, their name and colour are free again, and their token is worth nothing. The phone can join
again as a new player.

**Game leader:** in the lobby the host can name one player (`host:setLeader`). That phone may start the
game, reveal the answer and play the next song; the host screen always can too. The job stays through Play
again and ends when the player is removed.

**Round:** created unshuffled at `startGame()` → shuffled into `room.rounds` → armed
(`server/game.ts::armRound` calls Spotify `play()` and starts a timer of the song's
length) → ended exactly once, via whichever of four triggers fires first:

| Trigger | Source |
| --- | --- |
| `all-voted` | Every connected non-submitter has cast a vote |
| `track-ended` | The server's own timer, or the Web Playback SDK's `player_state_changed` (debounced against a spurious signal right after `play()` — ignored within 3s of the round starting) |
| `time-up` | The room option "Time to answer" ran out. It counts from the moment Spotify starts the song |
| `skipped` | The host or the game leader chose Reveal the answer, or the host chose End game |

**Song length for the server's timer:** the length that Spotify gave the server itself (a search, or
the `top-tracks` playability check), else the one the phone reported. A report below 1 s, above a day
or not a number is stored as 1 s. A length of 1 s means "unknown": that round gets no server timer, so
one wrong report cannot end it. The votes, the host or the SDK's signal end it.

**A song that does not start** does not end the round. The host screen says so and offers **Try
again**, which starts the same song from the beginning with fresh timers; the votes stay. Nothing is
retried by itself.

`endRound()`'s `if (room.phase !== 'playing' || !r || r.endReason) return;` guard is the
whole idempotency mechanism — see [ARCHITECTURE.md](ARCHITECTURE.md)'s concurrency model.

## Business rules (as implemented)

- **Score = 1 flat point per correct guess.** No speed bonus, no streaks — a deliberate
  v1 scope choice (`.claude/PRODUCT.md` non-goals).
- At the end every player with the top score wins, also when that score is 0.
- The awards (`server/recap.ts`) use only songs that played. A tie names every player, an award with
  nothing to show is left out:

  | Award | Formula |
  | --- | --- |
  | Open Book | The highest share of right guesses (right votes ÷ all votes on that player's songs), above 0 |
  | Poker Face | The lowest share of right guesses; left out when everybody has the same share |
  | Prime Suspect | The most wrong votes: named for a song somebody else added |
  | The Song Nobody Got | The song with the most votes and not one right; on a tie the one that played first |

- A player can't vote for their own submitted track (`server/game.ts::castVote`), and
  isn't counted in `expectedVoters` for that round. A player who voted and then lost the connection still is.
- Colours and names must be unique within a room, case-insensitive for names
  (`server/game.ts::joinRoom`).
- A room caps at 8 players — exactly `PLAYER_COLOURS.length`, by construction
  (`shared/types.ts`), not an arbitrary limit.
- Joining is refused once `phase !== 'lobby'` (`game-in-progress`) — a late joiner has
  submitted nothing and would be an impossible answer in every remaining round.

## Validation

All server-side, client checks are UX only (`.claude/SECURITY.md`):

- Every client message is shape-checked first (`server/client-msg.ts`): a wrong type or a too long
  string drops the message; a long song title or list of artists is cut. A top-tracks candidate list is cut at 50 (`MAX_CANDIDATES`).
- Player name: trimmed, capped at 24 characters, required.
- Search query (`server/routes.ts`): capped at 100 characters.
- `theme`: cut at 60 characters (`MAX_THEME_LENGTH`), trimmed. `answerSeconds`: 30 or 60, else 0.
- `songsPerPlayer`: clamped to 1–5 at room creation (`server/game.ts::createRoom`).
- A track's `durationMs`: at least 1000 and at most one day, else stored as 1000 (`server/client-msg.ts`).
- A submitted track's Spotify id must be unique across the whole room, not just per player.
- `top-tracks` mode only: a candidate must also be playable in the **host's** Spotify
  market (`server/spotify.ts::playableIds`, `server/game.ts::autoSubmit`) — the
  player's own top-tracks fetch carries their own market, but the host's device is what
  actually plays the song. See [DECISIONS.md](DECISIONS.md) ADR-004.

## Source data & normalization

No imported files or feeds. In manual mode, track data comes live from the Spotify
Search API per query (`server/spotify.ts::search`). In `top-tracks` mode, each
player's phone fetches their own Spotify top tracks directly
(`src/spotify-top-tracks.ts`) and sends an ordered candidate list; the server never
queries Spotify for the tracks themselves in this mode, only to re-check playability.
Either way, track data is never stored beyond the single `TrackInfo` snapshot attached to a
submission. The one exception: `server/spotify.ts` keeps, in memory, the length of each song Spotify
sent it, by uri.

## Extending the domain

Adding a new round-end reason, for example, touches three files: `shared/types.ts`
(`RoundEndReason`), `server/game.ts` (the new trigger + `endRound`'s reason handling),
and `END_REASONS` in `src/ui.tsx` (the sentence both screens show).
