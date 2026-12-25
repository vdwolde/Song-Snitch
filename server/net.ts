// LAN/loopback network guard. This server intentionally binds 0.0.0.0 (phones must
// reach it), so this file is what makes that defensible: reject anything whose Host
// header isn't a private-LAN or loopback address, and gate host-only actions on the
// request actually originating from loopback.
import os from 'node:os';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as spotify from './spotify';

const HOST_COOKIE = 'songsnitch_host';

function stripPort(hostHeader: string): string {
  if (hostHeader.startsWith('[')) return hostHeader.slice(1, hostHeader.indexOf(']'));
  const lastColon = hostHeader.lastIndexOf(':');
  const isHostPort = lastColon > 0 && hostHeader.indexOf(':') === lastColon;
  return isHostPort ? hostHeader.slice(0, lastColon) : hostHeader;
}

export function isPrivateHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = stripPort(hostHeader);
  if (host === 'localhost' || host === '::1') return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

// os.networkInterfaces() is a blocking OS call (about 6 ms on Windows) and every state
// broadcast asks for the LAN URL, so the address is kept for LAN_ADDRESS_TTL_MS. Node has no
// network-change event: a changed address shows up on the first read after the TTL.
const LAN_ADDRESS_TTL_MS = 5000;
let lanAddress: { address: string; readAt: number } | undefined;

function readLanAddress(): string {
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const addr of iface ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) return addr.address;
    }
  }
  return '127.0.0.1';
}

export function primaryLanUrl(port: number): string {
  const now = performance.now(); // never moves back, unlike the wall clock
  if (!lanAddress || now - lanAddress.readAt >= LAN_ADDRESS_TTL_MS) {
    lanAddress = { address: readLanAddress(), readAt: now };
  }
  return `http://${lanAddress.address}:${port}`;
}

// Has a phone ever reached this computer? The host screen explains what to check while the answer stays no
// (a dismissed firewall prompt and a guest network look exactly like "nobody joined yet").
let lanSeen = false;
let onLanSeen: (() => void) | undefined;

export function lanReachable(): boolean {
  return lanSeen;
}

export function onFirstLanRequest(callback: () => void): void {
  onLanSeen = callback;
}

// Another device than this computer: the laptop opening its own LAN address proves nothing about the network.
// `interfaces` is for the test: the blocking OS call (see above) comes only after the loopback check.
export function isOtherDevice(ip: string, interfaces?: ReturnType<typeof os.networkInterfaces>): boolean {
  const address = ip.replace(/^::ffff:/, '');
  if (isLoopback(address)) return false;
  return !Object.values(interfaces ?? os.networkInterfaces()).some((list) => list?.some((own) => own.address === address));
}

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      return undefined; // a lone "%": any device can send it, and a throw in the socket listener ends the server
    }
  }
  return undefined;
}

export function hostCookieHeader(sessionToken: string): string {
  return `${HOST_COOKIE}=${sessionToken}; HttpOnly; SameSite=Lax; Path=/`;
}

// Both the host cookie AND a loopback source are required — a phone on the LAN can
// never pass this, even if it somehow learned the cookie value.
export function isHostRequest(req: FastifyRequest): boolean {
  const cookie = parseCookie(req.headers.cookie, HOST_COOKIE);
  return isLoopback(req.ip) && spotify.isHostSession(cookie);
}

function isPrivateOrigin(origin: string): boolean {
  try {
    return isPrivateHost(new URL(origin).host);
  } catch {
    return false;
  }
}

function isHostPage(req: FastifyRequest): boolean {
  const url = (req.raw.url ?? '').split('?')[0];
  return url === '/host' || url.startsWith('/host/');
}

function isAllowed(req: FastifyRequest): boolean {
  if (!isPrivateHost(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (origin && !isPrivateOrigin(origin)) return false;
  const url = (req.raw.url ?? '').split('?')[0];
  // The host screen is a shared-room display and Spotify's own token endpoint —
  // physically unreachable from a phone, not just hidden.
  const hostOnly = isHostPage(req) || url === '/api/host/token';
  return !hostOnly || isLoopback(req.ip);
}

// A guest who opens /host on a phone gets a way on instead of a line of JSON.
const HOST_PAGE_REFUSED =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Song Snitch</title>' +
  '<p>The host screen only opens on the computer that runs the game. <a href="/">Join the game on this phone</a></p></html>';

export function registerGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    // Also a request that is refused below: it did arrive.
    if (!lanSeen && isOtherDevice(req.ip)) {
      lanSeen = true;
      onLanSeen?.();
    }
    if (!isAllowed(req)) {
      reply.code(403);
      if (isHostPage(req)) reply.type('text/html; charset=utf-8').send(HOST_PAGE_REFUSED);
      else reply.send({ error: 'Forbidden' });
      return reply;
    }
  });
}
