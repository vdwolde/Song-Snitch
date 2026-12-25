import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, CircleAlert, Copy, Trophy, X } from 'lucide-react';
import type { PlayerView, Reveal, RoundEndReason } from '../shared/types';
import { FINALE_STEP_MS, finaleStep, lastStep, standings } from './standings';

/**
 * False while the room waits for the answer, true once it may show. The server sends the same wait to every
 * screen, so the TV and the phones show the name at the same moment.
 */
export function useRevealed(reveal: Reveal | null): boolean {
  const [shown, setShown] = useState<Reveal | null>(null);
  useEffect(() => {
    if (!reveal) return;
    const timer = setTimeout(() => setShown(reveal), reveal.revealInMs);
    return () => clearTimeout(timer);
  }, [reveal]);
  return reveal !== null && (shown === reveal || reveal.revealInMs === 0);
}

/** Counts a time the server sent down in whole seconds. Every new `message` brings a fresh time, so the count restarts from it. */
export function useSecondsLeft(ms: number | null, message: unknown): number | null {
  const seconds = ms === null ? null : Math.ceil(ms / 1000);
  const [left, setLeft] = useState(seconds); // whole seconds, so a tick that changes nothing renders nothing
  useEffect(() => {
    setLeft(seconds);
    if (ms === null) return;
    const end = performance.now() + ms;
    const tick = setInterval(() => setLeft(Math.ceil(Math.max(0, end - performance.now()) / 1000)), 250);
    return () => clearInterval(tick);
  }, [ms, message]);
  return ms === null ? null : left;
}

/**
 * True once the last step of the final standings, the winner, is on screen. `players` is null before the final
 * scores. A screen reader hears the result only then.
 */
export function useStandingsShown(players: PlayerView[] | null): boolean {
  const steps = players && lastStep(players);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(false);
    if (steps === null) return;
    const timer = setTimeout(() => setShown(true), steps * FINALE_STEP_MS);
    return () => clearTimeout(timer);
  }, [steps]);
  return steps !== null && shown;
}

const END_REASONS: Record<RoundEndReason, string> = {
  'all-voted': 'Everyone has voted',
  'track-ended': 'The song ended',
  skipped: 'This round was ended early',
  'time-up': 'Time is up',
};

/** Why the round is over: a round that stops in the middle of a song looks like a fault without it. */
export function EndReason({ reason }: { reason: RoundEndReason }) {
  return <p className="status-line end-reason">{END_REASONS[reason]}</p>;
}

/** Speaks one sentence per moment of the game to a screen reader. It stays mounted: a live region that arrives with its text is often not read. */
export function Announcer({ text }: { text: string }) {
  return (
    <p className="visually-hidden" role="status">
      {text}
    </p>
  );
}

/**
 * Moves the focus to the new screen's heading (`data-phase-heading`, `tabIndex={-1}`) when `screen` changes: the
 * button that had it is gone. An effect, because the new screen is not in the page yet when the message arrives.
 * `null` means nothing is on screen yet, so the first screen takes no focus.
 */
export function useScreenFocus(screen: string | null): void {
  const last = useRef(screen);
  useEffect(() => {
    const from = last.current;
    last.current = screen;
    if (from !== null && from !== screen) document.querySelector<HTMLElement>('[data-phase-heading]')?.focus();
  }, [screen]);
}

/** The mark beside the app name (Brand Guide: never below 24 px). */
export function Brand() {
  return (
    <div className="brand">
      <img className="brand-mark" src="/icons/mark.svg" width={40} height={40} alt="" />
      <h1 className="brand-title">Song Snitch</h1>
    </div>
  );
}

/**
 * A player's colour tile (set by the parent's `data-colour`) with their initial, so a colour
 * is never the only cue: the tile carries a letter and the name always sits beside it.
 */
export function Swatch({ name }: { name: string }) {
  return (
    <span className="swatch" aria-hidden="true">
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

/** The reveal's answer line: who added the song. */
export function AddedBy({ player }: { player?: PlayerView }) {
  return (
    <p className="reveal-answer">
      Added by{' '}
      <span className="reveal-who" data-colour={player?.colour}>
        <Swatch name={player?.name ?? '?'} />{' '}
        <strong>{player?.name}</strong>
      </span>
    </p>
  );
}

/**
 * The final standings, best score first; every top score wins (a tie is a tie). Each row's colour comes from its
 * `data-colour`, as for `Swatch`. The rows appear from the last place up (`--step`, styles.css), on the TV and the
 * phones alike, so no phone gives the winner away. `youId` marks the phone's own player.
 */
export function Leaderboard({ players, youId }: { players: PlayerView[]; youId?: string }) {
  return (
    <ol className="leaderboard">
      {standings(players).map(({ player: p, place }, i) => (
        <li
          key={p.id}
          data-colour={p.colour}
          className={place === 1 ? 'winner' : undefined}
          style={{ '--step': finaleStep(players, place, i) } as CSSProperties}
        >
          {place === 1 && <Trophy className="trophy icon" aria-label="Winner" />}
          <Swatch name={p.name} /> <span>{p.name}</span>
          {p.id === youId && <span className="you-tag">You</span>}
          <span className="num">{p.score}</span>
        </li>
      ))}
    </ol>
  );
}

/** Copies `text` and says so for 3 seconds. Without `onFail` a refused copy changes nothing: the text beside the button can be selected by hand. */
export function CopyButton(props: { text: string; label: string; done: string; ariaLabel?: string; onFail?: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  const Icon = copied ? Check : Copy;
  return (
    <button type="button" aria-label={props.ariaLabel} onClick={() => navigator.clipboard.writeText(props.text).then(() => setCopied(true), props.onFail ?? (() => {}))}>
      <Icon className="icon" aria-hidden="true" /> {copied ? props.done : props.label}
    </button>
  );
}

/** Placeholder rows while a list loads. They only fade in after 300 ms (styles.css), so a fast answer shows none. */
export function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <div className="skeleton-rows" aria-busy="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton-row" />
      ))}
    </div>
  );
}

/** Danger status: icon plus words, never colour alone. `action` is the link that repairs it; a close button shows when `onDismiss` is given. */
export function ErrorBanner({ children, action, onDismiss }: { children: ReactNode; action?: { label: string; href: string }; onDismiss?: () => void }) {
  return (
    <p className="error" role="alert">
      <CircleAlert className="icon" aria-hidden="true" />
      <span>
        {children}
        {action && (
          <>
            {' '}
            <a href={action.href}>{action.label}</a>
          </>
        )}
      </span>
      {onDismiss && (
        <button type="button" className="error-close" aria-label="Dismiss" onClick={onDismiss}>
          <X className="icon" aria-hidden="true" />
        </button>
      )}
    </p>
  );
}
