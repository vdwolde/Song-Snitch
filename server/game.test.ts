// The room's rules, called directly. No Spotify I/O: leaving the module-level deviceId unset makes
// armRound() take its "no device yet" branch. Every test starts with createRoom(), which replaces the room.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as game from './game';
import { MAX_PLAYERS, type ErrorCode, type PlayerColour, type RoomMode } from '../shared/types';

function join(code: string, name: string, colour: PlayerColour) {
  const r = game.joinRoom(code, name, colour);
  assert.equal(r.ok, true, `join(${name}) failed: ${!r.ok && r.message}`);
  if (!r.ok) throw new Error('unreachable');
  return r.value;
}

function freshRoom(songsPerPlayer = 1, mode: RoomMode = 'manual'): string {
  game.createRoom(songsPerPlayer, mode);
  return game.getRoom()!.code;
}

function track(id: string) {
  return { id, uri: `spotify:track:${id}`, name: `Track ${id}`, artists: 'Artist', albumArt: null, durationMs: 5000 };
}

const PEOPLE = [['Alice', 'pink'], ['Bob', 'amber'], ['Carol', 'lime']] as const;

// A started game: every player submitted one track (its id is the player's id) and round 0 is playing.
function startedGame(playerCount: 2 | 3) {
  const code = freshRoom(1);
  const players = PEOPLE.slice(0, playerCount).map(([name, colour]) => join(code, name, colour));
  for (const p of players) game.submitTrack(p.playerId, track(p.playerId));
  assert.equal(game.startGame().ok, true);
  const submitterId = game.getRoom()!.rounds[0].submitterId;
  const voters = players.map((p) => p.playerId).filter((id) => id !== submitterId);
  return { code, players, submitterId, voters };
}

// 'bad-room' signs a phone out (src/PlayerApp.tsx), so it may only mean: no such room or player.
// Rows run in order: [what it proves, the result of the call, its code].
function assertCodes(rows: [string, game.Result<unknown>, ErrorCode | 'ok'][]) {
  for (const [label, result, code] of rows) assert.deepEqual([result.ok, result.ok ? 'ok' : result.code], [code === 'ok', code], label);
}

test('createRoom takes a known mode and 1 to 5 songs per player', () => {
  const rows: [string, [number, RoomMode?], number, RoomMode][] = [
    ['mode defaults to manual', [2], 2, 'manual'],
    ['mode top-tracks is kept', [2, 'top-tracks'], 2, 'top-tracks'],
    ['an unknown mode becomes manual', [2, 'nonsense' as unknown as RoomMode], 2, 'manual'],
    ['0 songs clamps to 1', [0], 1, 'manual'],
    ['9 songs clamps to 5', [9], 5, 'manual'],
    ['NaN falls back to the default 3', [Number.NaN], 3, 'manual'],
    ['2.6 rounds to 3', [2.6], 3, 'manual'],
  ];
  for (const [label, args, songs, mode] of rows) {
    game.createRoom(...args);
    assert.deepEqual([game.getRoom()!.songsPerPlayer, game.getRoom()!.mode], [songs, mode], label);
  }
});

test('the lobby: who may join, come back, add or drop a song, and start', () => {
  const code = freshRoom(2);
  assertCodes([
    ['an unknown room code', game.joinRoom('ZZZZ', 'X', 'pink'), 'bad-room'],
    ['a blank name', game.joinRoom(code, '   ', 'pink'), 'bad-room'],
    ['an unknown colour', game.joinRoom(code, 'X', 'red' as PlayerColour), 'bad-room'],
  ]);
  const a = join(code.toLowerCase(), `  ${'N'.repeat(30)}  `, 'pink'); // code any case, name trimmed and capped
  assert.equal(game.getRoom()!.players.get(a.playerId)!.name, 'N'.repeat(24));
  assert.ok(game.isValidPlayerToken(a.token));
  assert.equal(game.isValidPlayerToken('nope'), false);
  assertCodes([
    ['a taken colour', game.joinRoom(code, 'Bob', 'pink'), 'colour-taken'],
    ['a taken name, case-insensitive', game.joinRoom(code, 'n'.repeat(24), 'amber'), 'name-taken'],
    ['one player cannot start', game.startGame(), 'action-rejected'],
  ]);
  const b = join(code, 'Bob', 'amber');

  game.setPlayerConnected(a.playerId, false);
  assert.equal(game.getRoom()!.players.get(a.playerId)!.connected, false);
  const back = game.rejoinPlayer(code.toLowerCase(), a.token);
  assert.equal(back.ok && back.value.playerId, a.playerId);
  assert.equal(game.getRoom()!.players.get(a.playerId)!.connected, true);

  game.submitTrack(a.playerId, track('a1'));
  assert.deepEqual(game.hostState().players, [
    { id: a.playerId, name: 'N'.repeat(24), colour: 'pink', connected: true, score: 0, submittedCount: 1 },
    { id: b.playerId, name: 'Bob', colour: 'amber', connected: true, score: 0, submittedCount: 0 },
  ]);
  assertCodes([
    ['an unknown token', game.rejoinPlayer(code, 'unknown'), 'bad-room'],
    ['not everyone has their songs', game.startGame(), 'action-rejected'],
    ['a song somebody has', game.submitTrack(b.playerId, track('a1')), 'submit-rejected'],
    ['the same song under another id', game.submitTrack(b.playerId, { ...track('a1'), id: 'a9' }), 'submit-rejected'],
    ['an unknown player adds', game.submitTrack('ghost', track('x')), 'bad-room'],
    ['an unknown player drops', game.unsubmitTrack('ghost', 'x'), 'bad-room'],
    ['a second song', game.submitTrack(a.playerId, track('a2')), 'ok'],
    ['more songs than the room takes', game.submitTrack(a.playerId, track('a3')), 'submit-rejected'],
    ['drop a song by hand', game.unsubmitTrack(a.playerId, 'a2'), 'ok'],
  ]);
  const own = () => game.playerState(a.playerId)!.yourSubmissions.map((t) => t.id);
  assert.deepEqual(own(), ['a1']);
  game.submitTrack(a.playerId, track('a2'));
  game.unsubmitTrack(a.playerId, 'a1');
  assert.deepEqual(own(), ['a2'], 'a song is dropped by id: the first of two as well as the last');
  game.submitTrack(a.playerId, track('a1'));
  game.submitTrack(b.playerId, track('b1'));
  game.submitTrack(b.playerId, track('b2'));
  assert.equal(game.startGame().ok, true);
  assert.equal(game.getRoom()!.rounds.length, 4); // every submission exactly once
  assert.deepEqual(game.getRoom()!.rounds.map((r) => r.track.id).sort(), ['a1', 'a2', 'b1', 'b2']);
  assertCodes([['a game in progress', game.joinRoom(code, 'Carol', 'lime'), 'game-in-progress']]);

  const full = freshRoom();
  const colours = ['pink', 'orange', 'amber', 'yellow', 'green', 'sky', 'violet', 'lime'] as const;
  assert.equal(colours.length, MAX_PLAYERS);
  colours.forEach((colour, i) => join(full, `P${i}`, colour));
  assertCodes([['a full room', game.joinRoom(full, 'Overflow', 'pink'), 'room-full']]);

  const solo = join(freshRoom(), 'Solo', 'pink');
  game.submitTrack(solo.playerId, track('s1'));
  assertCodes([['one player with all songs cannot start', game.startGame(), 'action-rejected']]);
});

test('top-tracks mode: the candidates from the phone fill the songs and cannot be dropped by hand', async () => {
  const manual = join(freshRoom(), 'Alice', 'pink');
  assertCodes([['refused outside top-tracks mode', await game.autoSubmit(manual.playerId, [track('x')]), 'action-rejected']]);

  const code = freshRoom(2, 'top-tracks');
  const a = join(code, 'Alice', 'pink');
  const b = join(code, 'Bob', 'amber');
  const songs = () => game.getRoom()!.players.get(a.playerId)!.submissions.length;
  game.getRoom()!.players.get(b.playerId)!.submissions.push(track('shared'));
  // No Spotify session in tests, so playableIds throws 'not-authed' and autoSubmit fails open: every
  // candidate counts as playable. The room-wide duplicate scan still leaves out 'shared'.
  const pool = [track('shared'), { ...track('shared'), id: 'other' }, track('only-one'), track('only-one')];
  // A song somebody has, also under another id, does not count, and one that comes twice counts once.
  assertCodes([['a short pool: a taken song or one twice in the list is added again', await game.autoSubmit(a.playerId, pool), 'submit-rejected']]);
  assert.equal(songs(), 1);
  assertCodes([['no dropping by hand', game.unsubmitTrack(a.playerId, 'only-one'), 'submit-rejected']]);
  assert.equal(songs(), 1);
  assertCodes([['fills the rest', await game.autoSubmit(a.playerId, [track('second'), track('third')]), 'ok']]);
  assert.equal(songs(), 2, 'more than the missing number of songs is added');

  assertCodes([
    ['an unknown player', await game.autoSubmit('ghost', []), 'bad-room'],
    ['an unknown voter', game.castVote('ghost', a.playerId), 'bad-room'],
  ]);
  const late = join(freshRoom(1, 'top-tracks'), 'Alice', 'pink');
  const waiting = game.autoSubmit(late.playerId, [track('x')]);
  freshRoom(); // the host replaces the room while Spotify answers
  assertCodes([['the room was replaced', await waiting, 'bad-room']]);
});

test('a round: who may vote, what stays hidden until the reveal, and the score', async () => {
  const { players, submitterId, voters: [v1, v2] } = startedGame(3);
  // A plain search for the submitter's id proves nothing: every id is public in the roster. What matters is that
  // the shared host screen does not depend on who submitted the playing track (ADR-003): change it and compare.
  const round = game.getRoom()!.rounds[0];
  const before = game.hostState();
  round.submitterId = v1;
  assert.deepEqual(game.hostState(), before);
  round.submitterId = submitterId;
  assert.equal('submitterId' in before, false);
  assert.equal(before.round!.track.uri.startsWith('spotify:track:'), true);
  assert.equal(game.playerState('ghost'), null);
  for (const { playerId } of players) {
    const s = game.playerState(playerId)!;
    assert.equal('submitterId' in s, false);
    assert.deepEqual(Object.keys(s.round!.track).sort(), ['albumArt', 'artists', 'name']);
    assert.equal(s.round!.isYours, playerId === submitterId);
    assert.deepEqual(Object.keys(s.you).sort(), ['colour', 'id', 'name', 'score'], 'you carries more, such as the token or a song uri');
    assert.equal(s.players.length, 3);
    assert.deepEqual(Object.keys(s.players[0]).sort(), ['colour', 'connected', 'id', 'name', 'score', 'submittedCount']);
  }

  assertCodes([
    ['the submitter cannot vote', game.castVote(submitterId, v1), 'action-rejected'],
    ['an unknown voter', game.castVote('ghost', submitterId), 'bad-room'],
    ['an unknown guess', game.castVote(v1, 'ghost'), 'action-rejected'],
    ['a guess at yourself', game.castVote(v1, v1), 'action-rejected'],
    ['start twice', game.startGame(), 'action-rejected'],
    ['a song after the start', game.submitTrack(v1, track('late')), 'action-rejected'],
    ['drop a song after the start', game.unsubmitTrack(v1, v1), 'action-rejected'],
    ['auto-submit after the start', await game.autoSubmit(v1, [track('late')]), 'action-rejected'],
  ]);
  const scores = () => [v1, v2].map((id) => game.getRoom()!.players.get(id)!.score);
  game.getRoom()!.players.get(v2)!.score = 3;
  assertCodes([
    ['a wrong guess counts', game.castVote(v1, v2), 'ok'],
    ['one vote each', game.castVote(v1, submitterId), 'action-rejected'],
  ]);
  assert.equal(game.playerState(v1)!.round!.yourGuessId, v2);

  game.setPlayerConnected(v1, false); // a voter who drops off or comes back does not end the round for the others
  assert.equal(game.getRoom()!.phase, 'playing');
  assert.deepEqual([game.hostState().round!.votedCount, game.hostState().round!.expectedVoters], [1, 2]);
  game.setPlayerConnected(v1, true);
  assert.equal(game.getRoom()!.phase, 'playing');

  assert.equal(game.castVote(v2, submitterId).ok, true);
  assert.equal(game.getRoom()!.phase, 'reveal'); // both non-submitters voted
  const reveal = game.getRoom()!.lastReveal!;
  assert.equal(reveal.endReason, 'all-voted');
  assert.equal(reveal.submitterId, submitterId);
  assert.deepEqual(reveal.correctPlayerIds, [v2]);
  assert.deepEqual(reveal.scores, players.map(({ playerId }) => ({ playerId, score: playerId === v2 ? 4 : 0, gained: playerId === v2 ? 1 : 0 })));
  assert.deepEqual(Object.keys(reveal.track).sort(), ['albumArt', 'artists', 'name']);
  assertCodes([['the vote that arrives just too late', game.castVote(v2, submitterId), 'action-rejected']]);
  game.skipRound(); // the round already ended on the last vote
  assert.deepEqual(scores(), [0, 4]);
  assert.equal(game.getRoom()!.lastReveal!.endReason, 'all-voted');
});

test('the round ends on the last missing vote, in either order, or when that voter drops off', () => {
  const first = startedGame(3);
  const [right, wrong] = first.voters;
  game.castVote(right, first.submitterId);
  game.castVote(wrong, right);
  const gained = game.getRoom()!.lastReveal!.scores.filter((s) => s.playerId !== first.submitterId).map((s) => [s.playerId, s.gained]);
  assert.deepEqual(gained.sort(), [[right, 1], [wrong, 0]].sort());

  const { submitterId, voters: [voterA, voterB] } = startedGame(3);
  game.castVote(voterA, submitterId);
  assert.equal(game.getRoom()!.phase, 'playing'); // voterB has not voted yet
  game.setPlayerConnected(voterB, false);
  assert.equal(game.getRoom()!.phase, 'reveal');

  for (const id of startedGame(3).voters) game.setPlayerConnected(id, false);
  assert.equal(game.getRoom()!.phase, 'playing', 'the round ends without a vote when every voter drops off');
});

test('round flow: trackEnded waits for playback, endRound runs once, nextRound only leaves a reveal', (t) => {
  t.mock.method(Math, 'random', () => 0.999999); // the highest draw: the shuffle must stay inside the rounds
  const { submitterId, voters: [voter] } = startedGame(2);
  game.trackEnded(); // no device, so startedAt stays 0
  assert.equal(game.getRoom()!.phase, 'playing');
  game.nextRound(); // still playing: ignored
  assert.equal(game.getRoom()!.roundIndex, 0);

  game.skipRound();
  game.skipRound(); // second call: no-op, phase already 'reveal'
  game.trackEnded(); // third trigger, also a no-op
  assert.equal(game.getRoom()!.lastReveal!.endReason, 'skipped');
  assert.equal(game.getRoom()!.lastReveal!.submitterId, submitterId);
  assert.equal(game.getRoom()!.phase, 'reveal');
  assert.equal(game.getRoom()!.lastReveal!.isLastRound, false);
  assertCodes([['a first vote that arrives just too late', game.castVote(voter, submitterId), 'action-rejected']]);

  game.nextRound();
  assert.equal(game.getRoom()!.phase, 'playing');
  assert.equal(game.getRoom()!.roundIndex, 1);
  assert.equal(game.getRoom()!.lastReveal, null);
  const round = game.getRoom()!.rounds[1];
  round.startedAt = Date.now();
  game.trackEnded(); // the SDK's spurious signal right after play()
  assert.equal(game.getRoom()!.phase, 'playing');
  round.startedAt = Date.now() - 4000;
  game.trackEnded();
  assert.equal(game.getRoom()!.lastReveal!.endReason, 'track-ended');
  assert.equal(game.getRoom()!.lastReveal!.isLastRound, true);
  game.nextRound();
  assert.equal(game.getRoom()!.phase, 'finished');
  assert.equal(game.hostState().round, null);
});
