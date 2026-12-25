// Checks every message from a socket before it reaches the game: any device on the LAN can send anything.
// Each message is rebuilt from its known fields only; a message that does not fit is dropped, a long title is cut.
import { ANSWER_SECONDS, MAX_CANDIDATES, MAX_THEME_LENGTH, MIN_DURATION_MS, type ClientMsg, type PlayerColour, type TrackInfo } from '../shared/types';

type Fields = Record<string, unknown>;

const fields = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});

function isText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}

function track(v: unknown): TrackInfo | null {
  const { id, uri, name, artists, albumArt, durationMs } = fields(v);
  if (!isText(id, 64) || !id || typeof name !== 'string' || !name || typeof artists !== 'string') return null;
  if (!isText(uri, 100) || !/^spotify:track:\w+$/.test(uri)) return null;
  if (albumArt !== null && !isText(albumArt, 1000)) return null;
  // A song length below the floor, above a day (past 2^31 ms the round timer would fire at once) or not a number is
  // stored as the floor. The song itself is kept: the phone already shows it as added.
  const length = typeof durationMs === 'number' && durationMs >= MIN_DURATION_MS && durationMs <= 86_400_000 ? durationMs : MIN_DURATION_MS;
  return { id, uri, name: name.slice(0, 500), artists: artists.slice(0, 1000), albumArt, durationMs: length };
}

export function parseClientMsg(raw: string): ClientMsg | null {
  let m: Fields;
  try {
    m = fields(JSON.parse(raw));
  } catch {
    return null;
  }
  const { t } = m;
  switch (t) {
    case 'host:hello':
    case 'host:start':
    case 'host:skip':
    case 'host:trackEnded':
    case 'host:next':
    case 'host:hold':
    case 'host:retry':
    case 'host:endGame':
    case 'host:playAgain':
    case 'host:newRoom':
    case 'player:start':
    case 'player:reveal':
    case 'player:next':
      return { t };
    case 'host:createRoom': {
      // game.createRoom turns any number into 1..5 and NaN into the default. An object would throw there.
      const n = m.songsPerPlayer;
      const songsPerPlayer = typeof n === 'object' && n !== null ? Number.NaN : Number(n);
      // Every option is lenient too, a long theme is cut: a dropped message would leave the form waiting.
      return {
        t,
        songsPerPlayer,
        mode: m.mode === 'top-tracks' ? 'top-tracks' : 'manual',
        autoNext: m.autoNext === true,
        answerSeconds: ANSWER_SECONDS.find((s) => s === m.answerSeconds) ?? 0,
        theme: typeof m.theme === 'string' ? m.theme.slice(0, MAX_THEME_LENGTH) : '',
      };
    }
    case 'host:deviceReady':
      return isText(m.deviceId, 128) && m.deviceId ? { t, deviceId: m.deviceId } : null;
    case 'host:remove':
      return isText(m.playerId, 64) ? { t, playerId: m.playerId } : null;
    case 'host:setLeader':
      return m.playerId === null || isText(m.playerId, 64) ? { t, playerId: m.playerId } : null;
    case 'player:peek':
      return isText(m.code, 16) ? { t, code: m.code } : null;
    case 'player:join':
      // game.joinRoom checks the code, name and colour, and answers a refusal.
      return isText(m.code, 16) && isText(m.name, 100) && isText(m.colour, 16)
        ? { t, code: m.code, name: m.name, colour: m.colour as PlayerColour }
        : null;
    case 'player:rejoin':
      return isText(m.code, 16) && isText(m.token, 64) ? { t, code: m.code, token: m.token } : null;
    case 'player:submit': {
      const picked = track(m.track);
      return picked && { t, track: picked };
    }
    case 'player:unsubmit':
      return isText(m.trackId, 64) ? { t, trackId: m.trackId } : null;
    case 'player:autoSubmit':
      return Array.isArray(m.candidates)
        ? { t, candidates: m.candidates.slice(0, MAX_CANDIDATES).map(track).filter((c) => c !== null) }
        : null;
    case 'player:vote':
      return isText(m.guessId, 64) ? { t, guessId: m.guessId } : null;
    default:
      return null;
  }
}
