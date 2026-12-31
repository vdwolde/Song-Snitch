import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, Pause, Timer, WifiOff, X } from 'lucide-react';
import QRCode from 'qrcode';
import {
  AUTO_NEXT_MS,
  DEFAULT_SONGS_PER_PLAYER,
  MAX_PLAYERS,
  type AnswerSeconds,
  type ClientMsg,
  type HostState,
  type PlayerView,
  type Recap,
  type Reveal,
  type RoomMode,
  type ServerMsg,
} from '../shared/types';
import { useRoom } from './net';
import { activatePlayer, initPlayer, songPosition } from './spotify-player';
import { NetworkHelp, SetupCard } from './host-help';
import { AnswerTimeField, GuessGroups, LeaderPicker, ThemeField } from './host-parts';
import { hostAnnouncement, loginErrorText } from './phase-text';
import { Announcer, Brand, CopyButton, EndReason, ErrorBanner, Leaderboard, Swatch, useRevealed, useScreenFocus, useSecondsLeft, useStandingsShown } from './ui';
import { lastStep, lobbyStatus, nameList, resultsText, standings } from './standings';
import { FullScreenButton, useMainKey, useWakeLock } from './tv-mode';
import { applyPhase } from './transition';

interface HostStatus {
  authed: boolean;
  user: string | null;
  configured: boolean;
  redirectUri: string;
}

// How long an empty lobby waits for a first phone before it explains what can be wrong.
const NO_PHONE_HELP_MS = 60_000;

const RECONNECT = { label: 'Reconnect Spotify', href: '/auth/login' };

const MODES: { mode: RoomMode; name: string; fact: string }[] = [
  { mode: 'manual', name: 'Everyone picks songs', fact: 'Guests search on their phone. They need no Spotify account.' },
  { mode: 'top-tracks', name: 'Everyone’s top tracks', fact: 'Every guest signs in to Spotify and needs internet on their phone.' },
];

const step = (n: number) => ({ '--step': n }) as CSSProperties;

/** A button that asks first, in a native dialog. The safe answer comes first, so it has the focus: a second Enter changes nothing. */
function ConfirmButton(props: {
  className?: string;
  label?: string;
  question: string;
  safe: string;
  confirm: string;
  onConfirm: () => void;
  children: ReactNode;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  // A mouse click (`detail` above 0) opened or answered the dialog. The browser then gives the focus back to the
  // opener, and a focused button keeps the remote's keys for itself. With the keyboard the focus stays there.
  const byMouse = useRef(false);
  const question = useId();
  return (
    <>
      <button
        ref={opener}
        type="button"
        className={props.className}
        aria-label={props.label}
        title={props.label}
        onClick={(e) => {
          byMouse.current = e.detail > 0;
          dialog.current?.showModal();
        }}
      >
        {props.children}
      </button>
      <dialog ref={dialog} className="confirm" aria-labelledby={question} onClose={() => byMouse.current && opener.current?.blur()}>
        <p id={question}>{props.question}</p>
        <form method="dialog" onClick={(e) => (byMouse.current ||= e.detail > 0)}>
          <button>{props.safe}</button>
          <button onClick={props.onConfirm}>{props.confirm}</button>
        </form>
      </dialog>
    </>
  );
}

function HostBar({ children }: { children?: ReactNode }) {
  return (
    <div className="host-bar">
      <Brand />
      <div className="host-tools">
        {children}
        <FullScreenButton />
      </div>
    </div>
  );
}

/** One lobby seat: name, songs, and an icon with a word for everything that is not normal. */
function LobbyTile({ player: p, songsPerPlayer, onRemove }: { player: PlayerView; songsPerPlayer: number; onRemove: () => void }) {
  return (
    <li className="seat" data-colour={p.colour}>
      <Swatch name={p.name} />
      <div className="seat-text">
        <span className="seat-name">{p.name}</span>
        <span className="seat-status">
          <span className="num">
            {p.submittedCount}/{songsPerPlayer}
          </span>{' '}
          songs
          {p.submittedCount === songsPerPlayer && <Check className="icon seat-done" aria-label="complete" />}
          {!p.connected && (
            <span className="seat-offline">
              <WifiOff className="icon" aria-hidden="true" /> Offline
            </span>
          )}
        </span>
      </div>
      {/* It always asks first: a locked phone also shows as offline. */}
      <ConfirmButton
        className="remove-player"
        label={`Remove ${p.name}`}
        question={`Remove ${p.name} from this game? Their songs leave with them.`}
        safe="Keep player"
        confirm="Remove player"
        onConfirm={onRemove}
      >
        <X className="icon" aria-hidden="true" />
      </ConfirmButton>
    </li>
  );
}

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Where the song is. It asks the player in this tab twice a second, so nothing extra goes over the network. */
function SongProgress() {
  const [at, setAt] = useState<{ position: number; duration: number } | null>(null);
  useEffect(() => {
    const tick = setInterval(() => {
      songPosition()
        .then((now) => now && setAt(now))
        .catch(() => {}); // the player is not there yet: the bar waits at the start
    }, 500);
    return () => clearInterval(tick);
  }, []);
  return (
    <div className="song-progress">
      <progress aria-label="Song progress" max={at?.duration || 1} value={at?.position ?? 0} />
      {at && (
        <span className="num">
          {clock(at.position)} / {clock(at.duration)}
        </span>
      )}
    </div>
  );
}

/** The votes as dots that fill from the left. They carry no name or player colour: who voted would name the one who may not (ADR-003). */
function VoteDots({ voted, expected }: { voted: number; expected: number }) {
  return (
    <p className="votes">
      <span className="vote-dots" aria-hidden="true">
        {Array.from({ length: expected }, (_, i) => (
          <span key={i} className={i < voted ? 'vote-dot in' : 'vote-dot'} />
        ))}
      </span>
      <span>
        <span className="num">
          {voted}/{expected}
        </span>{' '}
        voted
      </span>
    </p>
  );
}

/** Every player with their score, best first. Before the answer shows, the scores are still the ones from before this song. */
function ScoreTiles({ players, reveal, revealed }: { players: PlayerView[]; reveal: Reveal | null; revealed: boolean }) {
  const tiles = players
    .map((p) => {
      const s = reveal?.scores.find((r) => r.playerId === p.id);
      const gained = s?.gained ?? 0;
      return { ...p, score: (s?.score ?? p.score) - (revealed ? 0 : gained), gained: revealed && gained > 0 };
    })
    .sort((a, b) => b.score - a.score);
  return (
    <ul className="score-tiles" data-suspense={(reveal !== null && !revealed) || undefined}>
      {tiles.map((p, i) => (
        <li key={p.id} data-colour={p.colour} style={step(i)}>
          <Swatch name={p.name} />
          <span className="tile-name">{p.name}</span>
          <span className="tile-score num">{p.score}</span>
          {p.gained && (
            <span className="tile-gain">
              <Check className="icon" aria-label="Right answer" /> <span className="num">+1</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The last screen. Everything comes in by CSS steps: the standings from the last place up, the winner, then the awards one by one. */
function Finale({ players, recap }: { players: PlayerView[]; recap: Recap | null }) {
  const winners = standings(players).filter((s) => s.place === 1);
  const final = lastStep(players);
  const name = (id: string) => players.find((p) => p.id === id)?.name ?? 'A player';
  return (
    <div className="finale-grid">
      <div className="winner-block finale" data-many={winners.length > 2 || undefined} style={step(final)}>
        <ul className="winner-tiles">
          {winners.map(({ player: p }) => (
            <li key={p.id} data-colour={p.colour}>
              <Swatch name={p.name} />
            </li>
          ))}
        </ul>
        <p className="winner-name">{nameList(winners.map((w) => w.player.name), Infinity)}</p>
        <p className="winner-line">{winners.length > 1 ? 'share the win' : 'wins the game'}</p>
      </div>
      <Leaderboard players={players} />
      {recap && recap.awards.length > 0 && (
        <ul className="awards">
          {recap.awards.map((a, i) => (
            <li key={a.title} className="finale" style={step(final + 3 * (i + 1))}>
              <h2>{a.title}</h2>
              <p className="award-who">
                {a.playerIds.map((id) => (
                  <span key={id} data-colour={players.find((p) => p.id === id)?.colour}>
                    <Swatch name={name(id)} /> {name(id)}
                  </span>
                ))}
              </p>
              <p className="award-why">{a.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Setlist({ players, recap }: { players: PlayerView[]; recap: Recap }) {
  return (
    <details className="setlist">
      <summary>All songs of this game</summary>
      <ol>
        {recap.songs.map((s, i) => {
          const by = players.find((p) => p.id === s.addedById);
          return (
            <li key={i} data-colour={by?.colour}>
              <Swatch name={by?.name ?? '?'} />
              <span className="setlist-song">
                <a href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.name}
                </a>
                <span>{s.artists}</span>
              </span>
              <span className="setlist-facts">
                <span>Added by {by?.name}</span>
                <span>
                  <span className="num">
                    {s.correct}/{s.votes}
                  </span>{' '}
                  got it
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

export function HostApp() {
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [state, setState] = useState<HostState | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loginEnded, setLoginEnded] = useState<string | null>(null); // only a new Spotify login repairs it, and that loads the page again
  const [songsPerPlayer, setSongsPerPlayer] = useState(DEFAULT_SONGS_PER_PLAYER);
  const [mode, setMode] = useState<RoomMode>('manual');
  const [autoNext, setAutoNext] = useState(false);
  const [answerSeconds, setAnswerSeconds] = useState<AnswerSeconds>(0);
  const [theme, setTheme] = useState('');
  const [qrSrc, setQrSrc] = useState<string | null>(null);
  const [silent, setSilent] = useState(false); // the Spotify player reports that this song makes no sound
  const [noPhones, setNoPhones] = useState(false);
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
      setCreating(false); // a click while the connection was down never arrived: the state that follows is the truth
      if (status?.authed) send({ t: 'host:hello' });
    },
    [status?.authed],
  );
  const { send, stalled } = useRoom(onMessage, onOpen);

  useEffect(() => {
    if (stalled) setCreating(false); // no answer is coming: allow another try
  }, [stalled]);

  useEffect(() => {
    const loginError = new URLSearchParams(location.search).get('error');
    if (loginError) {
      setError(loginErrorText(loginError));
      history.replaceState(null, '', location.pathname); // a reload must not bring an old message back
    }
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
      onError: (text, reconnect) => (reconnect ? setLoginEnded(text) : setError(text)),
      onPlaybackFailed: setSilent,
    });
    // initPlayer starts the SDK once per authed session — it must not restart on
    // every `send` re-creation, only when auth state actually changes.
  }, [status?.authed]);

  // The QR code carries the room code; the printed address stays short enough to type.
  const joinLink = state?.code ? `${state.lanUrl}/?code=${state.code}` : null;
  useEffect(() => {
    if (!joinLink) {
      setQrSrc(null);
      return;
    }
    QRCode.toString(joinLink, { type: 'svg', margin: 1 }) // a vector: sharp at every TV size
      .then((svg) => setQrSrc(`data:image/svg+xml,${encodeURIComponent(svg)}`))
      .catch(() => setQrSrc(null));
  }, [joinLink]);

  const revealed = useRevealed(reveal);
  const nextIn = useSecondsLeft(state?.nextSongInMs ?? null, state);
  const answerIn = useSecondsLeft(state?.round?.remainingMs ?? null, state);
  const standingsShown = useStandingsShown(state?.phase === 'finished' ? state.players : null);
  // The reveal's screen waits for its own message, which comes just after the state.
  useScreenFocus(!state ? null : !state.code ? 'create' : state.phase === 'reveal' && !reveal ? 'waiting' : state.phase);
  const lobby = state && lobbyStatus(state);

  // Silent: Spotify refused the song (the server knows), or the player in this tab reports no sound.
  const songFailed = state?.phase === 'playing' && !!state.round && (state.round.playbackFailed || silent);
  const retrySong = () => {
    void activatePlayer(); // inside the click: lets a tab play whose autoplay was blocked
    setSilent(false);
    send({ t: 'host:retry' });
  };

  // A new song or phase starts with a clean slate.
  useEffect(() => setSilent(false), [state?.round?.index, state?.phase]);

  const awaitingFirstPhone = !!state?.code && state.phase === 'lobby' && !state.lanReachable && state.players.length === 0;
  useEffect(() => {
    setNoPhones(false);
    if (!awaitingFirstPhone) return;
    const timer = setTimeout(() => setNoPhones(true), NO_PHONE_HELP_MS);
    return () => clearTimeout(timer);
  }, [awaitingFirstPhone]);

  useWakeLock(!!state?.code);
  // The final scores have no key: Play again would clear them, and a remote gets pressed by accident.
  const mainAction = !state?.code
    ? null
    : state.phase === 'lobby' && lobby?.ready
      ? () => send({ t: 'host:start' })
      : state.phase === 'playing'
        ? songFailed
          ? retrySong
          : () => send({ t: 'host:skip' })
        : state.phase === 'reveal' && revealed
          ? () => send({ t: 'host:next' })
          : null;
  useMainKey(mainAction, state?.phase);

  const errorBanner = (
    <>
      {loginEnded && (
        <ErrorBanner action={RECONNECT} onDismiss={() => setLoginEnded(null)}>
          {loginEnded}
        </ErrorBanner>
      )}
      {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
    </>
  );

  if (!status)
    return (
      <main className="host status-line pulsing" data-glow="working">
        Loading
      </main>
    );

  if (!status.authed && !status.configured) {
    return (
      <main className="host host-auth" data-glow="ready">
        <Brand />
        <SetupCard redirectUri={status.redirectUri} />
        {errorBanner}
      </main>
    );
  }

  if (!status.authed) {
    return (
      <main className="host host-auth" data-glow="ready">
        <Brand />
        <p>Connect the host&apos;s Spotify Premium account to start a game.</p>
        <a className="button primary" href="/auth/login">
          Connect Spotify
        </a>
        {errorBanner}
      </main>
    );
  }

  if (!state) {
    return (
      <main className="host status-line pulsing" data-glow={stalled ? 'ready' : 'working'}>
        Connecting
        {errorBanner}
        {stalled && <ErrorBanner>Can&apos;t reach the game server — is it still running?</ErrorBanner>}
      </main>
    );
  }

  // The song's own screen, from the first note to the answer: one section, so the cover, the title and the
  // round counter stay where they are and only the headline changes.
  const stage = state.phase === 'playing' ? state.round : state.phase === 'reveal' ? reveal : null;
  const answer = state.phase === 'reveal' ? reveal : null;
  const submitter = state.players.find((p) => p.id === answer?.submitterId);

  // The light of the window (styles.css): Working while a room is made and while a song or its answer runs,
  // Rest while the lobby waits for players, Ready when a button waits for the host.
  const glow = !state.code
    ? creating ? 'working' : 'ready'
    : state.phase === 'lobby'
      ? lobby?.ready ? 'ready' : 'rest'
      : (state.phase === 'playing' && !songFailed) || (state.phase === 'reveal' && !revealed) ? 'working' : 'ready';

  return (
    <main className="host" data-glow={glow}>
      <Announcer text={hostAnnouncement(state, reveal, revealed, standingsShown)} />
      {errorBanner}

      {!state.code && (
        <section className="host-create">
          <Brand />
          <p data-phase-heading tabIndex={-1}>
            Signed in as {status.user}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (creating) return; // one room per click, however fast the clicking
              setError(null);
              setCreating(true);
              send({ t: 'host:createRoom', songsPerPlayer, mode, autoNext, answerSeconds, theme });
            }}
          >
            <fieldset>
              <legend>Where do the songs come from?</legend>
              <div className="mode-cards">
                {MODES.map((m) => (
                  <label key={m.mode} className="choice mode-card">
                    <input type="radio" name="mode" checked={mode === m.mode} onChange={() => setMode(m.mode)} />
                    <span className="mode-name">{m.name}</span>
                    <span className="mode-fact">{m.fact}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Songs per player</legend>
              <div className="song-counts">
                {[1, 2, 3, 4, 5].map((n) => (
                  <label key={n} className="choice song-count">
                    <input type="radio" name="songs" checked={songsPerPlayer === n} onChange={() => setSongsPerPlayer(n)} />
                    <span className="num">{n}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {/* In the other mode Spotify picks the songs, so nobody could follow a theme. */}
            {mode === 'manual' && <ThemeField theme={theme} onChange={setTheme} />}
            <AnswerTimeField seconds={answerSeconds} onChange={setAnswerSeconds} />
            <label className="auto-next">
              <input type="checkbox" checked={autoNext} onChange={(e) => setAutoNext(e.target.checked)} />
              Play the next song automatically after {AUTO_NEXT_MS / 1000} seconds
            </label>
            <button className={creating ? 'primary vdw-working' : 'primary'} disabled={creating}>
              Create room
            </button>
          </form>
        </section>
      )}

      {state.code && state.phase === 'lobby' && lobby && (
        <section className="host-lobby">
          <HostBar />
          <div className="lobby-columns">
            <div className="invite card-enter">
              <h2 className="invite-title" data-phase-heading tabIndex={-1}>
                Join the game
              </h2>
              <p className="room-code-card">
                Room code <span className="room-code">{state.code}</span>
              </p>
              {state.theme && (
                <p className="theme-line">
                  Theme <strong>{state.theme}</strong>
                </p>
              )}
              <div className="invite-how">
                {qrSrc && <img className="qr" src={qrSrc} alt={`QR code to join room ${state.code}`} />}
                <ol className="invite-steps">
                  <li>Connect your phone to the same WiFi as this computer</li>
                  <li>
                    Scan the QR code, or open <strong>{state.lanUrl}</strong> and enter the room code
                  </li>
                  <li>
                    Choose a name and a colour, then{' '}
                    {state.mode === 'top-tracks' ? 'connect your Spotify' : state.songsPerPlayer === 1 ? 'add 1 song' : `add ${state.songsPerPlayer} songs`}:
                    the others guess who added what{state.answerSeconds > 0 && ` within ${state.answerSeconds} seconds`}
                  </li>
                </ol>
              </div>
            </div>
            <div className="lobby-side">
              {noPhones && awaitingFirstPhone && <NetworkHelp />}
              <ul className="seats">
                {state.players.map((p) => (
                  <LobbyTile
                    key={p.id}
                    player={p}
                    songsPerPlayer={state.songsPerPlayer}
                    onRemove={() => send({ t: 'host:remove', playerId: p.id })}
                  />
                ))}
                {Array.from({ length: Math.max(0, MAX_PLAYERS - state.players.length) }, (_, i) => (
                  <li key={`free-${i}`} className="seat free" aria-hidden="true">
                    Free seat
                  </li>
                ))}
              </ul>
              {state.mode === 'top-tracks' && (
                <p className="status-line">Players may show as offline for a moment while they connect Spotify.</p>
              )}
              {state.players.length > 0 && (
                <LeaderPicker players={state.players} leaderId={state.leaderId} onPick={(playerId) => send({ t: 'host:setLeader', playerId })} />
              )}
              <p className={lobby.ready ? 'lobby-status ready' : 'lobby-status status-line pulsing'} role="status">
                {lobby.ready && <Check className="icon" aria-hidden="true" />} {lobby.text}
              </p>
              <button className="primary" disabled={!lobby.ready} onClick={() => send({ t: 'host:start' })}>
                Start game
              </button>
            </div>
          </div>
        </section>
      )}

      {stage && (
        <section className="host-stage card-enter">
          <HostBar>
            {answerIn !== null && (
              <p className="time-left">
                <Timer className="icon" aria-label="Time left" /> <span className="num">{answerIn} s</span>
              </p>
            )}
            <p className="round-counter">
              Round <span className="num">{stage.index + 1}</span> of <span className="num">{stage.total}</span>
            </p>
          </HostBar>
          <div className="stage">
            {stage.track.albumArt ? (
              <img className="album-art" src={stage.track.albumArt} alt="" />
            ) : (
              <div className="album-art" aria-hidden="true" />
            )}
            <div className="stage-info">
              <div className="stage-headline">
                {!answer && (
                  <p className="host-question">
                    Who added <span className="accent">this song</span>?
                  </p>
                )}
                {answer && !revealed && <p className="host-question suspense">It was added by</p>}
                {answer && revealed && (
                  <div className="answer-card" data-colour={submitter?.colour}>
                    <p className="answer-label">Added by</p>
                    <p className="answer-name" data-long={(submitter && submitter.name.length > 16) || undefined}>
                      <Swatch name={submitter?.name ?? '?'} /> {submitter?.name}
                    </p>
                  </div>
                )}
              </div>
              <h2 data-phase-heading tabIndex={-1}>
                {stage.track.name}
              </h2>
              <p className="stage-artists">{stage.track.artists}</p>
              <div className="stage-meta">
                {state.round && !answer && (
                  <>
                    {songFailed ? (
                      <ErrorBanner>
                        Spotify could not start this song.{' '}
                        <button type="button" onClick={retrySong}>
                          Try again
                        </button>
                      </ErrorBanner>
                    ) : (
                      <SongProgress key={state.round.index} />
                    )}
                    <VoteDots voted={state.round.votedCount} expected={state.round.expectedVoters} />
                  </>
                )}
                {answer && <EndReason reason={answer.endReason} />}
                {answer && revealed && <GuessGroups reveal={answer} players={state.players} />}
              </div>
            </div>
          </div>
          <ScoreTiles players={state.players} reveal={answer} revealed={revealed} />
          <div className="host-actions">
            {!answer && (
              <button key="reveal" onClick={() => send({ t: 'host:skip' })}>
                Reveal the answer
              </button>
            )}
            {answer && (
              <button key="next" className="primary" disabled={!revealed} onClick={() => send({ t: 'host:next' })}>
                {answer.isLastRound ? 'See final scores' : 'Play next song'}
              </button>
            )}
            {answer && revealed && nextIn !== null && (
              <>
                <p className="status-line">
                  Next song in <span className="num">{nextIn} s</span>
                </p>
                <button key="hold" onClick={() => send({ t: 'host:hold' })}>
                  <Pause className="icon" aria-hidden="true" /> Pause
                </button>
              </>
            )}
            {answer && revealed && state.autoNext && state.nextSongInMs === null && !answer.isLastRound && (
              <p className="status-line">Paused, the next song waits for you</p>
            )}
            {stage.index + 1 < stage.total && (
              <ConfirmButton
                question={
                  answer
                    ? 'End the game now? The songs that did not play yet are dropped, and the final scores follow.'
                    : 'End the game with this song? The answer shows now, the other songs are dropped, and the final scores follow.'
                }
                safe="Keep playing"
                confirm="End game"
                onConfirm={() => send({ t: 'host:endGame' })}
              >
                End game
              </ConfirmButton>
            )}
          </div>
        </section>
      )}

      {state.phase === 'finished' && (
        <section className="host-finished">
          <HostBar />
          <h1 data-phase-heading tabIndex={-1}>
            Final Scores
          </h1>
          <Finale players={state.players} recap={state.recap} />
          <div className="host-actions">
            <button className="primary" onClick={() => send({ t: 'host:playAgain' })}>
              Play again
            </button>
            {state.recap && (
              <CopyButton
                text={resultsText(state.players, state.recap)}
                label="Copy results"
                done="Results copied"
                onFail={() => setError('The results could not be copied. Click the page once, then try again.')}
              />
            )}
            <ConfirmButton
              question="Open a new room? Everyone leaves this one and joins again with a new code. These results disappear."
              safe="Stay here"
              confirm="New room"
              onConfirm={() => send({ t: 'host:newRoom' })}
            >
              New room
            </ConfirmButton>
          </div>
          {state.recap && <Setlist players={state.players} recap={state.recap} />}
        </section>
      )}
    </main>
  );
}
