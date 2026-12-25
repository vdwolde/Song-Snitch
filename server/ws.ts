// The /ws route: socket <-> identity registry, message dispatch, broadcast. All game
// logic lives in server/game.ts — this file only routes messages to it and fans state
// back out to the right sockets.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { parseClientMsg } from './client-msg';
import * as game from './game';
import { isHostRequest, onFirstLanRequest } from './net';
import type { ClientMsg, ErrorCode, Reveal, ServerMsg } from '../shared/types';

// The minimal surface this file needs from a ws.WebSocket. Declared locally instead of
// importing the 'ws' package's types (a transitive dep of @fastify/websocket, not one
// we list ourselves) — structurally compatible, so no cast is needed at the call site.
interface WsLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  on(event: 'message', cb: (data: Buffer) => void): void;
  on(event: 'close', cb: () => void): void;
}

interface Conn {
  socket: WsLike;
  req: FastifyRequest;
  role: 'host' | 'player';
  playerId?: string;
  peekCode?: string; // the room a phone on the join screen looks at: it hears which colours are taken
}

const OPEN = 1;
const conns = new Set<Conn>();

export function registerWs(app: FastifyInstance): void {
  game.setBroadcasters(broadcastState, broadcastReveal);
  onFirstLanRequest(broadcastState);

  app.get('/ws', { websocket: true }, (socket: WsLike, req) => {
    const conn: Conn = { socket, req, role: 'player' };
    conns.add(conn);

    socket.on('message', (raw: Buffer) => {
      const msg = parseClientMsg(raw.toString());
      if (msg) handle(conn, msg);
    });

    socket.on('close', () => {
      conns.delete(conn);
      if (conn.playerId) game.setPlayerConnected(conn.playerId, false);
    });
  });
}

function send(socket: WsLike, msg: ServerMsg): void {
  if (socket.readyState === OPEN) socket.send(JSON.stringify(msg));
}

function sendError(socket: WsLike, code: ErrorCode, message: string): void {
  send(socket, { t: 'error', code, message });
}

function sendIfFailed(socket: WsLike, r: game.Result<unknown>): void {
  if (!r.ok) sendError(socket, r.code, r.message);
}

// A playerId may have at most one live socket — a rejoin from a new tab/connection
// replaces the old one instead of running two sockets for the same player.
function claimPlayer(conn: Conn, playerId: string): void {
  for (const c of conns) {
    if (c !== conn && c.playerId === playerId) {
      c.playerId = undefined;
      try {
        c.socket.close();
      } catch {
        // already closing
      }
    }
  }
  conn.role = 'player';
  conn.playerId = playerId;
  conn.peekCode = undefined;
}

function sendPendingReveal(conn: Conn): void {
  const reveal = game.pendingReveal();
  if (reveal) send(conn.socket, { t: 'reveal', ...reveal });
}

function sendColours(conn: Conn): void {
  if (!conn.peekCode) return;
  const taken = game.takenColours(conn.peekCode);
  if (taken) send(conn.socket, { t: 'room:colours', code: conn.peekCode, taken });
}

function handle(conn: Conn, msg: ClientMsg): void {
  if (msg.t.startsWith('host:')) {
    if (!isHostRequest(conn.req)) {
      sendError(conn.socket, 'not-host', 'Host actions require the host session');
      return;
    }
    conn.role = 'host';
  }

  // One socket, one player: a second join or rejoin would leave the first one "connected" with no socket. A player
  // of a replaced room is gone, so that phone can join again.
  if ((msg.t === 'player:join' || msg.t === 'player:rejoin') && conn.playerId && game.playerState(conn.playerId)) {
    sendError(conn.socket, 'action-rejected', 'You are already in this game');
    return;
  }

  // The game leader's phone runs the game, never the room: every other action stays on the host's own PC.
  if (msg.t === 'player:start' || msg.t === 'player:reveal' || msg.t === 'player:next') {
    if (!conn.playerId || !game.isLeader(conn.playerId)) {
      sendError(conn.socket, 'action-rejected', 'Only the game leader can do that');
      return;
    }
  }

  switch (msg.t) {
    case 'host:hello': {
      send(conn.socket, { t: 'host:state', ...game.hostState() });
      sendPendingReveal(conn);
      return;
    }
    case 'host:createRoom':
      game.createRoom(msg.songsPerPlayer, msg.mode, { autoNext: msg.autoNext, answerSeconds: msg.answerSeconds, theme: msg.theme });
      return;
    case 'host:deviceReady':
      game.setDeviceReady(msg.deviceId);
      return;
    case 'host:start':
      sendIfFailed(conn.socket, game.startGame());
      return;
    case 'host:skip':
      game.skipRound();
      return;
    case 'host:trackEnded':
      game.trackEnded();
      return;
    case 'host:next':
      game.nextRound();
      return;
    case 'host:hold':
      game.holdNextSong();
      return;
    case 'host:retry':
      game.retryPlayback();
      return;
    case 'host:endGame':
      sendIfFailed(conn.socket, game.endGame());
      return;
    case 'host:playAgain':
      sendIfFailed(conn.socket, game.playAgain());
      return;
    case 'host:newRoom': {
      const r = game.closeRoom();
      if (!r.ok) {
        sendError(conn.socket, r.code, r.message);
        return;
      }
      for (const c of conns) {
        if (!c.playerId) continue;
        c.playerId = undefined;
        sendError(c.socket, 'bad-room', game.CLOSED_MESSAGE);
      }
      return;
    }
    case 'host:remove': {
      const r = game.removePlayer(msg.playerId);
      if (!r.ok) {
        sendError(conn.socket, r.code, r.message);
        return;
      }
      // The socket stays open and loses the seat: 'bad-room' sends the phone to the join screen.
      for (const c of conns) {
        if (c.playerId !== msg.playerId) continue;
        c.playerId = undefined;
        sendError(c.socket, 'bad-room', game.REMOVED_MESSAGE);
      }
      return;
    }
    case 'host:setLeader':
      sendIfFailed(conn.socket, game.setLeader(msg.playerId));
      return;
    case 'player:peek':
      if (conn.playerId && game.playerState(conn.playerId)) return; // it has a seat, and with it the whole player list
      conn.playerId = undefined; // a seat in a replaced room: with it, this phone would hear no later colours
      conn.peekCode = msg.code.toUpperCase();
      sendColours(conn);
      return;
    case 'player:join': {
      // Joining broadcasts the taken colours, and this phone must not hear that its own new colour is gone.
      const { peekCode } = conn;
      conn.peekCode = undefined;
      const r = game.joinRoom(msg.code, msg.name, msg.colour);
      if (!r.ok) {
        conn.peekCode = peekCode;
        sendError(conn.socket, r.code, r.message);
        return;
      }
      claimPlayer(conn, r.value.playerId);
      send(conn.socket, { t: 'player:identity', playerId: r.value.playerId, token: r.value.token });
      const state = game.playerState(r.value.playerId);
      if (state) send(conn.socket, { t: 'player:state', ...state });
      return;
    }
    case 'player:rejoin': {
      const r = game.rejoinPlayer(msg.code, msg.token);
      if (!r.ok) {
        sendError(conn.socket, r.code, r.message);
        return;
      }
      claimPlayer(conn, r.value.playerId);
      const state = game.playerState(r.value.playerId);
      if (state) send(conn.socket, { t: 'player:state', ...state });
      sendPendingReveal(conn);
      return;
    }
    case 'player:submit':
      if (!conn.playerId) return;
      sendIfFailed(conn.socket, game.submitTrack(conn.playerId, msg.track));
      return;
    case 'player:unsubmit':
      if (!conn.playerId) return;
      sendIfFailed(conn.socket, game.unsubmitTrack(conn.playerId, msg.trackId));
      return;
    case 'player:autoSubmit': {
      const { playerId } = conn;
      if (!playerId) return;
      game
        .autoSubmit(playerId, msg.candidates)
        // Removed while Spotify answered: that answer is for a seat this socket no longer has.
        .then((r) => {
          if (conn.playerId === playerId) sendIfFailed(conn.socket, r);
        })
        // Not expected to happen; if it does, the server stays up and the player picks by hand.
        .catch(() => sendError(conn.socket, 'submit-rejected', 'Could not add your songs — pick them yourself'));
      return;
    }
    case 'player:vote':
      if (!conn.playerId) return;
      sendIfFailed(conn.socket, game.castVote(conn.playerId, msg.guessId));
      return;
    case 'player:start':
      sendIfFailed(conn.socket, game.startGame());
      return;
    case 'player:reveal':
      game.skipRound();
      return;
    case 'player:next':
      // Not while the screens still hold the answer back: the room would never see it.
      if (game.pendingReveal()?.revealInMs === 0) game.nextRound();
      return;
  }
}

function broadcastState(): void {
  const hostState = game.hostState();
  for (const c of conns) {
    if (c.role === 'host') {
      send(c.socket, { t: 'host:state', ...hostState });
    } else if (c.playerId) {
      const state = game.playerState(c.playerId);
      if (state) send(c.socket, { t: 'player:state', ...state });
    } else {
      sendColours(c);
    }
  }
}

function broadcastReveal(reveal: Reveal): void {
  for (const c of conns) send(c.socket, { t: 'reveal', ...reveal });
}
