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
import { hostCookieHeader, isLoopback, isOtherDevice, isPrivateHost, lanReachable, onFirstLanRequest, parseCookie, primaryLanUrl, registerGuard } from './net';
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

// The public bounce page runs its own script here, with a stand-in for the page: what it says, where its button goes,
// and the address it shows below the button.
const PAGE = readFileSync(new URL('../github-pages/callback.html', import.meta.url), 'utf8');
function bounce(query: Record<string, string>): { said: string; href?: string; shown?: string } {
  const added: { href?: string; textContent?: string }[] = [];
  const message = { textContent: '' };
  const box = { innerHTML: '', querySelector: () => message, appendChild: (element: (typeof added)[number]) => added.push(element) };
  const page = { location: { search: `?${new URLSearchParams(query)}` }, document: { getElementById: () => box, createElement: () => ({}) }, URL, URLSearchParams };
  runInNewContext(PAGE.match(/<script>([\s\S]*)<\/script>/)![1], page);
  return { said: message.textContent, href: added[0]?.href, shown: added[1]?.textContent };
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
    const page = bounce({ code: 'c d', state: JSON.stringify({ r }) });
    assert.equal(page.href, expected, String(r));
    assert.equal(page.shown, to && `Your game is at ${new URL(to).host}`, String(r)); // a guest can compare it with the big screen
  }
});

test('a failed login on the bounce page leads back to a local game only, without the login code', () => {
  const state = (r: string) => JSON.stringify({ r });
  const local = state('http://192.168.1.5:5178/x?code=no');
  const denied = bounce({ error: 'access_denied', state: local, code: 'secret' });
  assert.equal(denied.href, 'http://192.168.1.5:5178/');
  assert.equal(denied.said, 'Spotify was not connected.');
  assert.equal(bounce({ error: 'server_error', state: local }).href, 'http://192.168.1.5:5178/');
  assert.doesNotMatch(bounce({ error: '<b>x', state: local }).said, /<b>/, 'the page repeats the code it got');
  assert.equal(bounce({ state: local }).href, 'http://192.168.1.5:5178/', 'no code at all');
  for (const bad of [state('http://example.com'), state('javascript://localhost/%0Aalert(1)//'), 'null', 'not json']) {
    const result = bounce({ error: 'access_denied', state: bad });
    assert.equal(result.href, undefined, bad);
    assert.match(result.said, /Go back to Song Snitch/, bad);
  }
});

// Runs before the guard cases below, which send the first request of a phone.
test('the first request of another device, not of this computer itself, marks the network as working', async (t) => {
  const own = { Wi: [{ address: '192.168.1.5' }, { address: 'fe80::1' }] } as unknown as ReturnType<typeof os.networkInterfaces>;
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '192.168.1.5', '::ffff:192.168.1.5', 'fe80::1']) {
    assert.equal(isOtherDevice(ip, own), false, ip);
  }
  assert.equal(isOtherDevice('::ffff:192.168.1.20', own), true);
  const read = t.mock.method(os, 'networkInterfaces', () => own);
  assert.deepEqual([isOtherDevice('127.0.0.1'), read.mock.callCount()], [false, 0], 'the host page asks Windows for its addresses');
  assert.deepEqual([isOtherDevice('192.168.1.5'), read.mock.callCount()], [false, 1]);

  const first = Fastify();
  registerGuard(first);
  let told = 0;
  onFirstLanRequest(() => told++);
  await first.inject({ url: '/', headers: { host: '127.0.0.1:5178' }, remoteAddress: '127.0.0.1' });
  assert.deepEqual([lanReachable(), told], [false, 0]);
  await first.inject({ url: '/', headers: { host: '192.168.1.5:5178' }, remoteAddress: '203.0.113.9' });
  await first.inject({ url: '/', headers: { host: '192.168.1.5:5178' }, remoteAddress: '203.0.113.9' });
  assert.deepEqual([lanReachable(), told], [true, 1]);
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
  // A guest who types /host on a phone gets a link to the player screen; the API keeps answering in JSON.
  const page = await app.inject({ url: '/host', headers: LAN, remoteAddress: PHONE });
  assert.match(String(page.headers['content-type']), /^text\/html/);
  assert.match(page.body, /<a href="\/">/);
  assert.deepEqual((await app.inject({ url: '/api/host/token', headers: LAN, remoteAddress: PHONE })).json(), { error: 'Forbidden' });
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
  for (const [query, code] of [['error=access_denied', 'cancelled'], ['error=server_error', 'failed'], ['code=c&state=s', 'expired']]) {
    const { location } = (await login.inject({ url: `/callback?${query}`, remoteAddress: '127.0.0.1' })).headers;
    assert.equal(new URL(String(location)).search, `?error=${code}`, query);
  }
  // The open status route: exactly these keys, so no token or client ID.
  const before = process.env.SPOTIFY_CLIENT_ID;
  t.after(() => (before === undefined ? delete process.env.SPOTIFY_CLIENT_ID : (process.env.SPOTIFY_CLIENT_ID = before)));
  for (const [clientId, configured] of [['', false], ['x', true]] as const) {
    process.env.SPOTIFY_CLIENT_ID = clientId;
    const status = (await login.inject({ url: '/api/host/status', remoteAddress: '192.168.1.20' })).json();
    assert.match(status.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.deepEqual(status, { authed: false, user: null, configured, redirectUri: status.redirectUri });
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
