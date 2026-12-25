// The two screens themselves (src/HostApp.tsx, src/PlayerApp.tsx), rendered on a stand-in page (fake-page.ts) with a
// socket the test holds: what a lost connection, a key press and the wait for the answer do. No server, no Spotify.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { act, createElement, type FunctionComponent } from 'react';
import { FakeSocket, installPage, type FakeElement } from './fake-page';
import { FINALE_STEP_MS } from '../src/standings';
import { REVEAL_SUSPENSE_MS, type HostState, type PlayerState, type PlayerView, type Reveal } from '../shared/types';

const { document, press } = installPage();
const { createRoot } = await import('react-dom/client');
const { HostApp } = await import('../src/HostApp');
const { PlayerApp } = await import('../src/PlayerApp');

const TRACK = { id: 't2', uri: 'spotify:track:t2', name: 'Second song', artists: 'Artist', albumArt: null, durationMs: 5000 };
globalThis.fetch = (async (url: string) => ({
  ok: true,
  json: async () => (url.startsWith('/api/search') ? { tracks: [TRACK] } : { authed: !location.search, user: 'Host', configured: true, redirectUri: '' }),
})) as unknown as typeof fetch;

// The Spotify player of the host tab. HostApp starts it once per page, so its messages reach the first host screen below.
const player: Record<string, (event?: unknown) => void> = {};
Object.assign(globalThis, {
  Spotify: { Player: class { addListener(name: string, run: () => void) { player[name] = run; } async connect() {} async getCurrentState() { return null; } async activateElement() {} } },
});

let clock = 0;
let root: ReturnType<typeof createRoot>;
let page: FakeElement;
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  mock.method(performance, 'now', () => clock);
});
afterEach(async () => {
  await act(async () => root.unmount());
  mock.timers.reset();
  mock.restoreAll();
});

const socket = () => FakeSocket.all.at(-1)!;
const settle = (run: () => void = () => {}) => act(async () => run());
const wait = (ms: number) => settle(() => { clock += ms; mock.timers.tick(ms); });
const say = (msg: object) => settle(() => socket().onmessage!({ data: JSON.stringify(msg) }));
const open = () => settle(() => { socket().readyState = 1; socket().onopen!(); });
const show = async (screen: FunctionComponent) => {
  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page as unknown as HTMLElement);
  await settle(() => root.render(createElement(screen)));
  await open();
};
/** The socket is down: a tap goes nowhere, and a second later a new socket opens. */
const lose = () => settle(() => { socket().readyState = 3; });
const reconnect = async () => {
  await settle(() => socket().onclose!());
  await wait(1000);
  await open();
};
const button = (text: string) => page.all('button').find((b) => b.textContent.trim() === text);
const click = (text: string, detail = 0) => settle(() => { assert.ok(button(text), `no button ${text}`); button(text)!.fire('onClick', { detail }); });
const sent = () => socket().sent.map((m) => m.t);
const spoken = () => page.querySelector('p[role]')!.textContent;

const person = (id: string, name: string, score = 0): PlayerView => ({ id, name, colour: id === 'a' ? 'pink' : 'amber', connected: true, score, submittedCount: 1 });
const people = [person('a', 'Ann', 2), person('b', 'Ben', 1)];
const song = { name: 'Song', artists: 'Artist', albumArt: null };
const round = { index: 0, total: 2, votedCount: 0, expectedVoters: 1, remainingMs: null };
const phone = (patch: Partial<PlayerState>) => ({
  t: 'player:state', code: 'ABCD', phase: 'lobby', songsPerPlayer: 2, mode: 'manual', theme: '', leaderId: null, needsDevice: false,
  you: { id: 'a', name: 'Ann', colour: 'pink', score: 0 }, players: people, yourSubmissions: [{ id: 't1', name: 'First song', artists: 'Artist' }], round: null, ...patch,
} satisfies PlayerState & { t: string });
const host = (patch: Partial<HostState>) => ({
  t: 'host:state', code: 'ABCD', phase: 'lobby', songsPerPlayer: 1, mode: 'manual', lanUrl: 'http://192.168.1.5:5178', lanReachable: true, players: people,
  needsDevice: false, spotifyUser: 'Host', theme: '', answerSeconds: 0, leaderId: null, autoNext: false, nextSongInMs: null, round: null, recap: null, ...patch,
} satisfies HostState & { t: string });
const playing = (index = 0, playbackFailed = false) => host({ phase: 'playing', round: { ...round, index, track: TRACK, playbackFailed } });
const reveal = (revealInMs: number, index = 0): Reveal & { t: string } => ({
  t: 'reveal', index, total: 2, track: song, submitterId: 'b', correctPlayerIds: ['a'], guesses: [{ voterId: 'a', guessId: 'b' }], endReason: 'all-voted',
  scores: [{ playerId: 'a', score: 2, gained: 1 }, { playerId: 'b', score: 1, gained: 0 }], isLastRound: index === 1, revealInMs,
});

test('the host\'s "Reconnect Spotify" stays after another error and a new phase', async () => {
  await show(HostApp);
  await say(playing());
  const banners = () => page.all('p[role]').filter((p) => p.getAttribute('role') === 'alert').map((p) => p.textContent);
  await settle(() => player.authentication_error());
  assert.match(banners().join(), /Reconnect Spotify/);
  await say({ t: 'error', code: 'action-rejected', message: 'Another problem' });
  assert.deepEqual([banners().length, /Reconnect Spotify/.test(banners().join()), /Another problem/.test(banners().join())], [2, true, true]);
  await say(host({ phase: 'finished' }));
  assert.deepEqual([banners().length, /Reconnect Spotify/.test(banners()[0])], [1, true]);
});

test('a phone that comes back shows what the server knows: a lost add, remove, vote or join is gone', async () => {
  await show(PlayerApp);
  const code = page.all('input')[0];
  await settle(() => code.fire('onChange', { target: { value: 'ABCD' } }));
  await lose();
  const join = () => button('Join')!.hasAttribute('disabled');
  await settle(() => page.querySelector('form')!.fire('onSubmit'));
  assert.equal(join(), true);
  await reconnect();
  assert.equal(join(), false, 'Join stays off after a lost message');

  await say({ t: 'player:identity', playerId: 'a', token: 'secret' });
  await say(phone({}));
  const songs = () => page.all('span').find((s) => /^\d\/2$/.test(s.textContent))!.textContent;
  await settle(() => page.querySelector('input')!.fire('onChange', { target: { value: 'second' } }));
  await wait(300);
  await lose();
  await click('Add');
  assert.equal(songs(), '2/2', 'a tap shows at once');
  await reconnect();
  await say(phone({}));
  assert.equal(songs(), '1/2', 'a lost song still counts');
  await click('Add');
  assert.equal(sent().at(-1), 'player:submit', 'the song cannot be added again');
  await say(phone({}));

  await lose();
  await click('Remove');
  await reconnect();
  await say(phone({}));
  assert.ok(page.textContent.includes('First song'), 'a song the server still has is gone from the phone');

  await say(phone({ phase: 'playing', round: { ...round, track: song, isYours: false, yourGuessId: null } }));
  await lose();
  const guess = () => page.all('button').find((b) => b.hasAttribute('aria-pressed'))!;
  await settle(() => guess().fire('onClick'));
  assert.equal(guess().getAttribute('aria-pressed'), 'true');
  await reconnect();
  assert.equal(guess().getAttribute('aria-pressed'), 'false', 'a lost vote still counts');
  await settle(() => guess().fire('onClick'));
  assert.equal(sent().at(-1), 'player:vote');
});

test('Create room works again after the connection came back', async () => {
  await show(HostApp);
  await say(host({ code: '' }));
  await lose();
  await settle(() => page.querySelector('form')!.fire('onSubmit'));
  assert.equal(button('Create room')!.hasAttribute('disabled'), true);
  await reconnect();
  assert.equal(button('Create room')!.hasAttribute('disabled'), false);
});

test('the answer and the new scores wait on both screens, also for the keys; a late screen gets them at once', async () => {
  const tiles = () => page.all('ul').at(-1)!.all('li').map((li) => li.textContent.trim());
  await show(HostApp);
  await say(playing());
  await say(host({ phase: 'reveal' }));
  await say(reveal(REVEAL_SUSPENSE_MS));
  await wait(REVEAL_SUSPENSE_MS - 1);
  assert.deepEqual(tiles(), ['AAnn1', 'BBen1'], 'the scores tell who was right');
  assert.doesNotMatch(page.textContent, /Added by/);
  await settle(() => press('Enter'));
  assert.ok(!sent().includes('host:next'), 'a key skips the answer');
  await wait(1);
  assert.match(page.textContent, /Added byB Ben/);
  assert.ok(tiles()[0].startsWith('AAnn2') && tiles()[0].endsWith('+1'), tiles()[0]);
  await settle(() => press('Enter'));
  assert.equal(sent().at(-1), 'host:next');
  await settle(() => root.unmount());

  sessionStorage.setItem('songsnitch-player', JSON.stringify({ code: 'ABCD', token: 'secret' }));
  await show(PlayerApp);
  await say(phone({ phase: 'reveal' }));
  await say(reveal(REVEAL_SUSPENSE_MS));
  assert.doesNotMatch(page.textContent, /Ben|You got it/);
  await say(reveal(0));
  assert.match(page.textContent, /Ben.*You got it/);
});

test('one key runs the phase that is on screen, and no other key press does', async () => {
  await show(HostApp);
  // [the state, what the key sends]
  const phases: [object, string | null][] = [
    [host({ players: people.slice(1) }), null], // one player: not ready
    [host({}), 'host:start'],
    [playing(), 'host:skip'],
    [playing(0, true), 'host:retry'],
    [host({ phase: 'finished' }), null],
    [host({ code: '' }), null],
  ];
  const press1 = async (key = 'Enter', event = {}) => {
    const before = sent().length;
    await settle(() => press(key, event));
    return sent()[before] ?? null;
  };
  for (const [state, expected] of phases) {
    await say(state);
    await wait(800);
    assert.equal(await press1(), expected, JSON.stringify(state).slice(0, 80));
  }

  await say(host({}));
  await say(playing());
  await wait(799);
  assert.equal(await press1(), null, 'a press for the phase before');
  await wait(1);
  const inside = (tag: string) => {
    const icon = document.createElement('svg');
    document.createElement(tag).appendChild(icon);
    return icon;
  };
  const refused: [string, string, object?][] = [
    ['another key', 'a'], ['a key that is held', 'Enter', { repeat: true }], ['a key that is handled', 'Enter', { defaultPrevented: true }],
    ...['ctrlKey', 'altKey', 'metaKey', 'shiftKey'].map((k): [string, string, object] => [k, 'Enter', { [k]: true }]),
    ...['a', 'button', 'input', 'select', 'textarea', 'summary'].map((tag): [string, string, object] => [tag, ' ', { target: inside(tag) }]),
  ];
  for (const [label, key, event] of refused) assert.equal(await press1(key, event), null, label);
  const dialog = page.querySelector('dialog')!;
  dialog.showModal();
  assert.equal(await press1(), null, 'an open dialog');
  dialog.removeAttribute('open');
  for (const key of ['Enter', ' ', 'ArrowRight', 'PageDown']) assert.equal(await press1(key), 'host:skip', key);
});

test('a dialog that a mouse used gives the focus back to nobody, so the remote keeps working', async () => {
  await show(HostApp);
  await say(playing());
  const dialog = page.querySelector('dialog')!;
  // As the browser does: the element that had the focus before the dialog gets it back, and then `close` fires.
  const use = async (openedBy: number, closedBy: number) => {
    button('End game')!.focus();
    await click('End game', openedBy);
    const back = document.activeElement;
    await settle(() => dialog.querySelector('form')!.fire('onClick', { detail: closedBy }));
    dialog.removeAttribute('open');
    back.focus();
    await settle(() => dialog.fire('onClose'));
    return document.activeElement === button('End game');
  };
  assert.equal(await use(0, 0), true, 'the keyboard keeps its place');
  assert.equal(await use(1, 0), false);
  assert.equal(await use(0, 1), false);
  assert.equal(await use(1, 1), false);
});

test('End game shows while another song follows, not during the last one', async () => {
  await show(HostApp);
  for (const [index, expected] of [[0, true], [1, false]] as const) {
    await say(playing(index));
    assert.equal(!!page.querySelector('dialog'), expected, `song ${index + 1} plays`);
    await say(host({ phase: 'reveal' }));
    await say(reveal(0, index));
    assert.equal(!!page.querySelector('dialog'), expected, `the answer of song ${index + 1}`);
  }
});

test('the screen reader hears the winner when the screens show it', async () => {
  sessionStorage.setItem('songsnitch-player', JSON.stringify({ code: 'ABCD', token: 'secret' }));
  await show(PlayerApp);
  await say(phone({ phase: 'finished' }));
  await wait(FINALE_STEP_MS - 1); // one step: Ben is second, then Ann
  assert.equal(spoken(), 'Final scores.');
  await wait(1);
  assert.equal(spoken(), 'Final scores. You won.');
  await settle(() => root.unmount());

  await show(HostApp);
  await say(host({ phase: 'finished' }));
  assert.equal(spoken(), 'Final scores.');
  await wait(FINALE_STEP_MS);
  assert.equal(spoken(), 'Final scores. Ann wins the game.');
});

test('the login problem on the host screen is one of our own sentences, never text from the address', async () => {
  for (const [code, expected] of [['cancelled', /Choose Connect Spotify/], ['Call this number', /did not work/], ['toString', /did not work/]] as const) {
    Object.assign(location, { search: `?error=${encodeURIComponent(code)}` });
    await show(HostApp);
    assert.match(page.textContent, expected, code);
    assert.ok(!page.textContent.includes(code));
    await settle(() => root.unmount());
  }
  Object.assign(location, { search: '' });
});

test('the join form takes the code from the QR link, and keeps a colour until somebody else has it', async () => {
  sessionStorage.removeItem('songsnitch-player');
  for (const [search, expected] of [['', ''], ['?code=ab1d', ''], ['?code=abcde', ''], ['?code=abcd', 'ABCD']]) {
    Object.assign(location, { search });
    await show(PlayerApp);
    assert.equal((page.all('input')[0] as unknown as HTMLInputElement).value, expected, search);
    if (!expected) await settle(() => root.unmount()); // the last one stays open for the colours
  }
  Object.assign(location, { search: '' });
  const chosen = async () => {
    await settle(() => page.querySelector('form')!.fire('onSubmit'));
    await say({ t: 'error', code: 'name-taken', message: 'Taken' }); // so the form can send again
    return (socket().sent.at(-1) as { colour?: string }).colour;
  };
  const taken = (...colours: string[]) => say({ t: 'room:colours', code: 'ABCD', taken: colours });
  assert.equal(await chosen(), 'pink');
  await taken('pink');
  assert.equal(await chosen(), 'orange', 'no pick: the first free colour');
  await settle(() => page.all('button').find((b) => b.getAttribute('aria-label') === 'Lime')!.fire('onClick'));
  assert.equal(await chosen(), 'lime');
  await taken('pink', 'lime');
  assert.equal(await chosen(), 'orange', 'the pick is gone');
});
