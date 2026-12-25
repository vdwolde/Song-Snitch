// The end of the evening: the recap the server builds, and the texts both screens make from the standings.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRecap } from './recap';
import { finaleStep, lobbyStatus, nameList, placeText, resultsText, standings } from '../src/standings';
import type { PlayerView } from '../shared/types';

const COLOURS = ['pink', 'amber', 'lime', 'sky'] as const;
const people = (scores: Record<string, number>): PlayerView[] =>
  Object.entries(scores).map(([name, score], i) => ({ id: name.toLowerCase(), name, colour: COLOURS[i], connected: true, score, submittedCount: 1 }));

// One played round: who added the song, and "voter>guess" for each vote.
const round = (id: string, submitterId: string, ...votes: string[]) => ({
  track: { id: 'told-by-the-phone', uri: `spotify:track:${id}`, name: `Song ${id}`, artists: 'Artist', albumArt: null, durationMs: 5000 },
  submitterId,
  votes: new Map(votes.map((v) => v.split('>') as [string, string])),
});

test('the recap: links from the uri that played, and the four awards by their formulas', () => {
  const recap = buildRecap([
    round('1', 'ann', 'ben>ann', 'cat>ann'),
    round('2', 'ben', 'ann>cat', 'cat>ann'),
    round('3', 'cat', 'ann>cat', 'ben>ann'),
  ]);
  assert.deepEqual(recap.songs[1], { name: 'Song 2', artists: 'Artist', url: 'https://open.spotify.com/track/2', addedById: 'ben', correct: 0, votes: 2 });
  assert.deepEqual(recap.awards.map((a) => [a.title, a.playerIds]), [
    ['Open Book', ['ann']], // 2 of 2
    ['Poker Face', ['ben']], // 0 of 2
    ['Prime Suspect', ['ann']], // blamed twice, Cat once
    ['The Song Nobody Got', ['ben']],
  ]);
  assert.match(recap.awards[2].detail, /2 times/);

  const titles = (...rounds: ReturnType<typeof round>[]) => buildRecap(rounds).awards.map((a) => a.title);
  assert.deepEqual(titles(round('1', 'ann'), round('2', 'ben')), [], 'an award without a single vote');
  assert.deepEqual(titles(round('1', 'ann', 'ben>ann'), round('2', 'ben', 'ann>ben')), ['Open Book'], 'one share for all has no Poker Face');
  assert.deepEqual(buildRecap([round('1', 'ann', 'ben>ann'), round('2', 'ben', 'ann>ben')]).awards[0].playerIds, ['ann', 'ben'], 'a tie names one player');
});

test('places: a tie shares its place, and the winners appear last and together', () => {
  const four = people({ Ann: 1, Ben: 3, Cat: 3, Dee: 0 });
  assert.deepEqual(standings(four).map((s) => [s.player.name, s.place]), [['Ben', 1], ['Cat', 1], ['Ann', 3], ['Dee', 4]]);
  assert.deepEqual(standings(four).map((s, i) => finaleStep(four, s.place, i)), [2, 2, 1, 0]);
  assert.deepEqual(['ben', 'ann', 'dee', 'ghost'].map((id) => placeText(four, id)), ['You share the win', 'You came 3rd of 4', 'You came 4th of 4', '']);
  assert.equal(placeText(people({ Ann: 2, Ben: 1 }), 'ann'), 'You won');
  assert.equal(placeText(people({ Ann: 0, Ben: 0 }), 'ann'), 'You share the win');
});

test('the lobby says what it waits for, and is ready only when the server accepts a start', () => {
  const at = (songs: number[], needsDevice = false) =>
    lobbyStatus({ players: people({ Ann: 0, Ben: 0, Cat: 0, Dee: 0 }).slice(0, songs.length).map((p, i) => ({ ...p, submittedCount: songs[i] })), songsPerPlayer: 2, needsDevice });
  assert.match(at([]).text, /players to join/);
  assert.match(at([2]).text, /at least 2/);
  assert.equal(at([2, 1, 0]).text, 'Waiting for songs from Ben and Cat');
  assert.equal(at([0, 0, 0, 0]).text, 'Waiting for songs from Ann, Ben and 2 more');
  assert.match(at([2, 2], true).text, /Spotify/);
  assert.deepEqual([[], [2], [2, 1], [2, 2]].map((s) => at(s).ready), [false, false, false, true]);
  assert.equal(at([2, 2], true).ready, false);
});

test('Copy results holds the scores, the awards and every song with its link', () => {
  const recap = buildRecap([round('1', 'ann', 'ben>ann')]);
  assert.equal(
    resultsText(people({ Ann: 0, Ben: 1 }), recap),
    [
      'Song Snitch: Final Scores',
      '1. Ben: 1',
      '2. Ann: 0',
      '',
      'Awards',
      'Open Book: Ann. 100% of the guesses on their songs were right',
      '',
      'Songs',
      '1. Song 1, by Artist. Added by Ann, 1 of 1 got it. https://open.spotify.com/track/1',
    ].join('\n'),
  );
  assert.equal(nameList(['A', 'B', 'C', 'D'], Infinity), 'A, B, C and D');
});
