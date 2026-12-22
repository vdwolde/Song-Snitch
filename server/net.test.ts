// Characterization tests for the LAN/loopback guard in server/net.ts: the pure
// helpers, and the onRequest hook driven through Fastify's inject() so no port opens.
import assert from 'node:assert/strict';
import os from 'node:os';
import { test } from 'node:test';
import Fastify from 'fastify';
import { hostCookieHeader, isLoopback, isPrivateHost, parseCookie, primaryLanUrl, registerGuard } from './net';

const PRIVATE_HOSTS = ['localhost', '127.0.0.1:5178', '[::1]:5178', '::1', '10.1.2.3', '172.16.0.1', '172.31.255.255:80', '192.168.1.5:5178'];
const PUBLIC_HOSTS = [undefined, 'example.com', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '127.0.0.1.nip.io', 'evil.127.0.0.1'];
for (const h of PRIVATE_HOSTS) {
  test(`isPrivateHost accepts ${h}`, () => {
    assert.equal(isPrivateHost(h), true);
  });
}
for (const h of PUBLIC_HOSTS) {
  test(`isPrivateHost rejects ${JSON.stringify(h)}`, () => {
    assert.equal(isPrivateHost(h), false);
  });
}

const LOOPBACK_ADDRESSES: [string, boolean][] = [
  ['127.0.0.1', true],
  ['::1', true],
  ['::ffff:127.0.0.1', true],
  ['127.0.0.2', false],
];
for (const [address, expected] of LOOPBACK_ADDRESSES) {
  test(`isLoopback(${address}) is ${expected}`, () => {
    assert.equal(isLoopback(address), expected);
  });
}

test('the host cookie is found and decoded by parseCookie, and set HttpOnly, SameSite=Lax, site-wide by hostCookieHeader', () => {
  assert.equal(parseCookie('a=1; songsnitch_host=x%20y; b=2', 'songsnitch_host'), 'x y');
  assert.equal(parseCookie('a=1; b=2', 'songsnitch_host'), undefined);
  assert.equal(parseCookie(undefined, 'songsnitch_host'), undefined);
  assert.equal(parseCookie('songsnitch_host=%', 'songsnitch_host'), undefined);
  assert.equal(parseCookie('ax; a=1', 'a'), '1');
  assert.equal(hostCookieHeader('tok'), 'songsnitch_host=tok; HttpOnly; SameSite=Lax; Path=/');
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
for (const [label, url, headers, remoteAddress, status] of GUARD_CASES) {
  test(`guard: ${label}`, async () => {
    assert.equal((await app.inject({ url, headers, remoteAddress })).statusCode, status);
  });
}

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
