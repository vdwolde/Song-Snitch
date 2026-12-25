// Types shared between server and client. Keep this file dependency-free (no imports
// from server/ or src/) so both sides can import it without pulling in the other's code.

export const PLAYER_COLOURS = [
  'pink',
  'orange',
  'amber',
  'yellow',
  'green',
  'sky',
  'violet',
  'lime',
] as const;
export type PlayerColour = (typeof PLAYER_COLOURS)[number];

// The colour set IS the player cap — see branding/DESIGN.md.
export const MAX_PLAYERS = PLAYER_COLOURS.length;
export const DEFAULT_SONGS_PER_PLAYER = 3;
// The most auto-import candidates the server looks at (one Spotify /tracks call takes 50 ids).
export const MAX_CANDIDATES = 50;
// The shortest song length the server takes from a phone. A report below it is stored as this value: "unknown".
export const MIN_DURATION_MS = 1000;
// How long both screens hold the answer back after a round ends, so the whole room sees it at the same moment.
export const REVEAL_SUSPENSE_MS = 1500;
// How long an answer stays on screen before the next song starts by itself (the room option `autoNext`).
export const AUTO_NEXT_MS = 10_000;
// The room option "Time to answer", in seconds. 0 is off: a round lasts as long as its song.
export const ANSWER_SECONDS = [0, 30, 60] as const;
export type AnswerSeconds = (typeof ANSWER_SECONDS)[number];
export const MAX_THEME_LENGTH = 60;

export type Phase = 'lobby' | 'playing' | 'reveal' | 'finished';
export type RoundEndReason = 'all-voted' | 'track-ended' | 'skipped' | 'time-up';

// 'manual' — everyone searches and picks their own songs (the original, default mode).
// 'top-tracks' — each player connects their own Spotify and their most-played tracks
// are submitted automatically. See .claude/DECISIONS.md ADR-004.
export type RoomMode = 'manual' | 'top-tracks';

export interface TrackInfo {
  id: string;
  uri: string;
  name: string;
  artists: string;
  albumArt: string | null;
  durationMs: number;
}

// A roster entry — safe to send to every screen, in every phase. Never carries who
// submitted what; see .claude/SECURITY.md for why that split matters.
export interface PlayerView {
  id: string;
  name: string;
  colour: PlayerColour;
  connected: boolean;
  score: number;
  submittedCount: number;
}

export interface HostState {
  code: string; // '' before a room has been created
  phase: Phase;
  songsPerPlayer: number;
  mode: RoomMode;
  lanUrl: string;
  lanReachable: boolean; // a device other than this computer has reached the server since it started
  players: PlayerView[];
  needsDevice: boolean; // Spotify Web Playback SDK device not yet connected
  spotifyUser: string | null;
  theme: string; // what everyone picks songs for; '' when the host set none
  answerSeconds: AnswerSeconds;
  leaderId: string | null; // the player whose phone also runs the game
  autoNext: boolean; // the next song starts by itself after a reveal
  nextSongInMs: number | null; // time left until then; null when nothing is planned (off, paused, last round)
  round: {
    index: number;
    total: number;
    track: TrackInfo; // the host screen renders the full track, incl. its Spotify URI
    // A count, never a per-player list: a discrete "who's ready" set is unavoidably a
    // leak by construction — the round can only end once every non-submitter has
    // voted, so any per-player readiness set converges to naming the one who didn't.
    votedCount: number;
    expectedVoters: number;
    remainingMs: number | null; // time left to answer; null when the room has no limit, or the song has not started yet
    playbackFailed: boolean; // Spotify refused to start the song
  } | null;
  recap: Recap | null; // null until the phase is 'finished'
  // Deliberately nothing here says who submitted a song before its reveal: the host laptop is a
  // shared screen the whole room can see, so it's treated as a player surface, not a trusted one.
}

// The end of the evening: every song that was played, and the awards. Built once, after the last
// reveal (server/recap.ts), so everything in it was already on screen.
export interface Recap {
  songs: RecapSong[]; // in the order they played
  awards: Award[];
}

export interface RecapSong {
  name: string;
  artists: string;
  url: string; // built from the uri that played, not from the id a phone reported
  addedById: string;
  correct: number; // votes that named the right player
  votes: number;
}

export interface Award {
  title: string;
  detail: string;
  playerIds: string[]; // more than one on a tie
}

export interface PlayerState {
  code: string;
  phase: Phase;
  songsPerPlayer: number;
  mode: RoomMode;
  theme: string;
  leaderId: string | null;
  needsDevice: boolean; // the game leader's phone says why Start game waits
  you: { id: string; name: string; colour: PlayerColour; score: number };
  players: PlayerView[];
  yourSubmissions: { id: string; name: string; artists: string }[];
  round: {
    index: number;
    total: number;
    track: { name: string; artists: string; albumArt: string | null }; // no uri, no id
    isYours: boolean; // "sit this one out"
    yourGuessId: string | null; // echo of your own vote only
    votedCount: number;
    expectedVoters: number;
    remainingMs: number | null;
  } | null;
}

// The ONLY type on the wire that carries who submitted a track while a game runs (the `Recap`
// repeats it once the game is over). Constructed in exactly one place (server/game.ts's endRound)
// and sent identically to every connected client.
export interface Reveal {
  index: number;
  total: number;
  track: { name: string; artists: string; albumArt: string | null };
  submitterId: string;
  correctPlayerIds: string[];
  // Who picked whom. Votes leave the server here and nowhere else, so only once the round is over.
  guesses: { voterId: string; guessId: string }[];
  endReason: RoundEndReason;
  scores: { playerId: string; score: number; gained: 0 | 1 }[];
  isLastRound: boolean;
  revealInMs: number; // the screens wait this long before they show the answer; less for a screen that comes back late
}

// Why a host login failed, as `/host?error=<code>`. The sentences are in src/phase-text.ts.
export type LoginError = 'cancelled' | 'expired' | 'profile' | 'not-premium' | 'failed';

export type ErrorCode =
  | 'bad-room'
  | 'name-taken'
  | 'colour-taken'
  | 'room-full'
  | 'game-in-progress'
  | 'not-host'
  | 'not-premium'
  | 'spotify'
  // The player's identity/session is still fine and only THIS action was refused — unlike
  // 'bad-room' (no such room or player), a client must never treat these as "log me out."
  | 'action-rejected'
  | 'submit-rejected';

export type ClientMsg =
  | { t: 'host:hello' }
  | { t: 'host:createRoom'; songsPerPlayer: number; mode: RoomMode; autoNext: boolean; answerSeconds: AnswerSeconds; theme: string }
  | { t: 'host:deviceReady'; deviceId: string }
  | { t: 'host:start' }
  | { t: 'host:skip' }
  | { t: 'host:trackEnded' }
  | { t: 'host:next' }
  | { t: 'host:hold' } // stop the countdown to the next song; it then waits for host:next
  | { t: 'host:retry' } // start the current song again
  | { t: 'host:endGame' }
  | { t: 'host:playAgain' }
  | { t: 'host:newRoom' }
  | { t: 'host:remove'; playerId: string }
  | { t: 'host:setLeader'; playerId: string | null }
  | { t: 'player:peek'; code: string } // which colours are taken in this room, before joining it
  | { t: 'player:join'; code: string; name: string; colour: PlayerColour }
  | { t: 'player:rejoin'; code: string; token: string }
  | { t: 'player:submit'; track: TrackInfo }
  | { t: 'player:unsubmit'; trackId: string }
  // top-tracks mode only — the player's own ordered candidate list (built client-side
  // from their Spotify top tracks); the server takes the first songsPerPlayer that are
  // playable and not already submitted room-wide. See server/game.ts::autoSubmit.
  | { t: 'player:autoSubmit'; candidates: TrackInfo[] }
  | { t: 'player:vote'; guessId: string }
  // The game leader only, see .claude/DECISIONS.md ADR-011.
  | { t: 'player:start' }
  | { t: 'player:reveal' }
  | { t: 'player:next' };

export type ServerMsg =
  | { t: 'error'; code: ErrorCode; message: string }
  | { t: 'room:colours'; code: string; taken: PlayerColour[] }
  | ({ t: 'player:identity' } & { playerId: string; token: string })
  | ({ t: 'host:state' } & HostState)
  | ({ t: 'player:state' } & PlayerState)
  | ({ t: 'reveal' } & Reveal);
