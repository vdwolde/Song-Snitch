// The host's Spotify login. The stand-in for fetch is in place before server/spotify.ts loads and throws for
// every address it does not know: nothing here reaches Spotify.
import assert from 'node:assert/strict';
import { test } from 'node:test';

let account = 'premium'; // the product of the account that logs in next
let lifetime = 3600; // seconds; 0 makes the next use refresh
let profileFault: number | 'network' | undefined;
let refreshFault: number | 'network' | undefined;
let refreshes = 0;
let issued = 0;
let valid = ''; // like Spotify: a refresh token works once
const products = new Map<string, string>(); // access token -> the product of its account

const answer = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status });
const failWith = (fault: number | 'network') => {
  if (fault === 'network') throw new TypeError('fetch failed');
  return answer(fault);
};
function grant(product: string) {
  const access = `a${++issued}`;
  valid = `r${issued}`;
  products.set(access, product);
  return answer(200, { access_token: access, refresh_token: valid, expires_in: lifetime });
}
globalThis.fetch = (async (url: string, init: { body?: URLSearchParams; headers?: { Authorization: string } }) => {
  if (url === 'https://accounts.spotify.com/api/token') {
    if (init.body!.get('grant_type') === 'authorization_code') return grant(account);
    refreshes++;
    if (refreshFault) return failWith(refreshFault);
    return init.body!.get('refresh_token') === valid ? grant('premium') : answer(400);
  }
  if (url === 'https://api.spotify.com/v1/me') {
    if (profileFault) return failWith(profileFault);
    return answer(200, { display_name: 'Host', product: products.get(init.headers!.Authorization.slice('Bearer '.length)) });
  }
  throw new Error(`no stand-in for ${url}`);
}) as unknown as typeof fetch;

const spotify = await import('./spotify');

function logIn() {
  const state = new URL(spotify.loginUrl('http://127.0.0.1/callback')).searchParams.get('state')!;
  return spotify.handleCallback('code', state);
}

test('a login that fails leaves the login that works as it was', async () => {
  account = 'free';
  assert.deepEqual(await logIn(), { ok: false, error: 'not-premium' });
  assert.equal(spotify.isAuthed(), false, 'a first login without Premium keeps its token');
  account = 'premium';
  const host = await logIn();
  assert.ok(host.ok);
  const working = await spotify.getAccessToken();
  const rows = [['not Premium', 'free'], ['the profile is refused', 'premium', 403], ['the profile is unreachable', 'premium', 'network']] as const;
  for (const [label, product, fault] of rows) {
    [account, profileFault] = [product, fault];
    assert.equal(await logIn().then((r) => r.ok, () => false), false, label);
    assert.equal(spotify.isAuthed(), true, `${label}: the host's token is gone`);
    assert.equal(await spotify.getAccessToken(), working, `${label}: the host's token is replaced`);
    assert.ok(spotify.isHostSession(host.sessionToken), label);
  }
});

test('callers share one token refresh, and only a refused refresh ends the login', async () => {
  [account, profileFault, lifetime] = ['premium', undefined, 0];
  assert.ok((await logIn()).ok);
  refreshes = 0;
  const both = await Promise.allSettled([spotify.getAccessToken(), spotify.getAccessToken()]);
  assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'fulfilled'], 'two callers at once');
  assert.equal(refreshes, 1, 'two callers at once send two refreshes');
  await spotify.getAccessToken();
  assert.equal(refreshes, 2, 'a finished refresh is used again');
  for (const fault of [429, 500, 503, 'network'] as const) {
    refreshFault = fault;
    await assert.rejects(spotify.getAccessToken());
    assert.equal(spotify.isAuthed(), true, `a refresh that meets ${fault} ends the login`);
    refreshFault = undefined;
    await spotify.getAccessToken(); // the same login works again
  }
  refreshFault = 400;
  await assert.rejects(spotify.getAccessToken());
  assert.equal(spotify.isAuthed(), false, 'a refused refresh keeps the login');
});
