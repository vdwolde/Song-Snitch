// What makes the host screen work on a TV: the screen stays awake, it can fill the display, and a presentation
// remote (or one key) runs the game.
import { useEffect, useRef, useState } from 'react';
import { Maximize, Minimize } from 'lucide-react';

/** Keeps the display on while `active`. The browser drops the lock whenever the tab is hidden, so it is asked for again. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return; // no support: the display follows the computer's own settings
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const request = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (done) void next.release();
        else lock = next;
      } catch {
        // Refused, for example by a battery saver: the game works without it.
      }
    };
    void request();
    document.addEventListener('visibilitychange', request);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', request);
      void lock?.release();
    };
  }, [active]);
}

const MAIN_KEYS = ['Enter', ' ', 'ArrowRight', 'PageDown']; // the last two are what a presentation remote sends
// A press meant for the phase that just ended must not act on the next one: the song can end, or start, under the finger.
const SETTLE_MS = 800;

/** Runs the phase's main action on one key press. A focused control or an open dialog keeps its own keys. */
export function useMainKey(action: (() => void) | null, phase: string | undefined): void {
  const latest = useRef(action);
  latest.current = action;
  const phaseSince = useRef(0);
  useEffect(() => {
    phaseSince.current = performance.now();
  }, [phase]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!latest.current || !MAIN_KEYS.includes(e.key)) return;
      if (e.repeat || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest('a, button, input, select, textarea, summary')) return;
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault(); // Space and Page Down scroll
      if (performance.now() - phaseSince.current >= SETTLE_MS) latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function FullScreenButton() {
  const [full, setFull] = useState(() => document.fullscreenElement !== null);
  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  if (!document.fullscreenEnabled) return null;
  const Icon = full ? Minimize : Maximize;
  return (
    <button
      type="button"
      onClick={(e) => {
        // A mouse click leaves the focus here, and a focused button keeps the remote's keys for itself.
        if (e.detail > 0) e.currentTarget.blur();
        void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
      }}
    >
      <Icon className="icon" aria-hidden="true" /> {full ? 'Exit full screen' : 'Full screen'}
    </button>
  );
}
