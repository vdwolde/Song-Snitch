// What the host screen hears from Spotify's player in the tab (src/spotify-player.ts). A stand-in for the SDK: no
// script is loaded and nothing reaches Spotify.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initPlayer, songPosition } from '../src/spotify-player';

test('the player reports silence, sound and the end of a song, and which problem needs a new login', async () => {
  const on: Record<string, (event?: unknown) => void> = {};
  let state: { paused: boolean; position: number; duration: number } | null = null;
  let getToken: (cb: (token: string) => void) => void = () => {};
  class Player {
    constructor(options: { getOAuthToken: typeof getToken }) { getToken = options.getOAuthToken; }
    addListener(name: string, run: () => void) { on[name] = run; }
    async connect() {}
    async getCurrentState() { return state; }
  }
  Object.assign(globalThis, { window: { Spotify: { Player } } });
  const heard: unknown[][] = [];
  const add = (name: string) => (...args: unknown[]) => void heard.push([name, ...args]);
  await initPlayer({
    onReady: add('ready'),
    onTrackEnded: add('ended'),
    onError: (text, reconnect) => heard.push(['error', /login has ended/.test(text), !!reconnect]),
    onPlaybackFailed: add('failed'),
  });
  const event = (name: string, value?: unknown) => {
    heard.length = 0;
    on[name](value);
    return [...heard];
  };
  assert.deepEqual(event('ready', { device_id: 'd' }), [['ready', 'd']]);
  assert.deepEqual(event('playback_error'), [['failed', true]]);
  assert.deepEqual(event('autoplay_failed'), [['failed', true]]);
  assert.deepEqual(event('player_state_changed', { paused: false, position: 0 }), [['failed', false]]);
  assert.deepEqual(event('player_state_changed', { paused: true, position: 0 }), [['ended']]);
  assert.deepEqual(event('player_state_changed', { paused: true, position: 9 }), []);
  assert.deepEqual(event('player_state_changed', null), []);
  assert.deepEqual(event('authentication_error'), [['error', true, true]]);
  assert.deepEqual(event('account_error'), [['error', false, false]]);
  assert.deepEqual(event('initialization_error'), [['error', false, false]]);

  assert.equal(await songPosition(), null);
  state = { paused: true, position: 5, duration: 9 };
  assert.equal(await songPosition(), null, 'a paused song moves the bar');
  state = { paused: false, position: 5, duration: 9 };
  assert.deepEqual(await songPosition(), { position: 5, duration: 9 });

  // The server has a token, or its login is over.
  const tokens: string[] = [];
  for (const body of [{ accessToken: 'a' }, { error: 'gone' }]) {
    globalThis.fetch = (async () => ({ json: async () => body })) as unknown as typeof fetch;
    heard.length = 0;
    getToken((token) => tokens.push(token));
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual([tokens, heard], [['a'], [['error', true, true]]]);
});
