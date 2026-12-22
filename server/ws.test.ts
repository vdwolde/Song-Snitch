// The /ws route and the message parser, driven with fake sockets: no port, and a stubbed fetch for Spotify.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { parseClientMsg } from './client-msg';
import * as game from './game';
import * as spotify from './spotify';
import { registerWs } from './ws';
import type { ServerMsg } from '../shared/types';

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
    close: () => {},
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
    { durationMs: 0 }, { durationMs: -1 }, { durationMs: '1000' }, { durationMs: null }, { durationMs: 86_400_001 },
  ].map((patch) => ({ t: 'player:submit', track: { ...TRACK, ...patch } })),
  { t: 'player:unsubmit' }, { t: 'player:unsubmit', trackId: 3 },
  { t: 'player:autoSubmit' }, { t: 'player:autoSubmit', candidates: 'abc' }, { t: 'player:autoSubmit', candidates: { length: 1 } },
  { t: 'player:vote' }, { t: 'player:vote', guessId: ['p'] },
];

test('parseClientMsg drops a message that does not fit', () => {
  for (const bad of BAD) {
    const raw = typeof bad === 'string' ? bad : JSON.stringify(bad);
    assert.equal(parseClientMsg(raw), null, raw.slice(0, 120));
  }
});

test('parseClientMsg rebuilds each message from its known fields', () => {
  const good = [
    { t: 'host:hello' }, { t: 'host:start' }, { t: 'host:skip' }, { t: 'host:trackEnded' }, { t: 'host:next' },
    { t: 'host:createRoom', songsPerPlayer: 2, mode: 'top-tracks' },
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
  assert.deepEqual(room('x'), { t: 'host:createRoom', songsPerPlayer: Number.NaN, mode: 'manual' });
  assert.deepEqual(room({ valueOf: 1, toString: 1 }), { t: 'host:createRoom', songsPerPlayer: Number.NaN, mode: 'manual' });
  assert.deepEqual(room(null), { t: 'host:createRoom', songsPerPlayer: 0, mode: 'manual' });
});

test('bad messages get no reply and the socket keeps working', () => {
  const host = connect('127.0.0.1', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const phone = connect('192.168.1.20');
  for (const bad of BAD) phone.send(bad);
  assert.deepEqual(phone.got, []);
  phone.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Ann', colour: 'pink' });
  assert.equal(phone.last('player:state')!.you.name, 'Ann');
});

test('each socket gets its own state, only the sender an error, and every open socket the same reveal', () => {
  const host = connect('127.0.0.1', { cookie });
  const phoneWithCookie = connect('192.168.1.20', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'manual' });
  const code = game.getRoom()!.code;
  const [ann, ben] = [connect('192.168.1.21'), connect('192.168.1.22')];
  ann.send({ t: 'player:join', code, name: 'Ann', colour: 'pink' });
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
  assert.equal(phoneWithCookie.last('error')!.code, 'not-host');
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
});

test('an autoSubmit that throws answers the player and leaves the server running', async () => {
  const host = connect('127.0.0.1', { cookie });
  host.send({ t: 'host:createRoom', songsPerPlayer: 1, mode: 'top-tracks' });
  const ann = connect('192.168.1.21');
  ann.send({ t: 'player:join', code: game.getRoom()!.code, name: 'Ann', colour: 'pink' });
  const send = ann.socket.send;
  ann.socket.send = () => {
    ann.socket.send = send;
    throw new Error('socket broke');
  };
  ann.send({ t: 'player:autoSubmit', candidates: [TRACK] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ann.last('error')!.code, 'submit-rejected');
});
