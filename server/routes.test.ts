// The two login routes, through Fastify's inject(): no port, and neither path below reaches Spotify.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerRoutes } from './routes';

const app = Fastify();
await registerRoutes(app);

test('only this PC can start or finish the host login; a phone gets 403', async () => {
  for (const url of ['/auth/login', '/callback?code=c&state=s', '/callback?error=denied']) {
    assert.equal((await app.inject({ url, remoteAddress: '192.168.1.20' })).statusCode, 403, url);
    assert.equal((await app.inject({ url, remoteAddress: '127.0.0.1' })).statusCode, 302, url);
  }
});
