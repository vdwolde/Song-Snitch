// Exercises the pure state transitions with no Spotify I/O: leaving the module-level
// deviceId unset makes armRound() take its "no device yet" branch, so startGame/
// startRound never touch the network. No module re-import is needed: every test calls
// createRoom() first, which replaces the room.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as game from './game';
import { MAX_PLAYERS, type PlayerColour, type RoomMode } from '../shared/types';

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

const fullRoom = () => {
  const code = freshRoom();
  const colours = ['pink', 'orange', 'amber', 'yellow', 'green', 'sky', 'violet', 'lime'] as const;
  assert.equal(colours.length, MAX_PLAYERS);
  for (let i = 0; i < MAX_PLAYERS; i++) join(code, `P${i}`, colours[i]);
  return code;
};
const lobbyWithAlice = () => {
  const code = freshRoom();
  join(code, 'Alice', 'pink');
  return code;
};

const JOIN_REFUSALS: [string, () => string, (code: string) => ReturnType<typeof game.joinRoom>, string][] = [
  ['an unknown room code', freshRoom, () => game.joinRoom('ZZZZ', 'X', 'pink'), 'bad-room'],
  ['a blank name', freshRoom, (code) => game.joinRoom(code, '   ', 'pink'), 'bad-room'],
  ['an unknown colour', freshRoom, (code) => game.joinRoom(code, 'X', 'red' as PlayerColour), 'bad-room'],
  ['a taken colour', lobbyWithAlice, (code) => game.joinRoom(code, 'Bob', 'pink'), 'colour-taken'],
  ['a taken name, case-insensitive', lobbyWithAlice, (code) => game.joinRoom(code, 'alice', 'amber'), 'name-taken'],
  ['a full room', fullRoom, (code) => game.joinRoom(code, 'Overflow', 'pink'), 'room-full'],
  ['a game in progress', () => startedGame(2).code, (code) => game.joinRoom(code, 'Carol', 'lime'), 'game-in-progress'],
];
for (const [label, setup, attempt, expectedCode] of JOIN_REFUSALS) {
  test(`joinRoom refuses ${label}`, () => {
    const r = attempt(setup());
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.code, expectedCode);
  });
}

test('joinRoom: code is case-insensitive, name is trimmed and capped', () => {
  const code = freshRoom();
  const p = join(code.toLowerCase(), '  ' + 'n'.repeat(30) + '  ', 'pink');
  assert.equal(game.getRoom()!.players.get(p.playerId)!.name, 'n'.repeat(24));
  assert.ok(game.isValidPlayerToken(p.token));
  assert.equal(game.isValidPlayerToken('nope'), false);
});

test('rejoinPlayer reconnects by token and refuses an unknown one', () => {
  const code = freshRoom();
  const a = join(code, 'Alice', 'pink');
  game.setPlayerConnected(a.playerId, false);
  assert.equal(game.getRoom()!.players.get(a.playerId)!.connected, false);
  const r = game.rejoinPlayer(code.toLowerCase(), a.token);
  assert.equal(r.ok && r.value.playerId, a.playerId);
  assert.equal(game.getRoom()!.players.get(a.playerId)!.connected, true);
  const bad = game.rejoinPlayer(code, 'unknown');
  assert.equal(!bad.ok && bad.code, 'bad-room');
});

const CREATE_ROOM_OPTIONS: [string, [number, RoomMode?], 'mode' | 'songsPerPlayer', string | number][] = [
  ['mode defaults to manual', [2], 'mode', 'manual'],
  ['mode top-tracks is kept', [2, 'top-tracks'], 'mode', 'top-tracks'],
  ['an unknown mode becomes manual', [2, 'nonsense' as unknown as RoomMode], 'mode', 'manual'],
  ['songsPerPlayer 0 clamps to 1', [0], 'songsPerPlayer', 1],
  ['songsPerPlayer 9 clamps to 5', [9], 'songsPerPlayer', 5],
  ['songsPerPlayer NaN falls back to the default 3', [Number.NaN], 'songsPerPlayer', 3],
  ['songsPerPlayer 2.6 rounds to 3', [2.6], 'songsPerPlayer', 3],
];
for (const [label, args, field, expected] of CREATE_ROOM_OPTIONS) {
  test(`createRoom: ${label}`, () => {
    game.createRoom(...args);
    assert.equal(game.getRoom()![field], expected);
  });
}

test('startGame refuses with fewer than 2 players or incomplete submissions, then shuffles every submission exactly once', () => {
  const code = freshRoom(2);
  const a = join(code, 'Alice', 'pink');
  assert.equal(game.startGame().ok, false); // only 1 player

  const b = join(code, 'Bob', 'amber');
  game.submitTrack(a.playerId, track('a1'));
  assert.equal(game.startGame().ok, false); // Alice has 1/2, Bob has 0/2

  game.submitTrack(a.playerId, track('a2'));
  game.submitTrack(b.playerId, track('b1'));
  game.submitTrack(b.playerId, track('b2'));
  assert.equal(game.startGame().ok, true);
  assert.equal(game.getRoom()!.rounds.length, 4);
  const ids = game.getRoom()!.rounds.map((r) => r.track.id).sort();
  assert.deepEqual(ids, ['a1', 'a2', 'b1', 'b2']);
});

test('duplicate and over-cap submitTrack return submit-rejected, not bad-room', () => {
  const code = freshRoom(1);
  const a = join(code, 'Alice', 'pink');
  const b = join(code, 'Bob', 'amber');
  game.submitTrack(a.playerId, track('shared'));

  const dup = game.submitTrack(b.playerId, track('shared'));
  assert.equal(dup.ok, false);
  assert.equal(!dup.ok && dup.code, 'submit-rejected');

  const overCap = game.submitTrack(a.playerId, track('a2'));
  assert.equal(overCap.ok, false);
  assert.equal(!overCap.ok && overCap.code, 'submit-rejected');
});

test('unsubmitTrack removes a song in manual mode and only in the lobby, and is rejected in top-tracks mode', () => {
  const code = freshRoom(2);
  const a = join(code, 'Alice', 'pink');
  game.submitTrack(a.playerId, track('a1'));
  game.submitTrack(a.playerId, track('a2'));
  assert.equal(game.unsubmitTrack(a.playerId, 'a1').ok, true);
  assert.deepEqual(game.playerState(a.playerId)!.yourSubmissions.map((t) => t.id), ['a2']);
  const { submitterId } = startedGame(2);
  assert.equal(game.unsubmitTrack(submitterId, submitterId).ok, false);

  const topTracks = join(freshRoom(1, 'top-tracks'), 'Alice', 'pink');
  // Seed a submission directly, matching how other tests seed state without going
  // through submitTrack's own validation.
  game.getRoom()!.players.get(topTracks.playerId)!.submissions.push(track('a1'));

  const r = game.unsubmitTrack(topTracks.playerId, 'a1');
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.code, 'submit-rejected');
  assert.equal(game.getRoom()!.players.get(topTracks.playerId)!.submissions.length, 1);
});

test('autoSubmit is refused outside top-tracks mode; in it, it fills from candidates, skips room-wide duplicates, and reports a short pool', async () => {
  const manual = join(freshRoom(1), 'Alice', 'pink'); // manual mode
  assert.equal((await game.autoSubmit(manual.playerId, [track('x')])).ok, false);

  const code = freshRoom(2, 'top-tracks');
  const a = join(code, 'Alice', 'pink');
  const b = join(code, 'Bob', 'amber');
  game.getRoom()!.players.get(b.playerId)!.submissions.push(track('shared'));

  // No Spotify session in tests, so playableIds throws 'not-authed' and autoSubmit
  // fails open — every candidate counts as playable. The room-wide duplicate scan
  // still filters out 'shared'.
  const short = await game.autoSubmit(a.playerId, [track('shared'), track('only-one')]);
  assert.equal(short.ok, false);
  assert.equal(!short.ok && short.code, 'submit-rejected');
  assert.equal(game.getRoom()!.players.get(a.playerId)!.submissions.length, 1);

  const filled = await game.autoSubmit(a.playerId, [track('second')]);
  assert.equal(filled.ok, true);
  assert.equal(game.getRoom()!.players.get(a.playerId)!.submissions.length, 2);
});

test('voting: invalid votes are refused, a correct guess is +1, and the reveal scores every player', () => {
  const { players, submitterId, voters: [v1, v2] } = startedGame(3);
  assert.equal(game.castVote(submitterId, v1).ok, false); // the submitter cannot vote
  assert.equal(game.castVote('ghost', submitterId).ok, false);
  assert.equal(game.castVote(v1, 'ghost').ok, false);
  assert.equal(game.castVote(v1, v1).ok, false);
  assert.equal(game.castVote(v1, v2).ok, true); // a wrong guess
  assert.equal(game.castVote(v1, submitterId).ok, false); // already voted
  assert.equal(game.playerState(v1)!.round!.yourGuessId, v2);
  assert.equal(game.hostState().round!.votedCount, 1);
  assert.equal(game.hostState().round!.expectedVoters, 2);

  assert.equal(game.castVote(v2, submitterId).ok, true); // the correct guess
  assert.equal(game.getRoom()!.phase, 'reveal'); // all-voted (2 of 2 non-submitters)
  const reveal = game.getRoom()!.lastReveal!;
  assert.equal(reveal.endReason, 'all-voted');
  assert.deepEqual(reveal.correctPlayerIds, [v2]);
  assert.equal(reveal.scores.length, players.length);
  assert.deepEqual(reveal.scores.find((s) => s.playerId === v2), { playerId: v2, score: 1, gained: 1 });
  assert.deepEqual(reveal.scores.find((s) => s.playerId === v1), { playerId: v1, score: 0, gained: 0 });
  assert.deepEqual(Object.keys(reveal.track).sort(), ['albumArt', 'artists', 'name']);

  assert.equal(game.castVote(v2, submitterId).ok, false); // round already over
});

test('a correct guess adds one point to the score so far, and a late Skip changes nothing', () => {
  const { submitterId, voters: [v1, v2] } = startedGame(3);
  const scores = () => [v1, v2].map((id) => game.getRoom()!.players.get(id)!.score);
  game.getRoom()!.players.get(v2)!.score = 3;
  game.castVote(v1, v2);
  game.castVote(v2, submitterId);
  game.skipRound(); // the round already ended on the last vote
  assert.deepEqual(scores(), [0, 4]);
  assert.equal(game.getRoom()!.lastReveal!.endReason, 'all-voted');
});

test('the roster names each player with their own values', () => {
  const code = freshRoom(1);
  const a = join(code, 'Alice', 'pink');
  game.submitTrack(a.playerId, track('a1'));
  assert.deepEqual(game.hostState().players, [{ id: a.playerId, name: 'Alice', colour: 'pink', connected: true, score: 0, submittedCount: 1 }]);
});

// 'bad-room' signs a phone out (src/PlayerApp.tsx), so it may only mean: no such room or player.
test('every refusal of a known player is action-rejected, never bad-room', async () => {
  const codeOf = (r: game.Result<unknown>) => (r.ok ? 'ok' : r.code);
  const lobby = freshRoom(1, 'top-tracks');
  const alone = join(lobby, 'Alice', 'pink');
  assert.equal(codeOf(game.startGame()), 'action-rejected'); // one player
  join(lobby, 'Bob', 'amber');
  assert.equal(codeOf(game.startGame()), 'action-rejected'); // no songs yet
  assert.equal(codeOf(game.submitTrack('ghost', track('x'))), 'bad-room');
  assert.equal(codeOf(game.unsubmitTrack('ghost', 'x')), 'bad-room');
  assert.equal(codeOf(await game.autoSubmit('ghost', [])), 'bad-room');
  assert.equal(codeOf(game.castVote('ghost', alone.playerId)), 'bad-room');
  const waiting = game.autoSubmit(alone.playerId, [track('x')]);
  freshRoom(); // the host replaces the room while Spotify answers
  assert.equal(codeOf(await waiting), 'bad-room');

  const { submitterId, voters: [v1, v2] } = startedGame(3);
  const refused = [
    game.startGame(),
    game.submitTrack(v1, track('late')),
    game.unsubmitTrack(v1, v1),
    await game.autoSubmit(v1, [track('late')]),
    game.castVote(v1, 'ghost'),
    game.castVote(submitterId, v1),
    game.castVote(v1, v1),
  ];
  game.castVote(v1, v2);
  refused.push(game.castVote(v1, v2)); // twice
  game.skipRound();
  refused.push(game.castVote(v2, submitterId)); // the vote that arrives just too late
  assert.deepEqual(refused.map(codeOf), Array(refused.length).fill('action-rejected'));
});

test('scoring does not depend on vote order: the first voter guesses right, the second wrong', () => {
  const { submitterId, voters: [v1, v2] } = startedGame(3);
  game.castVote(v1, submitterId);
  game.castVote(v2, v1);
  assert.deepEqual(game.getRoom()!.lastReveal!.scores.filter((s) => s.playerId !== submitterId).map((s) => [s.playerId, s.gained]).sort(), [[v1, 1], [v2, 0]].sort());
});

test('a disconnect can complete a round', () => {
  const { submitterId, voters: [voterA, voterB] } = startedGame(3);
  game.castVote(voterA, submitterId);
  assert.equal(game.getRoom()!.phase, 'playing'); // voterB hasn't voted yet

  game.setPlayerConnected(voterB, false); // voterB drops off mid-round
  assert.equal(game.getRoom()!.phase, 'reveal'); // re-run all-voted check completes it
});

test('a player who voted and drops off or comes back does not end the round for the others', () => {
  const { submitterId, voters: [voterA, voterB] } = startedGame(3);
  game.castVote(voterA, submitterId);
  game.setPlayerConnected(voterA, false);
  assert.equal(game.getRoom()!.phase, 'playing');
  assert.deepEqual([game.hostState().round!.votedCount, game.hostState().round!.expectedVoters], [1, 2]);
  game.setPlayerConnected(voterA, true);
  assert.equal(game.getRoom()!.phase, 'playing');
  assert.equal(game.castVote(voterB, submitterId).ok, true);
  assert.equal(game.getRoom()!.lastReveal!.endReason, 'all-voted');
});

test('the submitter is hidden from the host and players until the reveal, and appears only there', () => {
  // A plain substring search for the submitter's id is NOT a valid test here: every
  // player's id is legitimately public via the roster (players[], needed for voting
  // buttons), so it always appears regardless of any real leak. The property that
  // actually matters is that the shared host screen's output doesn't *depend* on who
  // submitted the playing track — proven by mutating it and diffing the rebuilt state.
  const { players, submitterId } = startedGame(2);
  const room = game.getRoom()!;
  const round = room.rounds[room.roundIndex];
  const before = game.hostState();
  round.submitterId = players.find((p) => p.playerId !== submitterId)!.playerId;
  const after = game.hostState();
  round.submitterId = submitterId; // restore before the rest of the test runs
  assert.deepEqual(after, before);

  assert.equal('submitterId' in game.hostState(), false);
  for (const { playerId } of players) {
    const s = game.playerState(playerId)!;
    assert.equal('submitterId' in s, false);
    assert.deepEqual(Object.keys(s.round!.track).sort(), ['albumArt', 'artists', 'name']);
    assert.equal(s.round!.isYours, playerId === submitterId);
    assert.equal(s.players.length, 2);
    assert.deepEqual(Object.keys(s.players[0]).sort(), ['colour', 'connected', 'id', 'name', 'score', 'submittedCount']);
  }
  assert.equal(game.playerState('ghost'), null);
  assert.equal(game.hostState().round!.track.uri.startsWith('spotify:track:'), true);

  game.skipRound();
  assert.equal(game.getRoom()!.lastReveal!.submitterId, submitterId);
});

test('round flow: trackEnded waits for playback, endRound runs once, nextRound only leaves a reveal', () => {
  startedGame(2);
  game.trackEnded(); // no device, so startedAt stays 0
  assert.equal(game.getRoom()!.phase, 'playing');
  game.nextRound(); // still playing: ignored
  assert.equal(game.getRoom()!.roundIndex, 0);

  game.skipRound();
  game.skipRound(); // second call: no-op, phase already 'reveal'
  game.trackEnded(); // third trigger, also a no-op
  assert.equal(game.getRoom()!.lastReveal!.endReason, 'skipped');
  assert.equal(game.getRoom()!.phase, 'reveal');
  assert.equal(game.getRoom()!.lastReveal!.isLastRound, false);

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
