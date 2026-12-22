// Builds the client with Vite, but only when a build input changed since the last successful build.
// The stamp lives inside dist/ on purpose: Vite empties dist/ at every build, so a build by hand can
// never leave a stamp that is wrong.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Everything the build reads from this repo. A new input outside these must be added here.
const INPUTS = ['index.html', 'src', 'shared', 'public', 'vite.config.ts', 'tsconfig.json', 'package.json', 'package-lock.json'];

process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));

const hash = createHash('sha256');
for (const input of INPUTS.filter((path) => existsSync(path))) {
  const files = statSync(input).isDirectory()
    ? readdirSync(input, { recursive: true }).map((name) => join(input, name)).filter((path) => statSync(path).isFile()).sort()
    : [input];
  for (const file of files) {
    const content = readFileSync(file);
    hash.update(`${file}\0${content.length}\0`).update(content);
  }
}
const stamp = hash.digest('hex');

if (existsSync('dist/index.html') && existsSync('dist/.inputs') && readFileSync('dist/.inputs', 'utf8') === stamp) {
  console.log('[ok] Nothing changed since the last build.');
} else {
  const { build } = await import('vite'); // only now: loading Vite is most of the cost of a start without a build
  await build();
  writeFileSync('dist/.inputs', stamp);
}
