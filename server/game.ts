// The single source of truth for the one room this server ever holds, and the only
// writer of that state. No socket code lives here — server/ws.ts calls these functions
// and broadcasts what they return. See .claude/SECURITY.md for why the submitter must
// never leak before a reveal, and .claude/ARCHITECTURE.md for the round-end race.
import { randomBytes } from 'node:crypto';
import { PORT } from './config';
import * as net from './net';
import * as spotify from './spotify';
import { buildRecap } from './recap';
import {
  AUTO_NEXT_MS,
  DEFAULT_SONGS_PER_PLAYER,
  MAX_CANDIDATES,
  MAX_PLAYERS,
  MIN_DURATION_MS,
  PLAYER_COLOURS,
  REVEAL_SUSPENSE_MS,
  type AnswerSeconds,
  type ErrorCode,
  type HostState,
  type Phase,
  type PlayerColour,
  type PlayerState,
  type PlayerView,
  type Recap,
  type Reveal,
  type RoomMode,
  type RoundEndReason,
  type TrackInfo,
} from '../shared/types';

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O — easy to read aloud

interface Player {
  id: string;
  token: string; // secret; sent once, only down that player's own socket
  name: string;
  colour: PlayerColour;
  connected: boolean;
  score: number;
  submissions: TrackInfo[];
}

interface Round {
  track: TrackInfo;
  submitterId: string; // the secret — lives here and in Reveal, nowhere else
  seq: number; // monotonic; guards a stale timer of a superseded round
  attempt: number; // counts the play calls of this round; only the answer to the newest one counts
  startedAt: number; // 0 until Spotify confirms play; else Date.now()
  votes: Map<string, string>; // voterId -> guessedPlayerId
  timer: ReturnType<typeof setTimeout> | null;
  answerBy: number; // when the time to answer is over; 0 without a limit, or before the song starts
  answerTimer: ReturnType<typeof setTimeout> | null;
  endReason: RoundEndReason | null; // non-null ⇒ this round is already over
  playbackFailed?: boolean; // Spotify refused to start the song; the host screen offers Try again
}

// What the host sets for a room besides the number of songs and the mode.
export interface RoomOptions {
  autoNext?: boolean;
  answerSeconds?: AnswerSeconds;
  theme?: string;
}

interface Room {
  code: string;
  songsPerPlayer: number;
  mode: RoomMode;
  autoNext: boolean;
  answerSeconds: AnswerSeconds;
  theme: string; // '' when there is none
  leaderId: string | null; // the player whose phone may start the game, end a round and start the next song
  phase: Phase;
  players: Map<string, Player>;
  removedTokens: Set<string>; // tokens of players the host removed; a phone that returns with one is told so
  rounds: Round[];
  roundIndex: number;
  lastReveal: Reveal | null;
  revealAt: number; // when the screens show the answer of lastReveal
  nextSong: { timer: ReturnType<typeof setTimeout>; at: number } | null; // the planned start of the next song
  recap: Recap | null;
}

// One room, not a Map<code, Room> — one host, one Premium account, one set of speakers.
// Two concurrent rooms would fight over the single playback device.
let room: Room | null = null;

// The playback device is a server-session resource, not a per-room one — reconnecting
// Spotify shouldn't be required just because the host started a new room.
let deviceId: string | null = null;

let seqCounter = 0;

let notifyState: (() => void) | null = null;
let notifyReveal: ((reveal: Reveal) => void) | null = null;

export function setBroadcasters(state: () => void, reveal: (r: Reveal) => void): void {
  notifyState = state;
  notifyReveal = reveal;
}

export function getRoom(): Room | null {
  return room;
}

export function isValidPlayerToken(token: string): boolean {
  return players().some((p) => p.token === token);
}

export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };
function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}
function err<T>(code: ErrorCode, message: string): Result<T> {
  return { ok: false, code, message };
}

// The end of an accepted change: every screen hears of it.
function changed(): Result<void> {
  notifyState?.();
  return ok(undefined);
}

function shuffle<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function randomRoomCode(): string {
  return Array.from({ length: 4 }, () => ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)]).join('');
}

// The round in play or in reveal; undefined in the lobby (roundIndex -1) or with no room.
function currentRound(): Round | undefined {
  return room ? room.rounds[room.roundIndex] : undefined;
}

// The round that still takes votes and can still end.
function playingRound(): Round | undefined {
  return room?.phase === 'playing' ? currentRound() : undefined;
}

// In join order; none with no room.
function players(): Player[] {
  return [...(room?.players.values() ?? [])];
}

// What every screen may see of a track: no uri, no id.
function publicTrack(t: TrackInfo): Reveal['track'] {
  return { name: t.name, artists: t.artists, albumArt: t.albumArt };
}

function playerViews(): PlayerView[] {
  return players().map((p) => ({
    id: p.id,
    name: p.name,
    colour: p.colour,
    connected: p.connected,
    score: p.score,
    submittedCount: p.submissions.length,
  }));
}

function remainingMs(r: Round): number | null {
  return r.answerBy === 0 ? null : Math.max(0, r.answerBy - Date.now());
}

function expectedVoters(r: Round): number {
  // A player who voted and then lost the connection still counts: that vote is in `votes`.
  return players().filter((p) => (p.connected || r.votes.has(p.id)) && p.id !== r.submitterId).length;
}

export function createRoom(songsPerPlayer: number, mode: RoomMode = 'manual', options: RoomOptions = {}): void {
  cancelNextSong(); // of the room this one replaces
  room = {
    code: randomRoomCode(),
    // Only a non-number takes the default; any number, 0 included, is clamped to 1..5.
    songsPerPlayer: Math.min(5, Math.max(1, Math.round(songsPerPlayer))) || DEFAULT_SONGS_PER_PLAYER,
    mode: mode === 'top-tracks' ? 'top-tracks' : 'manual',
    autoNext: options.autoNext ?? false,
    answerSeconds: options.answerSeconds ?? 0,
    // Nobody picks a song in top-tracks mode, so a theme would ask for something no player can do.
    theme: mode === 'top-tracks' ? '' : (options.theme ?? '').trim(),
    leaderId: null,
    phase: 'lobby',
    players: new Map(),
    removedTokens: new Set(),
    rounds: [],
    roundIndex: -1,
    lastReveal: null,
    revealAt: 0,
    nextSong: null,
    recap: null,
  };
  notifyState?.();
}

export const CLOSED_MESSAGE = 'The host closed this room. Join the new one with the code on the big screen.';

// After the final scores: the host goes back to the Create room form, and server/ws.ts tells the phones.
export function closeRoom(): Result<void> {
  if (room?.phase !== 'finished') return err('action-rejected', 'Finish this game before you open a new room');
  room = null;
  return changed();
}

// The same room and the same players for another game: scores and songs start from nothing, and the lobby is
// open again, so a guest who came late can join.
export function playAgain(): Result<void> {
  if (room?.phase !== 'finished') return err('action-rejected', 'This game has not finished yet');
  for (const p of room.players.values()) {
    p.score = 0;
    p.submissions = [];
  }
  room.rounds = [];
  room.roundIndex = -1;
  room.recap = null;
  room.phase = 'lobby';
  return changed();
}

export function setDeviceReady(id: string): void {
  deviceId = id;
  notifyState?.();
  const r = playingRound();
  if (r) armRound(r, r.startedAt > 0 ? Date.now() - r.startedAt : 0);
}

function armRound(r: Round, positionMs: number): void {
  if (!deviceId) return;
  const attempt = ++r.attempt;
  void spotify
    .play(deviceId, r.track.uri, positionMs)
    .then(() => {
      if (!room || r.attempt !== attempt || r.endReason) return;
      if (r.playbackFailed) {
        r.playbackFailed = false;
        notifyState?.();
      }
      if (r.startedAt === 0) {
        r.startedAt = Date.now() - positionMs;
        // At the floor the length is unknown: no timer, so one wrong report cannot end the round for the others.
        // The host's track-end signal, the last vote or "Reveal the answer" end it.
        const durationMs = spotify.knownDurationMs(r.track.uri) ?? r.track.durationMs;
        if (durationMs > MIN_DURATION_MS) r.timer = endAfter(r.seq, durationMs - positionMs + 1500, 'track-ended');
        // Counted from the first note, not from the click: a slow start of the song costs nobody answer time.
        if (room.answerSeconds > 0) {
          const limitMs = room.answerSeconds * 1000;
          r.answerBy = Date.now() + limitMs;
          r.answerTimer = endAfter(r.seq, limitMs, 'time-up');
        }
        notifyState?.();
      }
    })
    .catch(() => {
      // Playback failed to start (device lost, network blip). The round stays open and nothing is retried by
      // itself: the host screen says so, and the host chooses Try again or Reveal the answer.
      if (!room || r.attempt !== attempt || r.endReason) return;
      r.playbackFailed = true;
      notifyState?.();
    });
}

// A timer of round `seq`: it does nothing when another round is in play by then.
function endAfter(seq: number, ms: number, reason: RoundEndReason): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    if (currentRound()?.seq === seq) endRound(reason);
  }, ms);
}

function clearRoundTimers(r: Round): void {
  clearTimeout(r.timer ?? undefined);
  clearTimeout(r.answerTimer ?? undefined);
  r.timer = r.answerTimer = null;
}

// The host's Try again: the same song from the start, also when Spotify took the command and stayed silent.
// The votes stay; the timers start again with the first note.
export function retryPlayback(): void {
  const r = playingRound();
  if (!r) return;
  clearRoundTimers(r);
  r.startedAt = 0;
  r.answerBy = 0;
  r.playbackFailed = false;
  notifyState?.();
  armRound(r, 0);
}

export function joinRoom(code: string, name: string, colour: PlayerColour): Result<{ playerId: string; token: string }> {
  if (room?.code !== code.toUpperCase()) return err('bad-room', 'No room has that code. Check the 4 letters on the big screen.');
  if (room.phase !== 'lobby') return err('game-in-progress', 'This game has already started. You can join when the host opens the lobby for the next one.');
  const trimmedName = name.trim().slice(0, 24);
  if (!trimmedName) return err('bad-room', 'Enter a name to join.');
  if (!PLAYER_COLOURS.includes(colour)) return err('bad-room', 'Choose one of the colours to join.');
  if (room.players.size >= MAX_PLAYERS) return err('room-full', `This room is full: ${MAX_PLAYERS} players is the most. Ask the host to free a seat.`);
  for (const p of room.players.values()) {
    if (p.name.toLowerCase() === trimmedName.toLowerCase()) return err('name-taken', 'That name is taken. Choose another one.');
    if (p.colour === colour) return err('colour-taken', 'That colour is taken. Choose another one.');
  }
  const id = 'p_' + randomBytes(4).toString('hex');
  const token = randomBytes(16).toString('hex');
  room.players.set(id, { id, token, name: trimmedName, colour, connected: true, score: 0, submissions: [] });
  notifyState?.();
  return ok({ playerId: id, token });
}

export const REMOVED_MESSAGE = 'The host removed you from this game. Join again to play.';

// The colours that are gone, for a phone that knows the code but has not joined yet. Null for any other code.
export function takenColours(code: string): PlayerColour[] | null {
  if (room?.code !== code.toUpperCase()) return null;
  return players().map((p) => p.colour);
}

// Lobby only; server/ws.ts lets only the host call it. Null takes the job back to the host screen alone.
export function setLeader(playerId: string | null): Result<void> {
  if (room?.phase !== 'lobby' || (playerId !== null && !room.players.has(playerId))) {
    return err('action-rejected', 'That player is not in the lobby');
  }
  room.leaderId = playerId;
  return changed();
}

export function isLeader(playerId: string): boolean {
  return room !== null && room.leaderId === playerId;
}

// Lobby only; server/ws.ts lets only the host call it. The player's songs and token go with the seat.
export function removePlayer(playerId: string): Result<void> {
  const p = room?.players.get(playerId);
  if (room?.phase !== 'lobby' || !p) return err('action-rejected', 'That player is not in the lobby');
  room.players.delete(playerId);
  if (room.leaderId === playerId) room.leaderId = null;
  room.removedTokens.add(p.token);
  return changed();
}

export function rejoinPlayer(code: string, token: string): Result<{ playerId: string }> {
  if (room?.code !== code.toUpperCase()) return err('bad-room', 'That room is gone. Join with the code on the big screen.');
  const player = players().find((p) => p.token === token);
  if (!player) return err('bad-room', room.removedTokens.has(token) ? REMOVED_MESSAGE : 'You are not in this room any more. Join again to play.');
  setPlayerConnected(player.id, true);
  return ok({ playerId: player.id });
}

export function setPlayerConnected(playerId: string, connected: boolean): void {
  const p = room?.players.get(playerId);
  if (!p) return;
  p.connected = connected;
  notifyState?.();
  endIfAllVoted();
}

// By uri, which is what plays: the id is only what a phone says it is.
function isTaken(uri: string): boolean {
  return players().some((p) => p.submissions.some((t) => t.uri === uri));
}

export function submitTrack(playerId: string, track: TrackInfo): Result<void> {
  const p = room?.players.get(playerId);
  // 'bad-room' only for no such room or player: PlayerApp signs the phone out on it, so no
  // refusal of a valid player may use it.
  if (!room || !p) return err('bad-room', 'Unknown player');
  if (room.phase !== 'lobby') return err('action-rejected', 'Submissions are closed');
  if (p.submissions.length >= room.songsPerPlayer) return err('submit-rejected', "You've submitted enough songs");
  if (isTaken(track.uri)) return err('submit-rejected', 'Someone already submitted that song');
  p.submissions.push(track);
  return changed();
}

export function unsubmitTrack(playerId: string, trackId: string): Result<void> {
  const p = room?.players.get(playerId);
  if (!room || !p) return err('bad-room', 'Unknown player');
  if (room.phase !== 'lobby') return err('action-rejected', 'Submissions are closed');
  // Removing an auto-imported song would just have it re-imported on the next
  // top-tracks submit — there's nothing to remove it FOR in this mode.
  if (room.mode === 'top-tracks') return err('submit-rejected', 'Songs are auto-imported in this mode');
  p.submissions = p.submissions.filter((t) => t.id !== trackId);
  return changed();
}

// top-tracks mode: the player's phone sends its whole ordered candidate list (already
// built by shared/top-tracks.ts from their own Spotify top tracks); this takes the
// first songsPerPlayer that are playable in the HOST's market (see
// spotify.ts::playableIds) and not already submitted by anyone else in the room.
// Async because it calls Spotify — re-checks the room/player after the await, since
// the room can move on while a phone is mid-request.
export async function autoSubmit(playerId: string, candidates: TrackInfo[]): Promise<Result<void>> {
  const requestingRoom = room;
  const p = requestingRoom?.players.get(playerId);
  if (!requestingRoom || !p) return err('bad-room', 'Unknown player');
  if (requestingRoom.phase !== 'lobby' || requestingRoom.mode !== 'top-tracks') {
    return err('action-rejected', 'Submissions are closed');
  }
  if (p.submissions.length >= requestingRoom.songsPerPlayer) return ok(undefined);

  const capped = candidates.slice(0, MAX_CANDIDATES);
  const ids = capped.map((c) => c.id);
  // Not authenticated, or Spotify unreachable — don't block a party game over this;
  // treat every candidate as playable (a genuine 403 at playback still falls back to
  // the host's "Reveal the answer").
  const playable = await spotify.playableIds(ids, spotify.getHostCountry()).catch(() => new Set(ids));

  // The host replaced the room while Spotify answered: this player is not in the new one.
  if (room !== requestingRoom) return err('bad-room', 'Submissions are closed');
  if (room.phase !== 'lobby') return err('action-rejected', 'Submissions are closed');
  // The host removed this player while Spotify answered.
  if (!room.players.has(playerId)) return err('bad-room', 'Unknown player');

  for (const track of capped) {
    if (p.submissions.length < room.songsPerPlayer && playable.has(track.id) && !isTaken(track.uri)) p.submissions.push(track);
  }
  notifyState?.();
  if (p.submissions.length < room.songsPerPlayer) {
    return err('submit-rejected', `Only found ${p.submissions.length}/${room.songsPerPlayer} playable songs — pick the rest yourself`);
  }
  return ok(undefined);
}

export function startGame(): Result<void> {
  if (room?.phase !== 'lobby') return err('action-rejected', 'No room in the lobby phase');
  const seated = players();
  if (seated.length < 2) return err('action-rejected', 'Need at least 2 players to start');
  if (seated.some((p) => p.submissions.length !== room!.songsPerPlayer)) {
    return err('action-rejected', 'Not everyone has submitted enough songs yet');
  }
  const rounds = seated.flatMap((p) =>
    p.submissions.map((track): Round => ({
      track, submitterId: p.id, seq: 0, attempt: 0, startedAt: 0, votes: new Map(),
      timer: null, answerBy: 0, answerTimer: null, endReason: null,
    })),
  );
  shuffle(rounds);
  room.rounds = rounds;
  nextRound();
  return ok(undefined);
}

export function castVote(playerId: string, guessId: string): Result<void> {
  if (!room || !room.players.has(playerId)) return err('bad-room', 'Unknown player');
  const r = playingRound();
  // A tap just as the round ends lands here, so the text says what the player saw happen.
  if (!r) return err('action-rejected', 'Too late: voting on that song has closed');
  if (!room.players.has(guessId)) return err('action-rejected', 'Invalid vote');
  if (playerId === r.submitterId) return err('action-rejected', "You can't vote on your own song");
  if (guessId === playerId) return err('action-rejected', "You can't guess yourself");
  if (r.votes.has(playerId)) return err('action-rejected', 'Already voted');
  r.votes.set(playerId, guessId);
  notifyState?.();
  endIfAllVoted();
  return ok(undefined);
}

// After a vote, and after a connect or disconnect: that changes how many votes the round waits for.
function endIfAllVoted(): void {
  const r = playingRound();
  if (!r) return;
  const expected = expectedVoters(r);
  if (expected > 0 && r.votes.size >= expected) endRound('all-voted');
}

export function skipRound(): void {
  endRound('skipped');
}

export function trackEnded(): void {
  const r = currentRound();
  // The SDK emits a spurious {paused:true, position:0} right after play() starts —
  // ignore anything within 3s of the round actually starting.
  if (!r || r.startedAt === 0 || Date.now() - r.startedAt < 3000) return;
  endRound('track-ended');
}

// Fully synchronous through the phase flip and the broadcast — the invariant that
// makes four racing end triggers (all-voted, track-ended, time-up, skip) safe. Whichever calls
// this first wins; every later call this round sees r.endReason already set and no-ops.
function endRound(reason: RoundEndReason): void {
  const r = currentRound();
  if (!room || room.phase !== 'playing' || !r || r.endReason) return;
  r.endReason = reason;
  room.phase = 'reveal';
  room.revealAt = Date.now() + REVEAL_SUSPENSE_MS;
  clearRoundTimers(r);
  const scores: Reveal['scores'] = players().map((p) => {
    const gained = r.votes.get(p.id) === r.submitterId ? 1 : 0;
    p.score += gained;
    return { playerId: p.id, score: p.score, gained };
  });
  const guesses = players().flatMap((p) => {
    const guessId = r.votes.get(p.id);
    return guessId ? [{ voterId: p.id, guessId }] : [];
  });
  const reveal: Reveal = {
    index: room.roundIndex,
    total: room.rounds.length,
    track: publicTrack(r.track),
    submitterId: r.submitterId,
    correctPlayerIds: scores.filter((s) => s.gained).map((s) => s.playerId),
    guesses,
    endReason: reason,
    scores,
    isLastRound: room.roundIndex === room.rounds.length - 1,
    revealInMs: REVEAL_SUSPENSE_MS,
  };
  room.lastReveal = reveal;
  if (room.autoNext && !reveal.isLastRound) { // the final scores always wait for the host
    const wait = REVEAL_SUSPENSE_MS + AUTO_NEXT_MS;
    // Whatever leaves this reveal before then cancels the timer (nextRound, createRoom).
    room.nextSong = { timer: setTimeout(nextRound, wait), at: Date.now() + wait };
  }
  notifyState?.();
  notifyReveal?.(reveal);
  void spotify.pause(deviceId); // fire-and-forget: Spotify must never gate the reveal
}

// The reveal for a screen that comes back while it is on: the wait is only what is left of it.
export function pendingReveal(): Reveal | null {
  if (!room?.lastReveal) return null;
  return { ...room.lastReveal, revealInMs: Math.max(0, room.revealAt - Date.now()) };
}

function cancelNextSong(): void {
  if (!room?.nextSong) return;
  clearTimeout(room.nextSong.timer);
  room.nextSong = null;
}

// The host's Pause: this answer stays on screen until the host starts the next song.
export function holdNextSong(): void {
  if (!room?.nextSong) return;
  cancelNextSong();
  notifyState?.();
}

// Drops the songs that did not play yet. A song that is playing still gets its answer and its points, as the
// last round; after that, or from a reveal, the final scores follow.
export function endGame(): Result<void> {
  if (room?.phase !== 'playing' && room?.phase !== 'reveal') return err('action-rejected', 'There is no game to end');
  room.rounds.length = room.roundIndex + 1;
  if (room.phase === 'playing') endRound('skipped');
  else nextRound();
  return ok(undefined);
}

export function nextRound(): void {
  // Only advance out of a reveal — except the initial kickoff from startGame, where
  // roundIndex is still -1 and phase is still 'lobby' at this point.
  if (!room || (room.roundIndex !== -1 && room.phase !== 'reveal')) return;
  cancelNextSong();
  const next = room.roundIndex + 1;
  room.lastReveal = null;
  if (next >= room.rounds.length) {
    room.phase = 'finished';
    room.recap = buildRecap(room.rounds);
    notifyState?.();
    return;
  }
  const r = room.rounds[next];
  r.seq = ++seqCounter;
  room.roundIndex = next;
  room.phase = 'playing';
  notifyState?.();
  armRound(r, 0);
}

export function hostState(): HostState {
  const r = playingRound();
  return {
    code: room?.code ?? '',
    phase: room?.phase ?? 'lobby',
    songsPerPlayer: room?.songsPerPlayer ?? DEFAULT_SONGS_PER_PLAYER,
    mode: room?.mode ?? 'manual',
    lanUrl: net.primaryLanUrl(PORT),
    lanReachable: net.lanReachable(),
    players: playerViews(),
    needsDevice: !deviceId,
    spotifyUser: spotify.getHostUser(),
    theme: room?.theme ?? '',
    answerSeconds: room?.answerSeconds ?? 0,
    leaderId: room?.leaderId ?? null,
    autoNext: room?.autoNext ?? false,
    nextSongInMs: room?.nextSong ? Math.max(0, room.nextSong.at - Date.now()) : null,
    round: r
      ? {
          index: room!.roundIndex,
          total: room!.rounds.length,
          track: r.track,
          votedCount: r.votes.size,
          expectedVoters: expectedVoters(r),
          remainingMs: remainingMs(r),
          playbackFailed: !!r.playbackFailed,
        }
      : null,
    recap: room?.recap ?? null,
  };
}

export function playerState(playerId: string): PlayerState | null {
  const you = room?.players.get(playerId);
  if (!room || !you) return null;
  const r = playingRound();
  return {
    code: room.code,
    phase: room.phase,
    songsPerPlayer: room.songsPerPlayer,
    mode: room.mode,
    theme: room.theme,
    leaderId: room.leaderId,
    needsDevice: !deviceId,
    you: { id: you.id, name: you.name, colour: you.colour, score: you.score },
    players: playerViews(),
    yourSubmissions: you.submissions.map((t) => ({ id: t.id, name: t.name, artists: t.artists })),
    round: r
      ? {
          index: room.roundIndex,
          total: room.rounds.length,
          track: publicTrack(r.track),
          isYours: r.submitterId === playerId,
          yourGuessId: r.votes.get(playerId) ?? null,
          votedCount: r.votes.size,
          expectedVoters: expectedVoters(r),
          remainingMs: remainingMs(r),
        }
      : null,
  };
}
