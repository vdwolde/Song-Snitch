// The launcher's logic: its two `node -e` checks, run from the .bat as written, and the build skip it calls.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const bat = readFileSync(join(ROOT, 'Start Song Snitch.bat'), 'utf8');
const script = (start: string) => bat.split(/\r?\n/).find((l) => l.startsWith(`call node -e "${start}`))!.slice('call node -e "'.length, -1);

mkdirSync(join(ROOT, '.state'), { recursive: true });
const dir = mkdtempSync(join(ROOT, '.state', 'test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const exitCode = (args: string[]) =>
  new Promise<number>((resolve) => execFile(process.execPath, args, { cwd: dir }, (error) => resolve(error ? Number(error.code) : 0)));
const write = (path: string, content = '') => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), content);
};

test('the launcher installs when npm has not finished an install since the package files changed', async () => {
  const run = () => exitCode(['-e', script('const t=')]);
  write('package.json', '{}'); // the build test below needs it readable
  write('package-lock.json');
  assert.equal(await run(), 1, 'never installed');
  write('node_modules/.package-lock.json');
  utimesSync(join(dir, 'node_modules/.package-lock.json'), 0, 0);
  assert.equal(await run(), 1, 'package files are newer than the install');
  utimesSync(join(dir, 'node_modules/.package-lock.json'), new Date(), new Date(Date.now() + 60_000));
  assert.equal(await run(), 0);
});

test('the port check tells this app (0) from a free port (1) and from another program (2)', async () => {
  let body = '';
  const server = createServer((_req, res) => res.end(body));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref(); // a failed assert below skips the close: the run must still end
  const probe = script('fetch(').replace('%URL%', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  for (const [answer, expected] of [['{"authed":false,"user":null}', 0], ['{"ok":true}', 2], ['<html>', 2], ['null', 2]] as const) {
    body = answer;
    assert.equal(await exitCode(['-e', probe]), expected, answer);
  }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await exitCode(['-e', probe]), 1, 'nothing listens');
});

// The .env block of the launcher, run by cmd itself, with Notepad and the pause replaced.
test('the launcher makes .env from the example only when nothing sets the client ID', { skip: process.platform !== 'win32' }, async () => {
  const block = bat
    .slice(bat.indexOf('rem env-begin'), bat.indexOf('rem env-end'))
    .replace('start "" notepad ".env"', 'echo NOTEPAD')
    .replaceAll('pause', 'rem');
  write('env.cmd', `@echo off\r\ncd /d "%~dp0"\r\n${block}\r\necho CONTINUED\r\n`);
  write('.env.example', 'SPOTIFY_CLIENT_ID=\n');
  const env = { ...process.env };
  delete env.SPOTIFY_CLIENT_ID;
  const run = (extra: Record<string, string> = {}) =>
    new Promise<string>((resolve, reject) =>
      execFile('cmd.exe', ['/d', '/c', '.\\env.cmd'], { cwd: dir, env: { ...env, ...extra } }, (error, out) => (error ? reject(error) : resolve(out))),
    );

  assert.match(await run({ SPOTIFY_CLIENT_ID: 'abc' }), /CONTINUED/);
  assert.equal(existsSync(join(dir, '.env')), false, 'a client ID from elsewhere needs no file');
  const first = await run();
  assert.match(first, /NOTEPAD/);
  assert.doesNotMatch(first, /CONTINUED/, 'it goes on without a client ID');
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), 'SPOTIFY_CLIENT_ID=\n');
  write('.env', 'kept');
  assert.match(await run(), /CONTINUED/);
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), 'kept', 'an existing .env was changed');
});

test('build-if-changed builds once per change of the inputs, and again after a failed build or without dist', async () => {
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(join(ROOT, 'scripts/build-if-changed.mjs'), join(dir, 'scripts/build-if-changed.mjs'));
  // A stand-in for Vite: like Vite it empties dist/, and it counts its builds.
  write('node_modules/vite/package.json', '{ "name": "vite", "type": "module", "exports": "./index.js" }');
  write(
    'node_modules/vite/index.js',
    `import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
     export async function build() {
       if (existsSync('FAIL')) throw new Error('build failed');
       rmSync('dist', { recursive: true, force: true });
       mkdirSync('dist');
       writeFileSync('dist/index.html', '');
       appendFileSync('builds.log', 'x');
     }`,
  );
  write('src/brand/a.css', 'a');
  const run = async () => {
    const code = await exitCode([join(dir, 'scripts/build-if-changed.mjs')]);
    return [code, existsSync(join(dir, 'builds.log')) ? readFileSync(join(dir, 'builds.log'), 'utf8').length : 0];
  };
  assert.deepEqual(await run(), [0, 1], 'first start');
  assert.deepEqual(await run(), [0, 1], 'unchanged');
  write('src/brand/a.css', 'b'); // same name and length, other content
  assert.deepEqual(await run(), [0, 2], 'a changed file, deep in src/');
  rmSync(join(dir, 'dist'), { recursive: true });
  assert.deepEqual(await run(), [0, 3], 'dist deleted');
  write('src/brand/a.css', 'c');
  write('FAIL');
  assert.deepEqual(await run(), [1, 3], 'failed build');
  rmSync(join(dir, 'FAIL'));
  assert.deepEqual(await run(), [0, 4], 'the failed inputs are still new');
});
