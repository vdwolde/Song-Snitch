// The /ws route and the message parser, driven with fake sockets: no port, and a stubbed fetch for Spotify.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { parseClientMsg } from './client-msg';
import * as game from './game';
import * as spotify from './spotify';
import { registerWs } from './ws';
import { REVEAL_SUSPENSE_MS, type ServerMsg } from '../shared/types';

// Never restored: nothing in this file may reach Spotify.
globalThis.fetch = (async (url: string) => ({
  ok: !url.includes('/tracks'), // a failed playability check counts every candidate as playable
  json: async () =>
    url.includes('/api/token') ? { access_token: 'a', refresh_token: 'r', expires_in: 3600 } : { display_name: 'Host', product: 'premium' },
})) as unknown as typeof fetch;

const state = new URL(spotify.loginUrl('http://127.0.0.1/callback')).searchParams.get('state')!;
const login = await spotify.handleCallback('code', state);
assert.ok(login.ok);
const cookie = `songsnitch_host=${login.sessionToken}`;

let route: (socket: unknown, req: FastifyRequest) => void;
registerWs({ get: (_path: string, _options: unknown, handler: typeof route) => (route = handler) } as unknown as FastifyInstance);

function connect(ip = '127.0.0.1', headers: { cookie?: string } = {}) {
  const on: Record<string, (data: Buffer) => void> = {};
  const got: ServerMsg[] = [];
  const socket = {
    readyState: 1,
    send: (data: string) => void got.push(JSON.parse(data)),
    close: () => {
      socket.readyState = 3;
      on.close(Buffer.alloc(0)); // as a ws.WebSocket does, only later
    },
    on: (event: string, cb: (data: Buffer) => void) => (on[event] = cb),
  };
  route(socket, { ip, headers } as FastifyRequest);
  return {
    socket,
    got,
    send: (msg: unknown) => on.message(Buffer.from(typeof msg === 'string' ? msg : JSON.stringify(msg))),
    last: <T extends ServerMsg['t']>(t: T) => got.filter((m) => m.t === t).at(-1) as Extract<ServerMsg, { t: T }> | undefined,
  };
}

const TRACK = { id: 't1', uri: 'spotify:track:t1', name: 'Song', artists: '', albumArt: null, durationMs: 1000 };

const BAD: unknown[] = [
  'not json', 'null', '5', '"host:hello"', '[]', {}, { t: 1 }, { t: 'nope' }, { t: 'host:nope' },
  { t: 'host:deviceReady' }, { t: 'host:deviceReady', deviceId: '' }, { t: 'host:deviceReady', deviceId: 'd'.repeat(129) },
  { t: 'player:join' }, { t: 'player:join', code: 1, name: 'A', colour: 'pink' }, { t: 'player:join', code: 'ABCD', name: {}, colour: 'pink' },
  { t: 'player:join', code: 'ABCD', name: 'A', colour: 7 }, { t: 'player:join', code: 'ABCD', name: 'n'.repeat(101), colour: 'pink' },
  { t: 'player:rejoin', code: 'ABCD' }, { t: 'player:rejoin', token: 'x' },
  { t: 'player:submit' }, { t: 'player:submit', track: null },
  ...[
    { id: '' }, { id: 5 }, { id: 'i'.repeat(65) }, { name: '' }, { name: {} }, { artists: null }, { uri: 'spotify:album:t1' }, { uri: 'spotify:track:t1?x=1' }, { uri: 'xspotify:track:t1' },
    { uri: `spotify:track:${'u'.repeat(100)}` }, { albumArt: 1 }, { albumArt: 'a'.repeat(1001) }, { albumArt: undefined },
  ].map((patch) => ({ t: 'player:submit', track: { ...TRACK, ...patch } })),
  { t: 'player:unsubmit' }, { t: 'player:unsubmit', trackId: 3 },
  { t: 'player:autoSubmit' }, { t: 'player:autoSubmit', candidates: 'abc' }, { t: 'player:autoSubmit', candidates: { length: 1 } },
  { t: 'player:vote' }, { t: 'player:vote', guessId: ['p'] },
  { t: 'host:remove' }, { t: 'host:remove', playerId: 7 }, { t: 'host:remove', playerId: 'p'.repeat(65) },
  { t: 'host:setLeader' }, { t: 'host:setLeader', playerId: 7 }, { t: 'host:setLeader', playerId: 'p'.repeat(65) },
  { t: 'player:peek' }, { t: 'player:peek', code: 7 }, { t: 'player:peek', code: 'c'.repeat(17) },
];

test('parseClientMsg drops a message that does not fit and rebuilds the rest from its known fields', () => {
  for (const bad of BAD) {
    const raw = typeof bad === 'string' ? bad : JSON.stringify(bad);
    assert.equal(parseClientMsg(raw), null, raw.slice(0, 120));
  }
  const good = [
    { t: 'host:hello' }, { t: 'host:start' }, { t: 'host:skip' }, { t: 'host:trackEnded' }, { t: 'host:next' },
    { t: 'host:hold' }, { t: 'host:retry' }, { t: 'host:endGame' }, { t: 'host:playAgain' }, { t: 'host:newRoom' },
    { t: 'host:createRoom', songsPerPlayer: 2, mode: 'top-tracks', autoNext: true, answerSeconds: 30, theme: 'Road trip' },
    { t: 'host:setLeader', playerId: 'p_1' }, { t: 'host:setLeader', playerId: null },
    { t: 'player:peek', code: 'ABCD' }, { t: 'player:start' }, { t: 'player:reveal' }, { t: 'player:next' },
    { t: 'host:remove', playerId: 'p_1' },
    { t: 'host:deviceReady', deviceId: 'd' },
    { t: 'player:join', code: 'ABCD', name: 'Ann', colour: 'pink' },
    { t: 'player:rejoin', code: 'ABCD', token: 'x' },
    { t: 'player:submit', track: TRACK },
    { t: 'player:unsubmit', trackId: 't1' },
    { t: 'player:autoSubmit', candidates: [TRACK] },
    { t: 'player:vote', guessId: 'p_1' },
  ];
  const parse = (msg: object) => parseClientMsg(JSON.stringify(msg));
  for (const msg of good) assert.deepEqual(parse({ ...msg, extra: 1 }), msg);
  assert.deepEqual(parse({ t: 'player:submit', track: { ...TRACK, extra: 1 } }), { t: 'player:submit', track: TRACK });
  // A long title or list of artists is cut, not dropped: the phone would keep showing the song as added.
  const long = parse({ t: 'player:submit', track: { ...TRACK, name: 'n'.repeat(501), artists: 'a'.repeat(1001) } });
  assert.deepEqual(long, { t: 'player:submit', track: { ...TRACK, name: 'n'.repeat(500), artists: 'a'.repeat(1000) } });
  // The first 50 candidates count; a bad one among them is left out and none moves up.
  const many = parse({ t: 'player:autoSubmit', candidates: [null, ...Array.from({ length: 50 }, (_, i) => ({ ...TRACK, id: `c${i}` }))] });
  assert.ok(many?.t === 'player:autoSubmit');
  assert.deepEqual([many.candidates.length, many.candidates.at(-1)!.id], [49, 'c48']);
  // The host's form stays lenient: game.createRoom clamps numbers and takes the default for NaN.
  const room = (songsPerPlayer: unknown) => parse({ t: 'host:createRoom', songsPerPlayer, mode: 'weird' });
  const plain = { t: 'host:createRoom', mode: 'manual', autoNext: false, answerSeconds: 0, theme: '' };
  assert.deepEqual(room('x'), { ...plain, songsPerPlayer: Number.NaN });
  assert.deepEqual(room({ valueOf: 1, toString: 1 }), { ...plain, songsPerPlayer: Number.NaN });
  assert.deepEqual(room(null), { ...plain, songsPerPlayer: 0 });
  // An unknown time is off and a long theme is cut: a dropped message would leave the form waiting.
  const options = (answerSeconds: unknown, theme: unknown) => parse({ ...plain, songsPerPlayer: 1, answerSeconds, theme });
  assert.deepEqual(options(45, 't'.repeat(61)), { ...plain, songsPerPlayer: 1, theme: 't'.repeat(60) });
  assert.deepEqual(options('30', { length: 1 }), { ...plain, songsPerPlayer: 1 });
});

test('the /ws route: own state and errors per socket, host actions need this PC and the cookie, one reveal for all', async () => {
  const host = connect('127.0.0.1', { cookie });
  const phoneWithCookie = connect('192.168.1.20', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const code = game.getRoom()!.code;
  const [ann, ben] = [connect('192.168.1.21'), connect('192.168.1.22')];
  for (const bad of BAD) ann.send(bad);
  assert.deepEqual(ann.got, []); // no reply, and the socket keeps working
  ann.send({ t: 'player:join', code, name: 'Ann', colour: 'pink' });
  assert.equal(ann.last('player:state')!.you.name, 'Ann'); // the joiner gets its state at once, not at the next change
  ben.send({ t: 'player:join', code, name: 'Ben', colour: 'amber' });
  ann.send({ t: 'player:submit', track: TRACK });
  ben.send({ t: 'player:submit', track: TRACK }); // taken
  assert.equal(ben.last('error')!.code, 'submit-rejected');
  assert.equal(ann.last('error'), undefined);
  assert.deepEqual([ann, ben].map((p) => p.last('player:state')!.you.name), ['Ann', 'Ben']);
  assert.deepEqual(ann.last('player:state')!.yourSubmissions.map((t) => t.id), ['t1']);
  assert.deepEqual(ben.last('player:state')!.yourSubmissions, []);
  ben.send({ t: 'player:submit', track: { ...TRACK, id: 't2', uri: 'spotify:track:t2' } });

  phoneWithCookie.send({ t: 'host:start' });
  assert.equal(phoneWithCookie.last('error')?.code, 'not-host', 'a phone with the host cookie starts the game');
  assert.equal(game.getRoom()!.phase, 'lobby');
  host.send({ t: 'host:start' });
  const gone = connect('192.168.1.23');
  gone.socket.readyState = 3;
  const open = [host, ann, ben, phoneWithCookie];
  assert.ok(open.every((c) => c.got.every((m) => !JSON.stringify(m).includes('submitterId'))));
  host.send({ t: 'host:skip' });
  const reveals = open.map((c) => JSON.stringify(c.last('reveal')));
  assert.deepEqual(reveals, Array(open.length).fill(reveals[0]));
  assert.ok(reveals[0].includes(game.getRoom()!.lastReveal!.submitterId));
  assert.deepEqual(gone.got, []);
  assert.deepEqual(open.map((c) => c.got.filter((m) => m.t === 'player:identity').length), [0, 1, 1, 0], 'a token reaches another socket');

  // During a reveal the host and a phone come back. The phone's old socket is closed and counts no longer.
  const { playerId, token } = ann.last('player:identity')!;
  const connected = () => game.getRoom()!.players.get(playerId)!.connected;
  const back = connect('192.168.1.21');
  back.send({ t: 'player:rejoin', code, token });
  host.send({ t: 'host:hello' });
  // The same answer, only with less of the wait left.
  const answer = (c: typeof ann) => ({ ...c.last('reveal')!, revealInMs: 0 });
  assert.deepEqual([answer(back), host.got.filter((m) => m.t === 'reveal').length], [answer(ann), 2], 'no reveal on return');
  assert.ok(back.last('reveal')!.revealInMs <= ann.last('reveal')!.revealInMs);
  assert.deepEqual([ann.socket.readyState, connected()], [3, true], 'the old socket stays open, or its close counts');
  const replies = ann.got.length;
  ann.send({ t: 'player:vote', guessId: playerId });
  assert.equal(ann.got.length, replies, 'the old socket is still that player');
  back.socket.close();
  assert.equal(connected(), false, 'a closed socket leaves its player connected');

  // One socket, one player: else the first one stays "connected" with no socket.
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const [dee, eve] = [connect('192.168.1.25'), connect('192.168.1.26')];
  dee.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Dee', colour: 'pink' });
  eve.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Eve', colour: 'amber' });
  const names = () => [...game.getRoom()!.players.values()].map((p) => p.name);
  dee.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Twin', colour: 'lime' });
  assert.deepEqual([names(), dee.last('error')?.code], [['Dee', 'Eve'], 'action-rejected'], 'one socket joins twice');
  dee.send({ t: 'player:rejoin', code: game.getRoom()!.code, token: eve.last('player:identity')!.token });
  dee.socket.close();
  assert.deepEqual([...game.getRoom()!.players.values()].map((p) => p.connected), [false, true], 'one socket takes a second player');
  // A phone of a replaced room signs out and joins again on the same socket, also with another name.
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  eve.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Fay', colour: 'amber' });
  assert.deepEqual(names(), ['Fay'], 'a phone of a replaced room cannot join');

  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'top-tracks' });
  const cy = connect('192.168.1.24');
  cy.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Cy', colour: 'pink' });
  const send = cy.socket.send;
  cy.socket.send = () => {
    cy.socket.send = send;
    throw new Error('socket broke');
  };
  cy.send({ t: 'player:autoSubmit', candidates: [TRACK] }); // an autoSubmit that throws must not end the server
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cy.last('error')!.code, 'submit-rejected');
});

test('host:remove: only this PC, only in the lobby; the seat, its songs and its token are gone', async () => {
  const host = connect('127.0.0.1', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const { code } = game.getRoom()!;
  const [ann, ben, cat] = [connect('192.168.1.31'), connect('192.168.1.32'), connect('192.168.1.33')];
  const song = (id: string) => ({ ...TRACK, id, uri: `spotify:track:${id}` });
  const join = (c: typeof ann, name: string, colour: string) => c.send({ t: 'player:join', code, name, colour });
  join(ann, 'Ann', 'pink');
  join(ben, 'Ben', 'amber');
  join(cat, 'Cat', 'lime');
  ann.send({ t: 'player:submit', track: song('a') });
  ben.send({ t: 'player:submit', track: song('b') });
  const { playerId, token } = cat.last('player:identity')!;
  const names = () => [...game.getRoom()!.players.values()].map((p) => p.name);

  host.send({ t: 'host:start' });
  assert.equal(host.last('error')?.code, 'action-rejected', 'Cat has no song yet');
  for (const other of [connect('192.168.1.34', { cookie }), connect('127.0.0.1')]) {
    other.send({ t: 'host:remove', playerId });
    assert.equal(other.last('error')?.code, 'not-host');
  }
  assert.deepEqual(names(), ['Ann', 'Ben', 'Cat']);

  cat.send({ t: 'player:submit', track: song('c') });
  host.send({ t: 'host:remove', playerId });
  assert.deepEqual(names(), ['Ann', 'Ben']);
  assert.deepEqual(cat.last('error'), { t: 'error', code: 'bad-room', message: game.REMOVED_MESSAGE });
  assert.equal(cat.socket.readyState, 1, 'the removed phone needs its socket to join again');
  for (const c of [host, ann, ben]) {
    const seen = c === host ? c.last('host:state')! : c.last('player:state')!;
    assert.deepEqual(seen.players.map((p) => p.name), ['Ann', 'Ben'], 'a screen does not update at once');
  }
  const before = cat.got.length;
  cat.send({ t: 'player:submit', track: song('d') });
  assert.equal(cat.got.length, before, 'the socket still has the old seat');

  // The old token brings nothing back, and a phone that was away is told why.
  assert.equal(game.isValidPlayerToken(token), false);
  const back = connect('192.168.1.33');
  back.send({ t: 'player:rejoin', code, token });
  assert.deepEqual(back.last('error'), { t: 'error', code: 'bad-room', message: game.REMOVED_MESSAGE });
  assert.deepEqual(names(), ['Ann', 'Ben']);

  // The same socket joins again as a new player; the host removes that one while the phone is away.
  join(cat, 'Cat', 'lime');
  const again = cat.last('player:identity')!.playerId;
  assert.notEqual(again, playerId);
  assert.deepEqual(cat.last('player:state')!.yourSubmissions, []);
  cat.socket.close();
  host.send({ t: 'host:remove', playerId: again });
  host.send({ t: 'host:remove', playerId: again });
  assert.equal(host.last('error')!.message, 'That player is not in the lobby');

  host.send({ t: 'host:start' });
  assert.deepEqual(game.getRoom()!.rounds.map((r) => r.track.id).sort(), ['a', 'b'], 'a removed song plays');
  host.send({ t: 'host:remove', playerId: ann.last('player:identity')!.playerId });
  assert.equal(host.last('error')!.message, 'That player is not in the lobby', 'removed during a round');
  assert.deepEqual(names(), ['Ann', 'Ben']);

  // Removed while Spotify answers an auto-submit: the phone keeps the reason, also after it joined again.
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'top-tracks' });
  const dee = connect('192.168.1.35');
  dee.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Dee', colour: 'pink' });
  dee.send({ t: 'player:autoSubmit', candidates: [song('e')] });
  host.send({ t: 'host:remove', playerId: dee.last('player:identity')!.playerId });
  dee.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Dee', colour: 'pink' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(dee.got.filter((m) => m.t === 'error').map((m) => m.message), [game.REMOVED_MESSAGE]);
});

test('after the final scores: play again keeps the seats, a new room sends every phone to the join screen', () => {
  const host = connect('127.0.0.1', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const { code } = game.getRoom()!;
  const [ann, ben] = [connect('192.168.1.41'), connect('192.168.1.42')];
  ann.send({ t: 'player:join', code, name: 'Ann', colour: 'pink' });
  ben.send({ t: 'player:join', code, name: 'Ben', colour: 'amber' });
  const play = () => {
    ann.send({ t: 'player:submit', track: TRACK });
    ben.send({ t: 'player:submit', track: { ...TRACK, id: 't2', uri: 'spotify:track:t2' } });
    host.send({ t: 'host:start' });
    host.send({ t: 'host:endGame' }); // the song that plays still gets its answer
    assert.equal(host.last('host:state')!.phase, 'reveal');
    host.send({ t: 'host:next' });
    assert.equal(ann.last('player:state')!.phase, 'finished');
  };
  play();
  for (const t of ['host:playAgain', 'host:newRoom', 'host:endGame', 'host:hold']) {
    ann.send({ t });
    assert.equal(ann.last('error')?.code, 'not-host', t);
  }
  assert.equal(host.last('host:state')!.recap!.songs.length, 1);

  host.send({ t: 'host:playAgain' });
  const again = ann.last('player:state')!;
  assert.deepEqual([again.phase, again.code, again.yourSubmissions, again.players.map((p) => p.name)], ['lobby', code, [], ['Ann', 'Ben']]);
  host.send({ t: 'host:newRoom' });
  assert.equal(host.last('error')!.code, 'action-rejected', 'a room closes under a lobby full of players');

  play();
  host.send({ t: 'host:newRoom' });
  assert.equal(host.last('host:state')!.code, '', 'the host does not get the Create room form');
  for (const c of [ann, ben]) assert.deepEqual(c.last('error'), { t: 'error', code: 'bad-room', message: game.CLOSED_MESSAGE });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  ann.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Ann', colour: 'pink' });
  assert.deepEqual([...game.getRoom()!.players.values()].map((p) => p.name), ['Ann'], 'the same phone joins the new room');
});

test('a phone on the join screen hears which colours are taken, and nothing else about the room', () => {
  const host = connect('127.0.0.1', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const { code } = game.getRoom()!;
  const [ann, ben] = [connect('192.168.1.51'), connect('192.168.1.52')];
  ann.send({ t: 'player:peek', code: 'IIII' }); // no room code has an I
  assert.deepEqual(ann.got, [], 'an unknown code gets an answer');
  ann.send({ t: 'player:peek', code: code.toLowerCase() });
  ben.send({ t: 'player:peek', code });
  assert.deepEqual(ann.got.at(-1), { t: 'room:colours', code, taken: [] });
  ann.send({ t: 'player:join', code, name: 'Ann', colour: 'pink' });
  assert.deepEqual(ben.got.at(-1), { t: 'room:colours', code, taken: ['pink'] }, 'the other phone does not hear it');
  assert.deepEqual(ann.last('room:colours')!.taken, [], 'a phone hears that its own new colour is gone');
  ben.send({ t: 'player:join', code, name: 'Ben', colour: 'pink' });
  assert.equal(ben.last('error')!.code, 'colour-taken');
  host.send({ t: 'host:remove', playerId: ann.last('player:identity')!.playerId });
  assert.deepEqual(ben.last('room:colours')!.taken, [], 'a refused phone hears nothing more');
  ben.send({ t: 'player:join', code, name: 'Ben', colour: 'pink' });
  const heard = ben.got.filter((m) => m.t === 'room:colours').length;
  ann.send({ t: 'player:peek', code });
  ann.send({ t: 'player:join', code, name: 'Ann', colour: 'amber' });
  assert.equal(ben.got.filter((m) => m.t === 'room:colours').length, heard, 'a player still gets the join screen\'s messages');

  // The host replaces the room: the phone with the old seat looks at the new one, and hears each change in it.
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const next = game.getRoom()!.code;
  ben.send({ t: 'player:peek', code: next });
  ann.send({ t: 'player:join', code: next, name: 'Ann', colour: 'lime' });
  assert.deepEqual(ben.got.at(-1), { t: 'room:colours', code: next, taken: ['lime'] }, 'the old seat keeps the new colours away');
});

test('the game leader: chosen on this PC in the lobby, runs the game from a phone, and only that phone does', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const host = connect('127.0.0.1', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual', theme: ' Road trip ' });
  const { code } = game.getRoom()!;
  const [ann, ben] = [connect('192.168.1.61'), connect('192.168.1.62')];
  ann.send({ t: 'player:join', code, name: 'Ann', colour: 'pink' });
  ben.send({ t: 'player:join', code, name: 'Ben', colour: 'amber' });
  ann.send({ t: 'player:submit', track: TRACK });
  ben.send({ t: 'player:submit', track: { ...TRACK, id: 't2', uri: 'spotify:track:t2' } });
  const id = (c: typeof ann) => c.last('player:identity')!.playerId;
  const phase = () => game.getRoom()!.phase;
  assert.deepEqual([ann.last('player:state')!.theme, host.last('host:state')!.theme], ['Road trip', 'Road trip']);

  ann.send({ t: 'host:setLeader', playerId: id(ann) });
  assert.equal(ann.last('error')!.code, 'not-host', 'a player takes the job');
  host.send({ t: 'host:setLeader', playerId: 'ghost' });
  assert.equal(host.last('error')!.code, 'action-rejected');
  ann.send({ t: 'player:start' });
  assert.deepEqual([ann.last('error')!.code, phase()], ['action-rejected', 'lobby'], 'a phone starts the game without the job');
  host.send({ t: 'host:setLeader', playerId: id(ann) });
  assert.equal(ben.last('player:state')!.leaderId, id(ann));

  const outsider = connect('192.168.1.63');
  const refused = (msg: string, during: string) => {
    for (const c of [ben, outsider]) {
      c.send({ t: msg });
      assert.deepEqual([c.last('error')!.message, phase()], ['Only the game leader can do that', during], msg);
    }
  };
  refused('player:start', 'lobby');
  ann.send({ t: 'player:start' });
  assert.equal(phase(), 'playing');
  host.send({ t: 'host:setLeader', playerId: id(ben) });
  assert.equal(host.last('error')!.code, 'action-rejected', 'the job moves during a game');
  refused('player:reveal', 'playing');
  ann.send({ t: 'player:next' });
  assert.equal(phase(), 'playing', 'next skips a song');
  ann.send({ t: 'player:reveal' });
  assert.equal(phase(), 'reveal');
  refused('player:next', 'reveal');
  ann.send({ t: 'player:next' });
  assert.equal(phase(), 'reveal', 'the answer goes away before the room saw it');
  t.mock.timers.tick(REVEAL_SUSPENSE_MS);
  ann.send({ t: 'player:next' });
  assert.deepEqual([phase(), game.getRoom()!.roundIndex], ['playing', 1]);

  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'top-tracks', theme: 'Road trip' });
  assert.equal(game.getRoom()!.theme, '', 'a theme in a mode where nobody picks');
  const cat = connect('192.168.1.64');
  cat.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Cat', colour: 'pink' });
  host.send({ t: 'host:setLeader', playerId: id(cat) });
  host.send({ t: 'host:remove', playerId: id(cat) });
  assert.equal(host.last('host:state')!.leaderId, null, 'a removed player keeps the job');
});

test('a song length from a phone: a wrong one never ends the round, and Spotify\'s own length wins', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0.999999); // the shuffle keeps the join order: Ann's song plays first
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const stub = globalThis.fetch;
  t.after(() => (globalThis.fetch = stub));
  // Spotify's answers: the search knows the song 'searched', the playability check the song 'checked'.
  globalThis.fetch = (async (url: string) => ({
    ok: true,
    json: async () => ({
      tracks: url.includes('/search?')
        ? { items: [{ id: 'searched', uri: 'spotify:track:searched', name: 'S', duration_ms: 200_000, artists: [], album: { images: [] } }] }
        : [{ id: 'checked', uri: 'spotify:track:checked', duration_ms: 200_000 }],
    }),
  })) as unknown as typeof fetch;
  await spotify.search('s');
  game.setDeviceReady('device');

  const DAY = 86_400_000;
  // [the phone's report, the song, the length kept from it, ms after the start at which the timer ends the round]
  const rows: [unknown, string, number, number | null][] = [
    [1, 'x', 1000, null],
    [999, 'x', 1000, null],
    [0, 'x', 1000, null],
    [-5, 'x', 1000, null],
    ['200000', 'x', 1000, null],
    [null, 'x', 1000, null],
    [undefined, 'x', 1000, null],
    [DAY + 1, 'x', 1000, null],
    [1e12, 'x', 1000, null],
    [1000, 'x', 1000, null],
    [1001, 'x', 1001, 2501],
    [200_000, 'x', 200_000, 201_500],
    [DAY, 'x', DAY, DAY + 1500],
    [1, 'searched', 1000, 201_500],
    [5000, 'searched', 5000, 201_500],
    [1, 'checked', 1000, 201_500],
  ];
  for (const [report, id, kept, endsAt] of rows) {
    const label = `${String(report)} for ${id}`;
    const sent = { ...TRACK, id, uri: `spotify:track:${id}`, durationMs: report };
    const msg = parseClientMsg(JSON.stringify({ t: 'player:submit', track: sent }));
    assert.ok(msg?.t === 'player:submit', `${label}: the song is dropped`);
    assert.equal(msg.track.durationMs, kept, label);
    game.createRoom(1, id === 'checked' ? 'top-tracks' : 'manual');
    const { code } = game.getRoom()!;
    const [ann, ben] = (['pink', 'amber'] as const).map((colour) => {
      const r = game.joinRoom(code, colour, colour);
      assert.ok(r.ok);
      return r.value.playerId;
    });
    if (id === 'checked') await game.autoSubmit(ann, [msg.track]);
    else game.submitTrack(ann, msg.track);
    game.submitTrack(ben, { ...TRACK, id: 'other', uri: 'spotify:track:other', durationMs: 200_000 });
    assert.ok(game.startGame().ok, label);
    await flush();
    const phase = () => game.getRoom()!.phase;
    t.mock.timers.tick(endsAt === null ? 2 * DAY : endsAt - 1);
    assert.equal(phase(), 'playing', `${label}: the round ends too early`);
    if (endsAt === null) game.castVote(ben, ann); // the others still end it
    else t.mock.timers.tick(1);
    assert.equal(phase(), 'reveal', label);
  }
});

// After the test above, which connected the playback device.
test('the time to answer: counted from the first note, stopped by the last vote, off by default', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(Math, 'random', () => 0.999999); // the shuffle keeps the join order: Ann's song plays first
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const start = async (answerSeconds?: 30) => {
    game.createRoom(1, 'manual', { answerSeconds });
    const { code } = game.getRoom()!;
    const [ann, ben] = (['pink', 'amber'] as const).map((colour) => {
      const r = game.joinRoom(code, colour, colour);
      assert.ok(r.ok);
      return r.value.playerId;
    });
    game.submitTrack(ann, { ...TRACK, id: 'a', uri: 'spotify:track:a', durationMs: 200_000 });
    game.submitTrack(ben, { ...TRACK, id: 'b', uri: 'spotify:track:b', durationMs: 200_000 });
    assert.ok(game.startGame().ok);
    assert.equal(game.hostState().round!.remainingMs, null, 'the clock runs before the song does');
    await flush();
    return { ann, ben };
  };
  const now = () => [game.getRoom()!.phase, game.getRoom()!.lastReveal?.endReason];

  const { ann, ben } = await start(30);
  assert.deepEqual([game.hostState().round!.remainingMs, game.playerState(ben)!.round!.remainingMs], [30_000, 30_000]);
  t.mock.timers.tick(29_999);
  assert.deepEqual([now()[0], game.hostState().round!.remainingMs], ['playing', 1]);
  t.mock.timers.tick(1);
  assert.deepEqual(now(), ['reveal', 'time-up']);
  assert.deepEqual(game.getRoom()!.lastReveal!.guesses, []);

  game.nextRound();
  await flush();
  t.mock.timers.tick(10_000);
  game.castVote(ann, ben);
  assert.deepEqual(now(), ['reveal', 'all-voted']);
  t.mock.timers.tick(60_000);
  assert.deepEqual(now(), ['reveal', 'all-voted'], 'the clock of a round that is over still runs');

  await start();
  assert.equal(game.hostState().round!.remainingMs, null);
  t.mock.timers.tick(200_000);
  assert.equal(now()[0], 'playing', 'a room without a limit ends the round early');
});

// Also after the test that connected the playback device.
test('the host runs a song over the socket: Try again starts it and its clock again, Pause keeps the answer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(Math, 'random', () => 0.999999); // the shuffle keeps the join order: Ann's song plays first
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const stub = globalThis.fetch;
  t.after(() => (globalThis.fetch = stub));
  const plays: ((works: boolean) => void)[] = []; // Spotify's answer to each play command, when the test gives it
  globalThis.fetch = ((url: string) =>
    url.includes('/player/play?') ? new Promise((resolve) => plays.push((works) => resolve({ ok: works, status: works ? 204 : 502 }))) : Promise.resolve({ ok: true })) as unknown as typeof fetch;

  const host = connect('127.0.0.1', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual', autoNext: true, answerSeconds: 30 });
  host.send({ t: 'host:deviceReady', deviceId: 'device' });
  const state = () => host.last('host:state')!;
  assert.deepEqual([state().autoNext, state().answerSeconds], [true, 30], 'a room option is lost');
  const phones = (['pink', 'amber', 'lime'] as const).map((colour, i) => {
    const phone = connect(`192.168.1.7${i}`);
    phone.send({ t: 'player:join', code: state().code, name: colour, colour });
    phone.send({ t: 'player:submit', track: { ...TRACK, id: colour, uri: `spotify:track:${colour}`, durationMs: 40_000 } });
    return phone;
  });
  const answer = async (play: number, works: boolean) => {
    plays[play](works);
    await flush();
  };
  const retry = async () => {
    host.send({ t: 'host:retry' });
    assert.deepEqual([state().round!.playbackFailed, state().round!.remainingMs], [false, null], 'the banner or the old clock stays');
    await flush();
  };
  host.send({ t: 'host:start' });
  await flush();
  await answer(0, false);
  assert.equal(state().round!.playbackFailed, true);
  await retry();
  await answer(1, true);
  assert.equal(state().round!.remainingMs, 30_000);

  // The song started but nobody hears it. Two presses: the answer to the first one comes last, and it is a refusal.
  phones[1].send({ t: 'player:vote', guessId: phones[0].last('player:identity')!.playerId });
  t.mock.timers.tick(20_000);
  await retry();
  await retry();
  await answer(3, true);
  await answer(2, false);
  assert.deepEqual([state().round!.playbackFailed, state().round!.remainingMs, state().round!.votedCount], [false, 30_000, 1]);
  t.mock.timers.tick(29_999);
  assert.equal(state().phase, 'playing', 'a timer of the first start ends the round');
  t.mock.timers.tick(1);
  assert.deepEqual([state().phase, host.last('reveal')!.endReason, host.last('reveal')!.guesses.length], ['reveal', 'time-up', 1]);

  assert.notEqual(state().nextSongInMs, null);
  host.send({ t: 'host:hold' });
  assert.equal(state().nextSongInMs, null);
  t.mock.timers.tick(60_000);
  assert.equal(state().phase, 'reveal', 'the next song starts during a pause');
});
