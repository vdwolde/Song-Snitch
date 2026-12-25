// A song Spotify does not start. No Spotify login exists here, so every play() call is refused before any request
// leaves the process. Its own file: the device id is module state in game.ts.
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import * as game from './game';

test('a refused song is reported to the host, and Try again asks Spotify once more', async () => {
  game.createRoom(1);
  const code = game.getRoom()!.code;
  for (const [name, colour] of [['Alice', 'pink'], ['Bob', 'amber']] as const) {
    const joined = game.joinRoom(code, name, colour);
    assert.ok(joined.ok);
    const track = { id: name, uri: `spotify:track:${name}`, name, artists: 'Artist', albumArt: null, durationMs: 5000 };
    game.submitTrack(joined.value.playerId, track);
  }
  game.setDeviceReady('device');
  assert.equal(game.startGame().ok, true);
  const failed = () => game.hostState().round?.playbackFailed;
  assert.equal(failed(), false);
  await setImmediate();
  assert.equal(failed(), true);

  game.retryPlayback();
  assert.equal(failed(), false);
  await setImmediate();
  assert.equal(failed(), true);
  assert.equal(game.hostState().phase, 'playing', 'the round stays open');

  game.skipRound();
  game.retryPlayback(); // after the round it does nothing
  assert.equal(game.hostState().phase, 'reveal');
});
