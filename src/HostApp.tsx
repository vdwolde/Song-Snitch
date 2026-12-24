import { useCallback, useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { DEFAULT_SONGS_PER_PLAYER, type ClientMsg, type HostState, type Reveal, type RoomMode, type ServerMsg } from '../shared/types';
import { useRoom } from './net';
import { initPlayer } from './spotify-player';
import { AddedBy, Brand, ErrorBanner, Leaderboard, Swatch } from './ui';
import { applyPhase } from './transition';

interface HostStatus {
  authed: boolean;
  user: string | null;
}

/** A lobby player's "Remove". It always asks first: a locked phone also shows as disconnected. */
function RemovePlayer({ name, onRemove }: { name: string; onRemove: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const question = useId();
  return (
    <>
      <button type="button" className="remove-player" aria-label={`Remove ${name}`} onClick={() => dialog.current?.showModal()}>
        Remove
      </button>
      <dialog ref={dialog} className="confirm" aria-labelledby={question}>
        <p id={question}>Remove {name} from this game? Their songs leave with them.</p>
        {/* "Keep" comes first, so it has the focus: a second Enter removes nobody. */}
        <form method="dialog">
          <button>Keep player</button>
          <button onClick={onRemove}>Remove player</button>
        </form>
      </dialog>
    </>
  );
}

export function HostApp() {
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [state, setState] = useState<HostState | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [songsPerPlayer, setSongsPerPlayer] = useState(DEFAULT_SONGS_PER_PLAYER);
  const [mode, setMode] = useState<RoomMode>('manual');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const phaseRef = useRef<string | null>(null);

  const onMessage = useCallback((msg: ServerMsg) => {
    switch (msg.t) {
      case 'host:state': {
        if (msg.code) setCreating(false); // the room exists: the create form is gone
        // An error belongs to the phase it came in. The first state clears nothing: a failed login shows there.
        if (phaseRef.current !== null && phaseRef.current !== msg.phase) setError(null);
        applyPhase(phaseRef, msg.phase, () => {
          setState(msg);
          if (msg.phase !== 'reveal') setReveal(null);
        });
        break;
      }
      case 'reveal':
        setReveal(msg);
        break;
      case 'error':
        setError(msg.message);
        setCreating(false);
        break;
    }
  }, []);

  const onOpen = useCallback(
    (send: (msg: ClientMsg) => void) => {
      if (status?.authed) send({ t: 'host:hello' });
    },
    [status?.authed],
  );
  const { send, stalled } = useRoom(onMessage, onOpen);

  useEffect(() => {
    if (stalled) setCreating(false); // no answer is coming: allow another try
  }, [stalled]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const loginError = params.get('error');
    if (loginError) setError(loginError);
    fetch('/api/host/status')
      .then((r) => r.json())
      .then((d: HostStatus) => setStatus(d));
  }, []);

  useEffect(() => {
    if (!status?.authed) return;
    // Covers the ordering race `onOpen` can't: the socket often finishes connecting
    // before this `/api/host/status` fetch resolves, so the connect-time `onOpen`
    // fires while `status` is still null and skips sending 'host:hello'. This re-sends
    // it once auth is known — redundant with onOpen on some orderings, but 'host:hello'
    // is a read-only status ping, so sending it twice is harmless.
    send({ t: 'host:hello' });
    void initPlayer({
      onReady: (deviceId) => send({ t: 'host:deviceReady', deviceId }),
      onTrackEnded: () => send({ t: 'host:trackEnded' }),
      onError: setError,
    });
    // initPlayer starts the SDK once per authed session — it must not restart on
    // every `send` re-creation, only when auth state actually changes.
  }, [status?.authed]);

  useEffect(() => {
    if (!state?.lanUrl) {
      setQrDataUrl(null);
      return;
    }
    QRCode.toDataURL(state.lanUrl, { margin: 1, width: 240 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(null));
  }, [state?.lanUrl]);

  if (!status) return <main className="host status-line pulsing">Loading</main>;

  if (!status.authed) {
    return (
      <main className="host host-auth">
        <Brand />
        <p>Connect the host&apos;s Spotify Premium account to start a game.</p>
        <a className="button primary" href="/auth/login">
          Connect Spotify
        </a>
        {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
      </main>
    );
  }

  if (!state) {
    return (
      <main className="host status-line pulsing">
        Connecting
        {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
        {stalled && <ErrorBanner>Can&apos;t reach the game server — is it still running?</ErrorBanner>}
      </main>
    );
  }

  const submitter = state.players.find((p) => p.id === reveal?.submitterId);

  return (
    <main className="host">
      {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}

      {!state.code && (
        <section className="host-create">
          <Brand />
          <p>Signed in as {status.user}</p>
          <label>
            Songs per player
            <input
              type="number"
              min={1}
              max={5}
              value={songsPerPlayer}
              onChange={(e) => setSongsPerPlayer(Number(e.target.value))}
            />
          </label>
          <label>
            Mode
            <select value={mode} onChange={(e) => setMode(e.target.value as RoomMode)}>
              <option value="manual">Everyone picks songs</option>
              <option value="top-tracks">Auto — everyone's top tracks</option>
            </select>
          </label>
          <button
            className="primary"
            disabled={creating}
            onClick={() => {
              setError(null);
              setCreating(true); // one room per click, however fast the clicking
              send({ t: 'host:createRoom', songsPerPlayer, mode });
            }}
          >
            Create room
          </button>
        </section>
      )}

      {state.code && state.phase === 'lobby' && (
        <section className="host-lobby">
          <div className="room-code-card card-enter">
            <h1 className="room-code">{state.code}</h1>
            <p className="lan-url">Join at {state.lanUrl}</p>
          </div>
          {qrDataUrl && <img className="qr" src={qrDataUrl} alt={`QR code for ${state.lanUrl}`} />}
          {state.mode === 'top-tracks' && (
            <p className="status-line">Players may briefly show as disconnected while they connect Spotify.</p>
          )}
          <ul className="roster">
            {state.players.map((p) => (
              <li key={p.id} data-colour={p.colour}>
                <Swatch name={p.name} /> {p.name} —{' '}
                <span className="num">
                  {p.submittedCount}/{state.songsPerPlayer}
                </span>
                {!p.connected && ' (disconnected)'}
                <RemovePlayer name={p.name} onRemove={() => send({ t: 'host:remove', playerId: p.id })} />
              </li>
            ))}
          </ul>
          {state.needsDevice && <p className="status-line">Waiting for playback to connect…</p>}
          <button
            className="primary"
            disabled={
              state.needsDevice ||
              state.players.length < 2 ||
              state.players.some((p) => p.submittedCount !== state.songsPerPlayer)
            }
            onClick={() => send({ t: 'host:start' })}
          >
            Start game
          </button>
        </section>
      )}

      {state.phase === 'playing' && state.round && (
        <section className="host-playing card-enter">
          <div className="host-bar">
            <Brand />
            <p className="round-counter">
              Round <span className="num">{state.round.index + 1}</span> of <span className="num">{state.round.total}</span>
            </p>
          </div>
          <p className="host-question">
            Who added <span className="accent">this song</span>?
          </p>
          <div className="track-card">
            {state.round.track.albumArt && <img className="album-art" src={state.round.track.albumArt} alt="" />}
            <div>
              <h2>{state.round.track.name}</h2>
              <p>{state.round.track.artists}</p>
            </div>
          </div>
          <p className="status-line pulsing">
            <span className="num">
              {state.round.votedCount}/{state.round.expectedVoters}
            </span>{' '}
            voted
          </p>
          <button onClick={() => send({ t: 'host:skip' })}>Skip to next song</button>
        </section>
      )}

      {state.phase === 'reveal' && reveal && (
        <section className="host-reveal">
          <h2>{reveal.track.name}</h2>
          <p>{reveal.track.artists}</p>
          <div className="reveal-card" data-colour={submitter?.colour}>
            <AddedBy player={submitter} />
          </div>
          <ul className="roster">
            {reveal.scores.map((s) => {
              const p = state.players.find((pl) => pl.id === s.playerId);
              return (
                <li key={s.playerId} data-colour={p?.colour}>
                  <Swatch name={p?.name ?? '?'} /> {p?.name}: <span className="num">{s.score}</span>
                  {s.gained ? ' (+1)' : ''}
                </li>
              );
            })}
          </ul>
          <button className="primary" onClick={() => send({ t: 'host:next' })}>
            {reveal.isLastRound ? 'See final scores' : 'Play next song'}
          </button>
        </section>
      )}

      {state.phase === 'finished' && (
        <section className="host-finished card-enter">
          <h1>Final Scores</h1>
          <Leaderboard players={state.players} />
        </section>
      )}
    </main>
  );
}
