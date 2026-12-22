// Pure picker logic — no Spotify I/O, no game state. Lives under server/ so it matches
// the existing `tsx --test server/*.test.ts` glob without touching package.json (see
// server/game.test.ts, which already imports from ../shared/).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPool, orderByWeightedRandom } from '../shared/top-tracks';
import type { TrackInfo } from '../shared/types';

function track(id: string): TrackInfo {
  return { id, uri: `spotify:track:${id}`, name: `Track ${id}`, artists: 'Artist', albumArt: null, durationMs: 200000 };
}

test('buildPool sums weight across ranges and drops excluded ids from every range', () => {
  // A track in all three ranges sums to more than twice a rank-0 single-range track; one range alone never does.
  const pool = buildPool(
    [
      { range: 'short_term', tracks: [track('signature')] },
      { range: 'medium_term', tracks: [track('signature')] },
      { range: 'long_term', tracks: [track('long-only'), track('signature')] },
    ],
    new Set(),
  );
  const signature = pool.find((c) => c.track.id === 'signature')!;
  const longOnly = pool.find((c) => c.track.id === 'long-only')!;
  assert.ok(signature.weight > 2 * longOnly.weight, `${signature.weight} should exceed twice ${longOnly.weight}`);

  const withoutA = buildPool(
    [
      { range: 'short_term', tracks: [track('a'), track('b')] },
      { range: 'long_term', tracks: [track('a')] },
    ],
    new Set(['a']),
  );
  assert.deepEqual(
    withoutA.map((c) => c.track.id),
    ['b'],
  );
});

test('orderByWeightedRandom draws once per track, sorts by the keys and returns the whole pool', () => {
  const ranked = buildPool([{ range: 'long_term', tracks: [track('rank0'), track('rank1'), track('rank2')] }], new Set());
  const pool = ranked.reverse(); // lightest first, so the input order proves nothing
  const ids = (rng: () => number) => orderByWeightedRandom(pool, rng).map((t) => t.id);
  // 0.5^(1/w) is strictly increasing in w, so a constant draw orders by weight.
  assert.deepEqual(ids(() => 0.5), ['rank0', 'rank1', 'rank2']);
  const draws = [0.9, 0.5, 0.1]; // for rank2, rank1, rank0
  assert.deepEqual(ids(() => draws.shift()!), ['rank2', 'rank1', 'rank0']);
});
