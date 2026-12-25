import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as spotify from './spotify';
import * as game from './game';
import type { LoginError } from '../shared/types';
import { PORT } from './config';
import { hostCookieHeader, isHostRequest, isLoopback } from './net';

// Registered once in the Spotify dashboard, exactly this — Spotify only permits HTTP
// for the literal loopback IP, and 'localhost' is explicitly disallowed. Only the host
// ever uses this; top-tracks-mode players use a separate GitHub Pages redirect_uri
// (src/spotify-top-tracks.ts) since a LAN/loopback address can never work for them —
// see .claude/DECISIONS.md ADR-006.
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
// The UI can be Vite's dev server (:5173) or this server itself (prod) — Spotify
// always redirects to REDIRECT_URI, then this sends the browser on to wherever the
// UI actually lives.
const UI_ORIGIN = process.env.UI_ORIGIN ?? `http://127.0.0.1:${PORT}`;

// The host logs in on the host laptop only. The fixed REDIRECT_URI does not stop a phone by itself:
// it can change the failed redirect to the LAN address, and so replace or clear the host's session.
async function loopbackOnly(req: FastifyRequest, reply: FastifyReply) {
  if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'Forbidden' });
}

// Back to the host screen, which has a sentence for each of these codes. Never Spotify's own text.
function loginFailed(reply: FastifyReply, code: LoginError): void {
  reply.redirect(`${UI_ORIGIN}/host?error=${code}`);
}

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/health', async () => ({ ok: true }));

  app.get('/auth/login', { onRequest: loopbackOnly }, async (_req, reply) => {
    reply.redirect(spotify.loginUrl(REDIRECT_URI));
  });

  app.get('/callback', { onRequest: loopbackOnly }, async (req, reply) => {
    const { code, state, error } = req.query as { code?: string; state?: string; error?: string };
    if (error || !code || !state) {
      loginFailed(reply, error === 'access_denied' ? 'cancelled' : 'failed');
      return;
    }
    const result = await spotify.handleCallback(code, state);
    if (!result.ok) {
      loginFailed(reply, result.error);
      return;
    }
    reply.header('Set-Cookie', hostCookieHeader(result.sessionToken));
    reply.redirect(`${UI_ORIGIN}/host`);
  });

  // `configured` false: the host screen explains the setup, with the redirect address to register. Neither is a secret.
  app.get('/api/host/status', async () => ({
    authed: spotify.isAuthed(),
    user: spotify.getHostUser(),
    configured: spotify.clientId() !== '',
    redirectUri: REDIRECT_URI,
  }));

  // top-tracks mode: a player's own phone completes its own PKCE exchange (never the
  // server — see .claude/SECURITY.md), so it needs a fresh verifier/challenge pair.
  // Unauthenticated on purpose, like /api/host/status — a client id is not a secret in
  // PKCE, and this hands out no session or token of any kind.
  app.get('/api/pkce', async () => {
    const { verifier, challenge } = spotify.newPkcePair();
    return { clientId: spotify.clientId(), verifier, challenge };
  });

  // Gated on both the host cookie AND a loopback source (net.isHostRequest) — a phone
  // on the LAN gets a 403, never a token, even if it somehow read the cookie.
  app.get('/api/host/token', async (req, reply) => {
    if (!isHostRequest(req)) {
      reply.code(403);
      return { error: 'Forbidden' };
    }
    try {
      return { accessToken: await spotify.getAccessToken() };
    } catch {
      reply.code(401);
      return { error: 'Not authenticated with Spotify' };
    }
  });

  // Runs on the host's token so the whole room can search without ever logging in
  // themselves. Guarded so a device on the LAN can't use it as a free token proxy.
  app.get('/api/search', async (req, reply) => {
    const { q, token } = req.query as { q?: string; token?: string };
    const authed = isLoopback(req.ip) || (!!token && game.isValidPlayerToken(token));
    if (!authed) {
      reply.code(403);
      return { error: 'Forbidden' };
    }
    if (!q || !q.trim()) return { tracks: [] };
    try {
      return { tracks: await spotify.search(q.trim().slice(0, 100)) };
    } catch {
      reply.code(502);
      return { error: 'Spotify search failed' };
    }
  });
}
