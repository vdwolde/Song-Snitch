// Characterization tests for the LAN/loopback guard in server/net.ts: the pure
// helpers, the onRequest hook and the two login routes, driven through Fastify's inject() so no port opens.
// Only the last test starts the real server, on a free loopback port.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import Fastify from 'fastify';
import * as game from './game';
import { hostCookieHeader, isLoopback, isPrivateHost, parseCookie, primaryLanUrl, registerGuard } from './net';
import { registerRoutes } from './routes';

const PRIVATE_HOSTS = ['localhost', '127.0.0.1:5178', '[::1]:5178', '::1', '10.1.2.3', '172.16.0.1', '172.31.255.255:80', '192.168.1.5:5178'];
const PUBLIC_HOSTS = [undefined, 'example.com', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '127.0.0.1.nip.io', 'evil.127.0.0.1'];
const LOOPBACK_ADDRESSES: [string, boolean][] = [
  ['127.0.0.1', true],
  ['::1', true],
  ['::ffff:127.0.0.1', true],
  ['127.0.0.2', false],
];
test('only localhost and private addresses are a private host, and only three spellings are loopback', () => {
  for (const h of PRIVATE_HOSTS) assert.equal(isPrivateHost(h), true, `isPrivateHost(${h})`);
  for (const h of PUBLIC_HOSTS) assert.equal(isPrivateHost(h), false, `isPrivateHost(${JSON.stringify(h)})`);
  for (const [address, expected] of LOOPBACK_ADDRESSES) assert.equal(isLoopback(address), expected, `isLoopback(${address})`);
});

test('the host cookie is found and decoded by parseCookie, and set HttpOnly, SameSite=Lax, site-wide by hostCookieHeader', () => {
  assert.equal(parseCookie('a=1; songsnitch_host=x%20y; b=2', 'songsnitch_host'), 'x y');
  assert.equal(parseCookie('a=1; b=2', 'songsnitch_host'), undefined);
  assert.equal(parseCookie(undefined, 'songsnitch_host'), undefined);
  assert.equal(parseCookie('songsnitch_host=%', 'songsnitch_host'), undefined);
  assert.equal(parseCookie('ax; a=1', 'a'), '1');
  assert.equal(hostCookieHeader('tok'), 'songsnitch_host=tok; HttpOnly; SameSite=Lax; Path=/');
});

// The public bounce page runs its own script here, with a stand-in for the page: what does its button link to?
const PAGE = readFileSync(new URL('../github-pages/callback.html', import.meta.url), 'utf8');
function bounceLink(r: unknown): string | undefined {
  let link: { href?: string } = {};
  const box = { innerHTML: '', querySelector: () => ({}), appendChild: (a: typeof link) => (link = a) };
  const search = `?${new URLSearchParams({ code: 'c d', state: JSON.stringify({ r }) })}`;
  const page = { location: { search }, document: { getElementById: () => box, createElement: () => ({}) }, URL, URLSearchParams };
  runInNewContext(PAGE.match(/<script>([\s\S]*)<\/script>/)![1], page);
  return link.href;
}

test('the public bounce page links only to an http(s) address on the local network', () => {
  const rows: [unknown, string?][] = [
    ['javascript://localhost/%0Aalert(1)//'], // has a private host too
    ['javascript://192.168.1.5/%0Aalert(1)//'],
    ['http://192.168.1.5:5178', 'http://192.168.1.5:5178'],
    ['http://192.168.1.5:5178/', 'http://192.168.1.5:5178'],
    ['https://10.0.0.2', 'https://10.0.0.2'],
    ['http://localhost:5173', 'http://localhost:5173'],
    ['HTTP://192.168.1.5:5178/a?b#c', 'http://192.168.1.5:5178'], // built from the parsed address
    ['data://localhost/,x'],
    ['ftp://192.168.1.5'],
    ['http://example.com'],
    ['http://192.168.1.5@example.com'],
    ['not an address'],
    [5],
  ];
  for (const [r, to] of rows) {
    const expected = to && `${to}/#code=c%20d&state=${encodeURIComponent(JSON.stringify({ r }))}`;
    assert.equal(bounceLink(r), expected, String(r));
  }
});

const app = Fastify();
registerGuard(app);
app.get('/*', async () => ({ ok: true }));
await app.ready();

const LAN = { host: '192.168.1.5:5178' };
const PHONE = '192.168.1.20';
const LOOPBACK = '127.0.0.1';

const GUARD_CASES: [string, string, Record<string, string>, string | undefined, number][] = [
  ['a public Host header is refused', '/', { host: 'example.com' }, undefined, 403],
  ['a public Origin header is refused', '/', { ...LAN, origin: 'https://example.com' }, undefined, 403],
  ['an Origin that is not a URL is refused', '/', { ...LAN, origin: 'not a url' }, undefined, 403],
  ['a private Origin is allowed', '/', { ...LAN, origin: 'http://192.168.1.5:5178' }, undefined, 200],
  ['a phone may reach the player screen', '/', LAN, PHONE, 200],
  ['a phone may reach the rest of the API', '/api/search', LAN, PHONE, 200],
];
// The host screen and token endpoint are loopback-only, also with a query string.
for (const url of ['/host', '/host/x', '/api/host/token', '/host?error=x']) {
  GUARD_CASES.push([`${url} is refused for a phone`, url, LAN, PHONE, 403]);
}
GUARD_CASES.push(['the host screen is allowed on loopback', '/host', LAN, LOOPBACK, 200]);
test('the guard refuses a public Host or Origin, and keeps the host screen and token on loopback', async () => {
  for (const [label, url, headers, remoteAddress, status] of GUARD_CASES) {
    assert.equal((await app.inject({ url, headers, remoteAddress })).statusCode, status, label);
  }
});

test('only this PC can start or finish the host login, and nobody gets the host token or a search without the right key', async (t) => {
  // None of the calls below may reach Spotify, not even the callback with a wrong state.
  t.mock.method(globalThis, 'fetch', () => assert.fail('a route called Spotify'));
  const login = Fastify();
  await registerRoutes(login);
  for (const url of ['/auth/login', '/callback?code=c&state=s', '/callback?error=denied']) {
    assert.equal((await login.inject({ url, remoteAddress: '192.168.1.20' })).statusCode, 403, url);
    assert.equal((await login.inject({ url, remoteAddress: '127.0.0.1' })).statusCode, 302, url);
  }
  const headers = { cookie: 'songsnitch_host=wrong' };
  assert.equal((await login.inject({ url: '/api/host/token', headers, remoteAddress: '127.0.0.1' })).statusCode, 403, 'the host token without the host session');
  assert.equal((await login.inject({ url: '/api/search?q=x&token=wrong', remoteAddress: '192.168.1.20' })).statusCode, 403, 'a search from a phone that is no player');
  game.createRoom(1);
  const player = game.joinRoom(game.getRoom()!.code, 'Ann', 'pink');
  assert.ok(player.ok);
  const search = await login.inject({ url: `/api/search?q=x&token=${player.value.token}`, remoteAddress: '192.168.1.20' });
  assert.equal(search.statusCode, 502, 'a player may search: past the gate, and there is no Spotify login here');
});

// primaryLanUrl keeps the address for 5 s: one OS call per window, a fresh read once it has passed.
test('primaryLanUrl: the first external IPv4 address, read once per 5 s window', (t) => {
  let clock = 1_000_000;
  t.mock.method(performance, 'now', () => clock);
  type Interfaces = ReturnType<typeof os.networkInterfaces>;
  const loopback = { family: 'IPv4', internal: true, address: '127.0.0.2' };
  let address = '192.168.1.50';
  const read = t.mock.method(os, 'networkInterfaces', () => ({ lo: [loopback], Wi: [{ family: 'IPv6', internal: false, address: 'fe80::1' }, { family: 'IPv4', internal: false, address }] }) as unknown as Interfaces);
  assert.equal(primaryLanUrl(5178), 'http://192.168.1.50:5178');
  address = '10.0.0.7';
  clock += 4999;
  assert.equal(primaryLanUrl(5179), 'http://192.168.1.50:5179', 'the port is not cached, the address is');
  assert.equal(read.mock.callCount(), 1);
  clock += 1;
  assert.equal(primaryLanUrl(5178), 'http://10.0.0.7:5178');
  assert.equal(read.mock.callCount(), 2);
  read.mock.mockImplementation(() => ({ lo: [loopback] }) as unknown as Interfaces);
  clock += 5000;
  assert.equal(primaryLanUrl(5178), 'http://127.0.0.1:5178', 'no external IPv4: loopback fallback');
});

// index.ts itself, on a free port. Its cwd is server/, which has no .env to load.
test('the real server stays on this PC, keeps the guard, and caps a body at 64 KiB and a socket message at 256 KiB', async (t) => {
  const free = createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const { port } = free.address() as AddressInfo;
  free.close();
  const env = { ...process.env, PORT: String(port), BIND_LAN: '', OPEN_BROWSER: '' };
  const server = spawn(process.execPath, ['--import', 'tsx', 'index.ts'], { cwd: new URL('.', import.meta.url), env });
  t.after(() => server.kill());
  let banner = '';
  server.stdout.on('data', (chunk) => (banner += chunk));
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit')]);
  const url = `http://127.0.0.1:${port}/api/health`;
  const post = async (size: number) => (await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x'.repeat(size) })).status;
  assert.deepEqual([await post(64 * 1024), await post(64 * 1024 + 1)], [404, 413], 'the body cap is not 64 KiB');
  assert.equal((await fetch(url, { headers: { origin: 'http://example.com' } })).status, 403, 'the guard is not registered');
  assert.doesNotMatch(banner, /Players join/, 'open to the LAN without BIND_LAN=1');

  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const next = () => new Promise<{ type: string; code?: number }>((resolve) => (ws.onopen = ws.onmessage = ws.onclose = resolve));
  assert.equal((await next()).type, 'open', 'no socket at /ws');
  const hello = '{"t":"host:hello"}'; // answered with an error; padded with blanks it stays valid JSON
  ws.send(hello.padEnd(256 * 1024));
  assert.equal((await next()).type, 'message', 'a socket message of 256 KiB is refused');
  ws.send(hello.padEnd(256 * 1024 + 1)); // the close code this end reads is 1009 or, under load, 1006
  assert.equal((await next()).type, 'close', 'a socket message over 256 KiB is accepted');
  assert.equal((await fetch(url)).status, 200, 'the server did not survive it');
});
