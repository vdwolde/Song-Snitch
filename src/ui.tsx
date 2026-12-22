import type { ReactNode } from 'react';
import { CircleAlert, Trophy, X } from 'lucide-react';
import type { PlayerView } from '../shared/types';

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

/** The final standings, best score first; every top score wins (a tie is a tie). Each row's colour comes from its `data-colour`, as for `Swatch`. */
export function Leaderboard({ players }: { players: PlayerView[] }) {
  const top = Math.max(...players.map((p) => p.score));
  return (
    <ol className="leaderboard">
      {[...players]
        .sort((a, b) => b.score - a.score)
        .map((p) => (
          <li key={p.id} data-colour={p.colour} className={p.score === top ? 'winner' : undefined}>
            {p.score === top && <Trophy className="trophy icon" aria-label="Winner" />}
            <Swatch name={p.name} /> {p.name} <span className="num">{p.score}</span>
          </li>
        ))}
    </ol>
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

/** Danger status: icon plus words, never colour alone. A close button shows when `onDismiss` is given. */
export function ErrorBanner({ children, onDismiss }: { children: ReactNode; onDismiss?: () => void }) {
  return (
    <p className="error" role="alert">
      <CircleAlert className="icon" aria-hidden="true" />
      <span>{children}</span>
      {onDismiss && (
        <button type="button" className="error-close" aria-label="Dismiss" onClick={onDismiss}>
          <X className="icon" aria-hidden="true" />
        </button>
      )}
    </p>
  );
}
