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
  seq: number; // monotonic; guards a stale timer/play-callback from a superseded round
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
  if (!room) return false;
  for (const p of room.players.values()) if (p.token === token) return true;
  return false;
}

export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };
function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}
function err<T>(code: ErrorCode, message: string): Result<T> {
  return { ok: false, code, message };
}

function shuffle<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function randomRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  return code;
}

// The round in play or in reveal; undefined in the lobby (roundIndex -1) or with no room.
function currentRound(): Round | undefined {
  return room ? room.rounds[room.roundIndex] : undefined;
}

// What every screen may see of a track: no uri, no id.
function publicTrack(t: TrackInfo): Reveal['track'] {
  return { name: t.name, artists: t.artists, albumArt: t.albumArt };
}

function playerViews(): PlayerView[] {
  if (!room) return [];
  return [...room.players.values()].map((p) => ({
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
  if (!room) return 0;
  let n = 0;
  // A player who voted and then lost the connection still counts: that vote is in `votes`.
  for (const p of room.players.values()) if ((p.connected || r.votes.has(p.id)) && p.id !== r.submitterId) n++;
  return n;
}

export function createRoom(songsPerPlayer: number, mode: RoomMode = 'manual', options: RoomOptions = {}): void {
  cancelNextSong(); // of the room this one replaces
  // Only a non-number takes the default; any number, 0 included, is clamped to 1..5.
  const rounded = Math.round(songsPerPlayer);
  const n = Number.isNaN(rounded) ? DEFAULT_SONGS_PER_PLAYER : Math.min(5, Math.max(1, rounded));
  room = {
    code: randomRoomCode(),
    songsPerPlayer: n,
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
  notifyState?.();
  return ok(undefined);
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
  room.lastReveal = null;
  room.recap = null;
  room.phase = 'lobby';
  notifyState?.();
  return ok(undefined);
}

export function setDeviceReady(id: string): void {
  deviceId = id;
  notifyState?.();
  if (room?.phase === 'playing') {
    const r = currentRound();
    if (r && !r.endReason) {
      const resumeAt = r.startedAt > 0 ? Date.now() - r.startedAt : 0;
      armRound(r, resumeAt);
    }
  }
}

function armRound(r: Round, positionMs: number): void {
  if (!room || !deviceId) return;
  const seq = r.seq;
  const attempt = ++r.attempt;
  void spotify
    .play(deviceId, r.track.uri, positionMs)
    .then(() => {
      if (!room || r.seq !== seq || r.attempt !== attempt || r.endReason) return;
      if (r.playbackFailed) {
        r.playbackFailed = false;
        notifyState?.();
      }
      if (r.startedAt === 0) {
        r.startedAt = Date.now() - positionMs;
        // At the floor the length is unknown: no timer, so one wrong report cannot end the round for the others.
        // The host's track-end signal, the last vote or "Reveal the answer" end it.
        const durationMs = spotify.knownDurationMs(r.track.uri) ?? r.track.durationMs;
        if (durationMs > MIN_DURATION_MS) {
          r.timer = setTimeout(
            () => {
              if (currentRound()?.seq === seq) endRound('track-ended');
            },
            durationMs - positionMs + 1500,
          );
        }
        // Counted from the first note, not from the click: a slow start of the song costs nobody answer time.
        if (room.answerSeconds > 0) {
          const limitMs = room.answerSeconds * 1000;
          r.answerBy = Date.now() + limitMs;
          r.answerTimer = setTimeout(() => {
            if (currentRound()?.seq === seq) endRound('time-up');
          }, limitMs);
        }
        notifyState?.();
      }
    })
    .catch(() => {
      // Playback failed to start (device lost, network blip). The round stays open and nothing is retried by
      // itself: the host screen says so, and the host chooses Try again or Reveal the answer.
      if (!room || r.seq !== seq || r.attempt !== attempt || r.endReason) return;
      r.playbackFailed = true;
      notifyState?.();
    });
}

function clearRoundTimers(r: Round): void {
  if (r.timer) {
    clearTimeout(r.timer);
    r.timer = null;
  }
  if (r.answerTimer) {
    clearTimeout(r.answerTimer);
    r.answerTimer = null;
  }
}

// The host's Try again: the same song from the start, also when Spotify took the command and stayed silent.
// The votes stay; the timers start again with the first note.
export function retryPlayback(): void {
  const r = currentRound();
  if (room?.phase !== 'playing' || !r) return;
  clearRoundTimers(r);
  r.startedAt = 0;
  r.answerBy = 0;
  r.playbackFailed = false;
  notifyState?.();
  armRound(r, 0);
}

function startRound(index: number): void {
  if (!room) return;
  const r = room.rounds[index];
  r.startedAt = 0;
  r.answerBy = 0;
  r.playbackFailed = false;
  r.votes.clear();
  r.endReason = null;
  r.seq = ++seqCounter;
  room.roundIndex = index;
  room.phase = 'playing';
  notifyState?.();
  armRound(r, 0);
}

export function joinRoom(code: string, name: string, colour: PlayerColour): Result<{ playerId: string; token: string }> {
  if (!room || room.code !== code.toUpperCase()) return err('bad-room', 'No room has that code. Check the 4 letters on the big screen.');
  if (room.phase !== 'lobby') return err('game-in-progress', 'This game has already started. You can join when the host opens the lobby for the next one.');
  const trimmedName = name.trim().slice(0, 24);
  if (!trimmedName) return err('bad-room', 'Enter a name to join.');
  if (!(PLAYER_COLOURS as readonly string[]).includes(colour)) return err('bad-room', 'Choose one of the colours to join.');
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
  if (!room || room.code !== code.toUpperCase()) return null;
  return [...room.players.values()].map((p) => p.colour);
}

// Lobby only; server/ws.ts lets only the host call it. Null takes the job back to the host screen alone.
export function setLeader(playerId: string | null): Result<void> {
  if (room?.phase !== 'lobby' || (playerId !== null && !room.players.has(playerId))) {
    return err('action-rejected', 'That player is not in the lobby');
  }
  room.leaderId = playerId;
  notifyState?.();
  return ok(undefined);
}

export function isLeader(playerId: string): boolean {
  return room !== null && room.leaderId === playerId;
}

// Lobby only; server/ws.ts lets only the host call it. The player's songs and token go with the seat.
export function removePlayer(playerId: string): Result<void> {
  const p = room?.players.get(playerId);
  if (!room || !p || room.phase !== 'lobby') return err('action-rejected', 'That player is not in the lobby');
  room.players.delete(playerId);
  if (room.leaderId === playerId) room.leaderId = null;
  room.removedTokens.add(p.token);
  notifyState?.();
  return ok(undefined);
}

export function rejoinPlayer(code: string, token: string): Result<{ playerId: string }> {
  if (!room || room.code !== code.toUpperCase()) return err('bad-room', 'That room is gone. Join with the code on the big screen.');
  const player = [...room.players.values()].find((p) => p.token === token);
  if (!player) return err('bad-room', room.removedTokens.has(token) ? REMOVED_MESSAGE : 'You are not in this room any more. Join again to play.');
  player.connected = true;
  notifyState?.();
  recheckAllVoted();
  return ok({ playerId: player.id });
}

export function setPlayerConnected(playerId: string, connected: boolean): void {
  if (!room) return;
  const p = room.players.get(playerId);
  if (!p) return;
  p.connected = connected;
  notifyState?.();
  recheckAllVoted();
}

export function submitTrack(playerId: string, track: TrackInfo): Result<void> {
  const p = room?.players.get(playerId);
  // 'bad-room' only for no such room or player: PlayerApp signs the phone out on it, so no
  // refusal of a valid player may use it.
  if (!room || !p) return err('bad-room', 'Unknown player');
  if (room.phase !== 'lobby') return err('action-rejected', 'Submissions are closed');
  if (p.submissions.length >= room.songsPerPlayer) return err('submit-rejected', "You've submitted enough songs");
  // By uri, which is what plays: the id is only what a phone says it is.
  for (const other of room.players.values()) {
    if (other.submissions.some((t) => t.uri === track.uri)) {
      return err('submit-rejected', 'Someone already submitted that song');
    }
  }
  p.submissions.push(track);
  notifyState?.();
  return ok(undefined);
}

export function unsubmitTrack(playerId: string, trackId: string): Result<void> {
  const p = room?.players.get(playerId);
  if (!room || !p) return err('bad-room', 'Unknown player');
  if (room.phase !== 'lobby') return err('action-rejected', 'Submissions are closed');
  // Removing an auto-imported song would just have it re-imported on the next
  // top-tracks submit — there's nothing to remove it FOR in this mode.
  if (room.mode === 'top-tracks') return err('submit-rejected', 'Songs are auto-imported in this mode');
  p.submissions = p.submissions.filter((t) => t.id !== trackId);
  notifyState?.();
  return ok(undefined);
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
  let playable: Set<string>;
  try {
    playable = await spotify.playableIds(
      capped.map((c) => c.id),
      spotify.getHostCountry(),
    );
  } catch {
    // Not authenticated, or Spotify unreachable — don't block a party game over this;
    // treat every candidate as playable (a genuine 403 at playback still falls back to
    // the host's "Reveal the answer").
    playable = new Set(capped.map((c) => c.id));
  }

  // The host replaced the room while Spotify answered: this player is not in the new one.
  if (room !== requestingRoom) return err('bad-room', 'Submissions are closed');
  if (room.phase !== 'lobby') return err('action-rejected', 'Submissions are closed');
  const stillP = room.players.get(playerId);
  if (!stillP) return err('bad-room', 'Unknown player');

  const takenUris = new Set<string>();
  for (const other of room.players.values()) for (const t of other.submissions) takenUris.add(t.uri);

  const remaining = room.songsPerPlayer - stillP.submissions.length;
  let added = 0;
  for (const track of capped) {
    if (added >= remaining) break;
    if (!playable.has(track.id) || takenUris.has(track.uri)) continue;
    stillP.submissions.push(track);
    takenUris.add(track.uri);
    added++;
  }
  notifyState?.();
  if (added < remaining) {
    return err(
      'submit-rejected',
      `Only found ${stillP.submissions.length}/${room.songsPerPlayer} playable songs — pick the rest yourself`,
    );
  }
  return ok(undefined);
}

export function startGame(): Result<void> {
  if (!room || room.phase !== 'lobby') return err('action-rejected', 'No room in the lobby phase');
  const players = [...room.players.values()];
  if (players.length < 2) return err('action-rejected', 'Need at least 2 players to start');
  if (players.some((p) => p.submissions.length !== room!.songsPerPlayer)) {
    return err('action-rejected', 'Not everyone has submitted enough songs yet');
  }
  const rounds: Round[] = [];
  for (const p of players) {
    for (const track of p.submissions) {
      rounds.push({ track, submitterId: p.id, seq: 0, attempt: 0, startedAt: 0, votes: new Map(), timer: null, answerBy: 0, answerTimer: null, endReason: null });
    }
  }
  shuffle(rounds);
  room.rounds = rounds;
  room.roundIndex = -1;
  nextRound();
  return ok(undefined);
}

export function castVote(playerId: string, guessId: string): Result<void> {
  if (!room || !room.players.has(playerId)) return err('bad-room', 'Unknown player');
  const r = currentRound();
  // A tap just as the round ends lands here, so the text says what the player saw happen.
  if (room.phase !== 'playing' || !r) return err('action-rejected', 'Too late: voting on that song has closed');
  if (!room.players.has(guessId)) return err('action-rejected', 'Invalid vote');
  if (playerId === r.submitterId) return err('action-rejected', "You can't vote on your own song");
  if (guessId === playerId) return err('action-rejected', "You can't guess yourself");
  if (r.votes.has(playerId)) return err('action-rejected', 'Already voted');
  r.votes.set(playerId, guessId);
  notifyState?.();
  maybeEndOnAllVoted(r);
  return ok(undefined);
}

function maybeEndOnAllVoted(r: Round): void {
  const expected = expectedVoters(r);
  if (expected > 0 && r.votes.size >= expected) endRound('all-voted');
}

// A connect or disconnect changes how many votes the round waits for.
function recheckAllVoted(): void {
  const r = currentRound();
  if (room?.phase === 'playing' && r) maybeEndOnAllVoted(r);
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
  const correctPlayerIds: string[] = [];
  const guesses: Reveal['guesses'] = [];
  const scores: Reveal['scores'] = [];
  for (const p of room.players.values()) {
    const guess = r.votes.get(p.id);
    if (guess) guesses.push({ voterId: p.id, guessId: guess });
    let gained: 0 | 1 = 0;
    if (guess === r.submitterId) {
      p.score += 1;
      gained = 1;
      correctPlayerIds.push(p.id);
    }
    scores.push({ playerId: p.id, score: p.score, gained });
  }
  const reveal: Reveal = {
    index: room.roundIndex,
    total: room.rounds.length,
    track: publicTrack(r.track),
    submitterId: r.submitterId,
    correctPlayerIds,
    guesses,
    endReason: reason,
    scores,
    isLastRound: room.roundIndex === room.rounds.length - 1,
    revealInMs: REVEAL_SUSPENSE_MS,
  };
  room.lastReveal = reveal;
  if (room.autoNext && !reveal.isLastRound) planNextSong(r.seq); // the final scores always wait for the host
  notifyState?.();
  notifyReveal?.(reveal);
  void spotify.pause(deviceId); // fire-and-forget: Spotify must never gate the reveal
}

// The reveal for a screen that comes back while it is on: the wait is only what is left of it.
export function pendingReveal(): Reveal | null {
  if (room?.phase !== 'reveal' || !room.lastReveal) return null;
  return { ...room.lastReveal, revealInMs: Math.max(0, room.revealAt - Date.now()) };
}

function planNextSong(seq: number): void {
  if (!room) return;
  const wait = REVEAL_SUSPENSE_MS + AUTO_NEXT_MS;
  const timer = setTimeout(() => {
    if (room?.phase === 'reveal' && currentRound()?.seq === seq) nextRound();
  }, wait);
  room.nextSong = { timer, at: Date.now() + wait };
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
  if (!room || (room.phase !== 'playing' && room.phase !== 'reveal')) return err('action-rejected', 'There is no game to end');
  room.rounds.length = room.roundIndex + 1;
  if (room.phase === 'playing') endRound('skipped');
  else nextRound();
  return ok(undefined);
}

export function nextRound(): void {
  if (!room) return;
  // Only advance out of a reveal — except the initial kickoff from startGame, where
  // roundIndex is still -1 and phase is still 'lobby' at this point.
  if (room.roundIndex !== -1 && room.phase !== 'reveal') return;
  cancelNextSong();
  const next = room.roundIndex + 1;
  room.lastReveal = null;
  if (next >= room.rounds.length) {
    room.phase = 'finished';
    room.recap = buildRecap(room.rounds);
    notifyState?.();
    return;
  }
  startRound(next);
}

export function hostState(): HostState {
  const r = currentRound();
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
    round:
      r && room!.phase === 'playing'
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
    recap: room?.phase === 'finished' ? room.recap : null,
  };
}

export function playerState(playerId: string): PlayerState | null {
  if (!room) return null;
  const you = room.players.get(playerId);
  if (!you) return null;
  const r = currentRound();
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
    round:
      r && room.phase === 'playing'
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
