import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, Music, Timer, X } from 'lucide-react';
import {
  PLAYER_COLOURS,
  type ClientMsg,
  type PlayerColour,
  type PlayerState,
  type Reveal,
  type ServerMsg,
  type TrackInfo,
} from '../shared/types';
import { useRoom } from './net';
import {
  AddedBy,
  Announcer,
  Brand,
  EndReason,
  ErrorBanner,
  Leaderboard,
  SkeletonRows,
  Swatch,
  useRevealed,
  useScreenFocus,
  useSecondsLeft,
  useStandingsShown,
} from './ui';
import { allSetText, lobbyTask, phoneAnnouncement, yourGuessText } from './phase-text';
import { lastStep, lobbyStatus, placeText } from './standings';
import { applyPhase } from './transition';
import { completeImport, hasAuthReturn, rememberSubmitted, startImport } from './spotify-top-tracks';

interface StoredIdentity {
  code: string;
  token: string;
}

// sessionStorage, not localStorage: it survives a reload (the reconnect case) but is
// per-tab, which is what makes several browser tabs behave as independent players.
const STORAGE_KEY = 'songsnitch-player';

// The reveal's result line: icon and words per outcome.
const RESULTS = { own: [Music, 'It was your song'], yes: [Check, 'You got it, +1'], no: [X, 'Not this time'] } as const;

function loadIdentity(): StoredIdentity | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredIdentity) : null;
  } catch {
    return null;
  }
}

function saveIdentity(identity: StoredIdentity | null): void {
  try {
    if (identity) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // sessionStorage unavailable (private browsing) — the player just re-joins after a reload
  }
}

// The room code from the QR link (/?code=ABCD), so a guest who scanned it only types a name.
function codeFromLink(): string {
  const code = new URLSearchParams(location.search).get('code')?.toUpperCase() ?? '';
  return /^[A-Z]{4}$/.test(code) ? code : '';
}

const colourName = (c: PlayerColour) => c[0].toUpperCase() + c.slice(1);

function SongText({ track }: { track: { name: string; artists: string } }) {
  return (
    <span className="song">
      <span className="song-name">{track.name}</span>
      <span className="song-artists">{track.artists}</span>
    </span>
  );
}

// The game leader's buttons follow each other in one place, so a double tap must not press the next one too.
const SETTLE_MS = 800;

/** A game leader's button. Give it a `key` per phase: it then wakes up a moment after it appears. */
function LeaderButton({ ready, primary, onPress, children }: { ready: boolean; primary: boolean; onPress: () => void; children: string }) {
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setAwake(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <button type="button" className={primary ? 'leader-button primary' : 'leader-button'} disabled={!ready || !awake} onClick={onPress}>
      {children}
    </button>
  );
}

export function PlayerApp() {
  const [identity, setIdentity] = useState<StoredIdentity | null>(() => loadIdentity());
  const [state, setState] = useState<PlayerState | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [joinCode, setJoinCode] = useState(codeFromLink);
  const [joinName, setJoinName] = useState('');
  const [joinColour, setJoinColour] = useState<PlayerColour | null>(null); // null until the player picks one
  const [roomColours, setRoomColours] = useState<{ code: string; taken: PlayerColour[] } | null>(null);
  const [joining, setJoining] = useState(false);

  // Optimistic overlays: a tap shows its result at once, the server's next player:state confirms it, and an
  // 'error' message or a new connection throws the overlay away (a refused vote or a duplicate song just disappears).
  const [pendingAdds, setPendingAdds] = useState<TrackInfo[]>([]);
  const [pendingRemoves, setPendingRemoves] = useState<string[]>([]);
  const [pendingVote, setPendingVote] = useState<{ roundIndex: number; guessId: string } | null>(null);
  const phaseRef = useRef<string | null>(null);

  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ query: string; tracks: TrackInfo[] | null } | null>(null); // tracks null: it failed
  const [searching, setSearching] = useState(false);
  const [searchTry, setSearchTry] = useState(0); // "Try again" runs the same search once more

  // top-tracks mode: the phone's own Spotify import (src/spotify-top-tracks.ts) — see
  // .claude/DECISIONS.md ADR-004.
  const [autoCandidates, setAutoCandidates] = useState<TrackInfo[] | null>(null);
  const [autoImporting, setAutoImporting] = useState(false);
  const [autoSubmitted, setAutoSubmitted] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [spotifyUserId, setSpotifyUserId] = useState<string | null>(null);
  const [remembered, setRemembered] = useState(false);
  const revealed = useRevealed(reveal);
  const secondsLeft = useSecondsLeft(state?.round?.remainingMs ?? null, state);
  const standingsShown = useStandingsShown(state?.phase === 'finished' ? state.players : null);
  // The reveal's screen waits for its own message, which comes just after the state.
  useScreenFocus(!identity || !state ? 'join' : state.phase === 'reveal' && !reveal ? 'waiting' : state.phase);

  // A new lobby starts empty: the seat is gone (a closed room, or the host removed this player), or the same
  // room plays another game.
  function resetLobby(): void {
    setPendingAdds([]);
    setPendingRemoves([]);
    setQuery('');
    setAutoCandidates(null);
    setAutoSubmitted(false);
    setAutoError(null);
    setSpotifyUserId(null);
    setRemembered(false);
  }

  // Everything a tap showed before the server confirmed it.
  function dropUnconfirmed(): void {
    setJoining(false);
    setPendingAdds([]);
    setPendingRemoves([]);
    setPendingVote(null);
  }

  const onMessage = useCallback(
    (msg: ServerMsg) => {
      switch (msg.t) {
        case 'player:identity': {
          const next = { code: joinCode.toUpperCase(), token: msg.token };
          setError(null);
          saveIdentity(next);
          setIdentity(next);
          break;
        }
        case 'player:state': {
          // An error belongs to the phase it came in: a late vote's refusal arrives after the new state.
          if (phaseRef.current !== null && phaseRef.current !== msg.phase) setError(null);
          if (msg.phase === 'lobby' && phaseRef.current !== null && phaseRef.current !== 'lobby') resetLobby();
          applyPhase(phaseRef, msg.phase, () => {
            setState(msg);
            if (msg.phase !== 'reveal') setReveal(null);
          });
          break;
        }
        case 'reveal':
          setReveal(msg);
          break;
        case 'room:colours':
          setRoomColours({ code: msg.code, taken: msg.taken });
          break;
        case 'error':
          setError(msg.message);
          dropUnconfirmed();
          if (msg.code === 'bad-room') {
            saveIdentity(null);
            setIdentity(null);
            setState(null);
            resetLobby();
          }
          break;
      }
    },
    [joinCode],
  );

  const onOpen = useCallback(
    (send: (msg: ClientMsg) => void) => {
      dropUnconfirmed(); // a tap while the connection was down never arrived: the state that follows is the truth
      if (identity) send({ t: 'player:rejoin', code: identity.code, token: identity.token });
      else if (joinCode.length === 4) send({ t: 'player:peek', code: joinCode });
    },
    [identity, joinCode],
  );
  const { send, stalled } = useRoom(onMessage, onOpen);

  // Asks which colours are taken as soon as the code is complete; the server then keeps this phone up to date.
  useEffect(() => {
    if (!identity && joinCode.length === 4) send({ t: 'player:peek', code: joinCode });
  }, [identity, joinCode]);

  useEffect(() => {
    if (stalled) setJoining(false); // no answer is coming: let the player try again
  }, [stalled]);

  // Drop an overlay once the server's state shows it (an unchanged list keeps its identity, so this cannot loop).
  useEffect(() => {
    if (!state) return;
    const ids = new Set(state.yourSubmissions.map((t) => t.id));
    setPendingAdds((adds) => (adds.some((t) => ids.has(t.id)) ? adds.filter((t) => !ids.has(t.id)) : adds));
    setPendingRemoves((removes) => (removes.some((id) => !ids.has(id)) ? removes.filter((id) => ids.has(id)) : removes));
    if (state.round?.yourGuessId) setPendingVote(null);
  }, [state]);

  useEffect(() => {
    const q = query.trim();
    if (!identity || !q) {
      setSearch(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const abort = new AbortController(); // a slow answer to an older text must not replace this one's
    const handle = setTimeout(async () => {
      let tracks: TrackInfo[] | null = null;
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&token=${identity.token}`, { signal: abort.signal });
        if (res.ok) tracks = ((await res.json()) as { tracks: TrackInfo[] }).tracks;
      } catch {
        // the server is out of reach: a failed search, never an empty list
      }
      if (abort.signal.aborted) return;
      setSearch({ query: q, tracks });
      setSearching(false);
    }, 300);
    return () => {
      clearTimeout(handle);
      abort.abort();
    };
  }, [query, identity, searchTry]);

  // Runs once per mount: if we've just landed back from the Spotify bounce page, finish
  // the exchange and pull top tracks. completeImport() strips the #code fragment
  // immediately, so a re-render can't accidentally retry a consumed (single-use) code.
  useEffect(() => {
    if (!identity || !hasAuthReturn()) return;
    setAutoImporting(true);
    completeImport()
      .then(({ candidates, spotifyUserId: id }) => {
        setAutoCandidates(candidates);
        setSpotifyUserId(id);
      })
      .catch((e: Error) => setAutoError(e.message))
      .finally(() => setAutoImporting(false));
  }, [identity]);

  // Sends the imported candidates the moment we have both them AND a live, identified
  // connection (a player:state has arrived) — sending earlier risks net.ts silently
  // dropping the message if the socket isn't OPEN yet. autoSubmitted guards against
  // resending on a later, unrelated reconnect.
  useEffect(() => {
    if (!autoCandidates || !state || autoSubmitted) return;
    setAutoSubmitted(true);
    send({ t: 'player:autoSubmit', candidates: autoCandidates });
  }, [autoCandidates, state, autoSubmitted]);

  // Records what actually landed (not what was merely offered) so a future game
  // excludes it — see src/spotify-top-tracks.ts::rememberSubmitted.
  useEffect(() => {
    if (remembered || !spotifyUserId || !state || state.yourSubmissions.length === 0) return;
    setRemembered(true);
    rememberSubmitted(
      spotifyUserId,
      state.yourSubmissions.map((t) => t.id),
    );
  }, [remembered, spotifyUserId, state]);

  if (!identity) {
    const taken = roomColours?.code === joinCode ? roomColours.taken : [];
    // The player's own pick, or the first free colour: also when somebody else joins with that pick first.
    const colour = joinColour && !taken.includes(joinColour) ? joinColour : (PLAYER_COLOURS.find((c) => !taken.includes(c)) ?? PLAYER_COLOURS[0]);
    return (
      <main className="player join" data-glow={joining ? 'working' : 'ready'}>
        <Brand />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (joining) return;
            setError(null);
            setJoining(true);
            send({ t: 'player:join', code: joinCode.toUpperCase(), name: joinName, colour });
          }}
        >
          <label>
            Room code
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              maxLength={4}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              required
            />
          </label>
          <label>
            Your name
            <input
              value={joinName}
              onChange={(e) => setJoinName(e.target.value)}
              maxLength={24}
              autoComplete="nickname"
              autoFocus={joinCode !== ''} // the code came with the QR link, so the name is next
              required
            />
          </label>
          <fieldset className="colour-field">
            <legend>Your colour</legend>
            <div className="colour-grid">
              {PLAYER_COLOURS.map((c, i) => (
                <button
                  type="button"
                  key={c}
                  data-colour={c}
                  className={c === colour ? 'swatch-button selected' : 'swatch-button'}
                  onClick={() => setJoinColour(c)}
                  disabled={taken.includes(c)}
                  aria-label={taken.includes(c) ? `${colourName(c)}, taken` : colourName(c)}
                  aria-pressed={c === colour}
                >
                  {taken.includes(c) ? 'Taken' : c === colour ? <Check className="icon" aria-hidden="true" /> : i + 1}
                </button>
              ))}
            </div>
            <p className="colour-name" role="status">
              {joinColour && joinColour !== colour ? `${colourName(joinColour)} is taken. You have ${colourName(colour)} now.` : colourName(colour)}
            </p>
          </fieldset>
          <button className={joining ? 'primary vdw-working' : 'primary'} type="submit" disabled={joining}>
            Join
          </button>
        </form>
        {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
        {stalled && <ErrorBanner>Can&apos;t reach the game — make sure you&apos;re on the host&apos;s WiFi.</ErrorBanner>}
      </main>
    );
  }

  if (!state) {
    return (
      <main className="player status-line pulsing" data-glow={stalled ? 'ready' : 'working'}>
        Connecting
        {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
        {stalled && <ErrorBanner>Lost the connection — check you&apos;re still on the host&apos;s WiFi.</ErrorBanner>}
      </main>
    );
  }

  // What the player sees: the server's list with their not-yet-confirmed adds and removes applied.
  const submissions = [...state.yourSubmissions.filter((t) => !pendingRemoves.includes(t.id)), ...pendingAdds.filter((t) => !state.yourSubmissions.some((s) => s.id === t.id))];
  const yourGuessId = state.round?.yourGuessId ?? (pendingVote && pendingVote.roundIndex === state.round?.index ? pendingVote.guessId : null);
  const songsComplete = submissions.length >= state.songsPerPlayer;
  // top-tracks mode fell short of songsPerPlayer (a new account, or a heavily-excluded
  // pool) — fall back to the same manual search every other mode uses, rather than
  // leaving the room permanently unable to start.
  const needsManualFallback = state.mode === 'top-tracks' && autoSubmitted && !autoImporting && !songsComplete;

  const submitter = state.players.find((p) => p.id === reveal?.submitterId);
  const result = reveal?.submitterId === state.you.id ? 'own' : reveal?.correctPlayerIds.includes(state.you.id) ? 'yes' : 'no';
  const [ResultIcon, resultText] = RESULTS[result];
  const guessText = reveal && yourGuessText(reveal, state.players, state.you.id);
  const others = state.players.filter((p) => p.id !== state.you.id);
  const isLeader = state.leaderId === state.you.id;
  const lobby = lobbyStatus(state);

  // The light of the window (styles.css): Working while this phone searches or imports and while the answer is
  // held back, Ready when the game waits for this player, else Rest. Waiting for others is not work.
  const busy = state.phase === 'lobby' ? searching || autoImporting : state.phase === 'reveal' && !revealed;
  const yourMove =
    (state.phase === 'lobby' && (!songsComplete || (isLeader && lobby.ready))) ||
    (state.phase === 'playing' && !!state.round && !state.round.isYours && !yourGuessId) ||
    (state.phase === 'reveal' && isLeader);

  return (
    <main className="player" data-colour={state.you.colour} data-glow={busy ? 'working' : yourMove ? 'ready' : 'rest'}>
      <Announcer text={phoneAnnouncement(state, { reveal, revealed, songsComplete, resultText, standingsShown })} />
      {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}

      {state.phase === 'lobby' && (
        <section className="player-lobby card-enter">
          <h1 className="you-line" data-phase-heading tabIndex={-1}>
            <Swatch name={state.you.name} /> {state.you.name}
          </h1>
          {state.theme && (
            <p className="theme-line">
              Theme <strong>{state.theme}</strong>
            </p>
          )}
          <p>{lobbyTask(state)}</p>
          <h2>Your songs</h2>
          <ul className="submissions">
            {submissions.map((t) => (
              <li key={t.id}>
                <SongText track={t} />
                {state.mode !== 'top-tracks' && (
                  <button
                    onClick={() => {
                      setPendingRemoves((r) => [...r, t.id]);
                      send({ t: 'player:unsubmit', trackId: t.id });
                    }}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="status-line">
            <span className="num">
              {submissions.length}/{state.songsPerPlayer}
            </span>{' '}
            songs added
          </p>
          {songsComplete && (
            <p className="all-set">
              <Check className="icon" aria-hidden="true" /> {allSetText(state)}
            </p>
          )}

          {autoError && <ErrorBanner onDismiss={() => setAutoError(null)}>{autoError}</ErrorBanner>}

          {state.mode === 'top-tracks' && !songsComplete && !autoSubmitted && (
            <div className="top-tracks-import">
              {autoImporting ? (
                <>
                  <p className="status-line">Importing your top tracks</p>
                  <SkeletonRows count={3} />
                </>
              ) : (
                <button
                  className="primary"
                  onClick={() => {
                    setAutoError(null);
                    void startImport().catch((e: Error) => setAutoError(e.message));
                  }}
                >
                  Connect Spotify
                </button>
              )}
            </div>
          )}

          {(state.mode === 'manual' ? !songsComplete : needsManualFallback) && (
            <div className="search">
              <div className={searching ? 'search-field vdw-working' : 'search-field'}>
                <input
                  placeholder="Search a song"
                  aria-label="Search a song"
                  autoCorrect="off"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              {searching && <SkeletonRows count={3} />}
              {!searching && search?.tracks === null && (
                <ErrorBanner>
                  Search did not work.{' '}
                  <button type="button" className="try-again" onClick={() => setSearchTry((n) => n + 1)}>
                    Try again
                  </button>
                </ErrorBanner>
              )}
              <div className="search-status" role="status">
                {!searching && search?.tracks?.length === 0 && <p className="status-line">No songs found for ‘{search.query}’</p>}
              </div>
              <ul className="results">
                {(search?.tracks ?? []).map((t) => {
                  const added = submissions.some((s) => s.id === t.id);
                  return (
                    <li key={t.id}>
                      {t.albumArt && <img src={t.albumArt} alt="" />}
                      <SongText track={t} />
                      {/* aria-disabled, not disabled: the button keeps the keyboard focus after the press. */}
                      <button
                        className={added ? 'added' : undefined}
                        aria-disabled={added}
                        onClick={() => {
                          if (added) return;
                          setPendingAdds((a) => [...a, t]);
                          send({ t: 'player:submit', track: t });
                        }}
                      >
                        {added && <Check className="icon" aria-hidden="true" />} {added ? 'Added' : 'Add'}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {isLeader && (
            <div className="leader-panel">
              <p>You are the game leader: start the game and move it on from this phone.</p>
              {!lobby.ready && <p className="status-line pulsing">{lobby.text}</p>}
              <LeaderButton key="start" ready={lobby.ready} primary={lobby.ready} onPress={() => send({ t: 'player:start' })}>
                Start game
              </LeaderButton>
            </div>
          )}
          <h2>Players</h2>
          <ul className="roster">
            {state.players.map((p) => (
              <li key={p.id} data-colour={p.colour}>
                <Swatch name={p.name} /> {p.name} —{' '}
                <span className="num">
                  {p.submittedCount}/{state.songsPerPlayer}
                </span>
                {p.id === state.leaderId && <span className="leader-tag">Game leader</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {state.phase === 'playing' && state.round && (
        <section className="player-playing card-enter">
          <p className="round-line">
            <span>
              Round <span className="num">{state.round.index + 1}</span> of <span className="num">{state.round.total}</span>
            </span>
            {secondsLeft !== null && (
              <span className="time-left">
                <Timer className="icon" aria-label="Time left" /> <span className="num">{secondsLeft} s</span>
              </span>
            )}
          </p>
          <div className="now-playing">
            {state.round.track.albumArt && <img className="album-art" src={state.round.track.albumArt} alt="" />}
            <div>
              <h2 data-phase-heading tabIndex={-1}>
                {state.round.track.name}
              </h2>
              <p>{state.round.track.artists}</p>
            </div>
          </div>
          {state.round.isYours ? (
            <p className="your-turn">This one&apos;s yours, so sit tight.</p>
          ) : (
            <>
              <p className="prompt">Who added this?</p>
              <div className="guess-grid" data-many={others.length > 4 || undefined}>
                {others.map((p) => (
                  <button
                    key={p.id}
                    data-colour={p.colour}
                    className={yourGuessId === p.id ? 'guess selected' : 'guess'}
                    aria-pressed={yourGuessId === p.id}
                    aria-disabled={!!yourGuessId} // not disabled: the chosen button keeps the keyboard focus
                    onClick={() => {
                      if (yourGuessId) return;
                      setPendingVote({ roundIndex: state.round?.index ?? -1, guessId: p.id });
                      send({ t: 'player:vote', guessId: p.id });
                    }}
                  >
                    <Swatch name={p.name} /> <span className="guess-name">{p.name}</span>
                    {yourGuessId === p.id && <Check className="icon" aria-hidden="true" />}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="vote-line">
            {/* Only once the server has the vote: before that it can still come too late. */}
            {state.round.yourGuessId && (
              <p className="answer-locked">
                <Check className="icon" aria-hidden="true" /> Answer locked
              </p>
            )}
            <p className="status-line pulsing">
              <span className="num">
                {state.round.votedCount}/{state.round.expectedVoters}
              </span>{' '}
              voted
            </p>
          </div>
          {isLeader && (
            <LeaderButton key={`reveal-${state.round.index}`} ready primary={false} onPress={() => send({ t: 'player:reveal' })}>
              Reveal the answer
            </LeaderButton>
          )}
        </section>
      )}

      {state.phase === 'reveal' && reveal && (
        <section className="player-reveal">
          <h2 data-phase-heading tabIndex={-1}>
            {reveal.track.name}
          </h2>
          <p>{reveal.track.artists}</p>
          {revealed ? (
            <>
              <div className="reveal-card" data-result={result}>
                <AddedBy player={submitter} />
                <p className={`you-scored ${result}`}>
                  <ResultIcon className="icon" aria-hidden="true" /> {resultText}
                </p>
                {guessText && <p className="your-guess">{guessText}</p>}
              </div>
              <p className="your-score">Your score: <span className="num">{state.you.score}</span></p>
            </>
          ) : (
            <p className="reveal-card suspense">It was added by</p>
          )}
          <EndReason reason={reveal.endReason} />
          {isLeader && (
            <LeaderButton key={`next-${reveal.index}`} ready={revealed} primary onPress={() => send({ t: 'player:next' })}>
              {reveal.isLastRound ? 'See final scores' : 'Play next song'}
            </LeaderButton>
          )}
        </section>
      )}

      {state.phase === 'finished' && (
        <section className="card-enter">
          <h1 data-phase-heading tabIndex={-1}>
            Final Scores
          </h1>
          <Leaderboard players={state.players} youId={state.you.id} />
          <p className="your-place finale" style={{ '--step': lastStep(state.players) } as CSSProperties}>
            {placeText(state.players, state.you.id)}
          </p>
        </section>
      )}
    </main>
  );
}
