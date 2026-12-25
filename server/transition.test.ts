// The cross-fade between phases: a state that arrives while the browser still prepares the fade must win.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPhase } from '../src/transition';

test('a newer state is never put back by the cross-fade of an older one', async (t) => {
  const callbacks: (() => Promise<void>)[] = [];
  Object.assign(globalThis, {
    window: { matchMedia: () => ({ matches: false }) },
    // A skipped fade rejects `ready`: unhandled, it would fail this test.
    document: {
      startViewTransition: (update: () => Promise<void>) => {
        callbacks.push(update);
        return { ready: Promise.reject(new Error('Transition was skipped')) };
      },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  const last = { current: null as string | null };
  let shown = '';
  const receive = (phase: string, state: string) => applyPhase(last, phase, () => (shown = state));

  receive('lobby', 'lobby');
  assert.equal(shown, 'lobby', 'the first state shows at once');
  receive('playing', 'song waits');
  receive('playing', 'song plays');
  await callbacks[0]();
  assert.equal(shown, 'song plays');
  receive('playing', 'one vote');
  assert.equal(shown, 'one vote', 'after the fade a state shows at once again');
  receive('reveal', 'reveal');
  receive('finished', 'finished');
  await callbacks[1]();
  await callbacks[2]();
  assert.equal(shown, 'finished', 'two phases in one fade');
});