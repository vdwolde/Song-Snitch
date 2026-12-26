// The public pages in github-pages/: which files go online, and what the login page does with a login.
// Only Node's own modules and plain type annotations here: the deploy runs this file with `node --test`,
// before any npm package is on the machine (.github/workflows/pages.yml).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const FOLDER = new URL('../github-pages/', import.meta.url);

// A new file goes online only after it is added here. A link counts as another name: the deploy would follow it.
test('github-pages/ holds only the files that may go online', () => {
  const found = ['', 'fonts/'].flatMap((folder) =>
    readdirSync(new URL(folder, FOLDER), { withFileTypes: true }).map((e) => folder + e.name + (e.isFile() ? '' : e.isDirectory() ? '/' : ' (link)')),
  );
  assert.deepEqual(found.sort(), [
    'callback.html',
    'fonts/',
    'fonts/OFL-DM-Sans.txt',
    'fonts/OFL-Sora.txt',
    'fonts/dm-sans-latin-400-normal.woff2',
    'fonts/dm-sans-latin-600-normal.woff2',
    'fonts/sora-latin-700-normal.woff2',
    'index.html',
    'mark.svg',
  ]);
});

// A script from another site could read the login code, so a page may name only the sites it links to.
test('the pages name no other site than the ones they link to', () => {
  const sites = (page: string) => [...new Set(readFileSync(new URL(page, FOLDER), 'utf8').match(/\/\/[^\s"'/<>)]*\.[^\s"'/<>)]+/g))].sort();
  assert.deepEqual(sites('callback.html'), ['//vdwolde.com']);
  assert.deepEqual(sites('index.html'), ['//github.com', '//vdwolde.com']);
});

// The public bounce page runs its own script here, with a stand-in for the page: what it says, where its button goes,
// and the address it shows below the button.
const PAGE = readFileSync(new URL('callback.html', FOLDER), 'utf8');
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
