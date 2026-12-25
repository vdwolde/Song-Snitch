// A short cross-fade when the game moves to its next phase (lobby, playing, reveal, finished), through the
// View Transitions API. Where the API is missing, or the player asked for less motion, the update just runs.
import { flushSync } from 'react-dom';

type ViewTransitionDocument = Document & { startViewTransition?: (update: () => Promise<void>) => { ready: Promise<void> } };

// The update that waits for the browser to take its picture of the old screen. A newer state replaces it: run
// after that one, it would put the old state back.
let waiting: (() => void) | null = null;

function withViewTransition(update: () => void): void {
  const doc = document as ViewTransitionDocument;
  if (!doc.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  waiting = update;
  const fade = doc.startViewTransition(async () => {
    const latest = waiting;
    waiting = null;
    if (latest) flushSync(latest);
  });
  // The browser skips the fade when the next phase comes within it, or when the tab is hidden. The update still
  // runs, so a skip is no error; a fault inside the update still reaches the console.
  fade.ready.catch(() => {});
}

// Applies a new state message, with the cross-fade only when its phase differs from the last one seen.
// The first message after a load never fades: there is nothing on screen to fade from.
export function applyPhase(lastPhase: { current: string | null }, phase: string, update: () => void): void {
  const changed = lastPhase.current !== null && lastPhase.current !== phase;
  lastPhase.current = phase;
  if (changed) withViewTransition(update);
  else if (waiting) waiting = update;
  else update();
}
