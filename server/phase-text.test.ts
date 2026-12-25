// What the screens say per moment of the game: the lobby's task, the reveal's guesses, the screen reader's sentence.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupGuesses, hostAnnouncement, lobbyTask, phoneAnnouncement, yourGuessText } from '../src/phase-text';
import type { HostState, PlayerState, PlayerView, Reveal } from '../shared/types';

const view = (id: string, name: string, score = 0): PlayerView => ({ id, name, colour: 'pink', connected: true, score, submittedCount: 2 });
const players = [view('a', 'Ann', 1), view('b', 'Ben'), view('c', 'Cat')];
const track = { name: 'Song', artists: 'Artist', albumArt: null };
const reveal: Reveal = {
  index: 0,
  total: 6,
  track,
  submitterId: 'c',
  correctPlayerIds: ['a'],
  guesses: [{ voterId: 'b', guessId: 'a' }, { voterId: 'a', guessId: 'c' }, { voterId: 'd', guessId: 'c' }],
  endReason: 'all-voted',
  scores: [],
  isLastRound: false,
  revealInMs: 0,
};

test('the guesses per picked player, and what one phone says about its own', () => {
  assert.deepEqual(groupGuesses(reveal.guesses), [{ guessId: 'c', voterIds: ['a', 'd'] }, { guessId: 'a', voterIds: ['b'] }]);
  assert.deepEqual(groupGuesses([]), []);
  assert.deepEqual(['a', 'b', 'c'].map((id) => yourGuessText(reveal, players, id)), ['You guessed Cat', 'You guessed Ann', null]);
  assert.equal(yourGuessText({ ...reveal, guesses: [] }, players, 'a'), 'You did not guess');
});

test('the lobby task counts in good English in both modes', () => {
  assert.equal(lobbyTask({ mode: 'manual', songsPerPlayer: 3 }), 'Add 3 songs. The others will guess which ones are yours.');
  assert.equal(lobbyTask({ mode: 'manual', songsPerPlayer: 1 }), 'Add 1 song. The others will guess which one is yours.');
  assert.match(lobbyTask({ mode: 'top-tracks', songsPerPlayer: 1 }), /1 of your top songs joins the game\. .* which one is yours/);
});

test('a screen reader hears the answer only when the screens show it', () => {
  const round = { index: 2, total: 6, track, isYours: false, yourGuessId: null as string | null, votedCount: 0, expectedVoters: 2, remainingMs: null };
  const state: PlayerState = {
    code: 'ABCD', phase: 'playing', songsPerPlayer: 2, mode: 'manual', theme: '', leaderId: null, needsDevice: false,
    you: { id: 'a', name: 'Ann', colour: 'pink', score: 1 }, players, yourSubmissions: [], round,
  };
  const now = { reveal: null as Reveal | null, revealed: false, songsComplete: false, resultText: 'You got it, +1', standingsShown: true };
  assert.equal(phoneAnnouncement(state, now), 'Round 3 of 6. Song, by Artist. Who added this?');
  assert.equal(phoneAnnouncement({ ...state, round: { ...round, yourGuessId: 'b' } }, now), 'Answer locked: Ben.');
  assert.match(phoneAnnouncement({ ...state, round: { ...round, isYours: true } }, now), /This one is yours/);
  const over: PlayerState = { ...state, phase: 'reveal', round: null };
  assert.equal(phoneAnnouncement(over, { ...now, reveal }), 'The round is over.');
  assert.equal(phoneAnnouncement(over, { ...now, reveal, revealed: true }), 'Added by Cat. You got it, +1. Your score: 1.');
  assert.equal(phoneAnnouncement({ ...over, phase: 'finished' }, now), 'Final scores. You won.');
  assert.equal(phoneAnnouncement({ ...over, phase: 'finished' }, { ...now, standingsShown: false }), 'Final scores.');
  const lobby: PlayerState = { ...over, phase: 'lobby' };
  assert.equal(phoneAnnouncement(lobby, { ...now, songsComplete: true }), 'All set. Waiting for the host to start.');
  assert.match(phoneAnnouncement({ ...lobby, leaderId: 'a' }, { ...now, songsComplete: true }), /Start the game/);

  const host: HostState = {
    code: 'ABCD', phase: 'reveal', songsPerPlayer: 2, mode: 'manual', lanUrl: '', lanReachable: true, players, needsDevice: false,
    spotifyUser: null, theme: '', answerSeconds: 0, leaderId: null, autoNext: false, nextSongInMs: null, round: null, recap: null,
  };
  assert.equal(hostAnnouncement(host, reveal, false, false), 'The round is over.');
  assert.equal(hostAnnouncement(host, reveal, true, false), 'Added by Cat.');
  assert.equal(hostAnnouncement({ ...host, phase: 'lobby' }, null, false, false), 'The lobby is open. Room code A B C D.');
  assert.equal(hostAnnouncement({ ...host, phase: 'playing', round: { ...round, track: { ...track, id: 'x', uri: 'spotify:track:x', durationMs: 5000 }, playbackFailed: false } }, null, false, false), 'Round 3 of 6. Song, by Artist. Who added this song?');
  assert.equal(hostAnnouncement({ ...host, phase: 'finished' }, null, false, false), 'Final scores.');
  assert.equal(hostAnnouncement({ ...host, phase: 'finished' }, null, false, true), 'Final scores. Ann wins the game.');
  assert.equal(hostAnnouncement({ ...host, phase: 'finished', players: [view('a', 'Ann', 1), view('b', 'Ben', 1)] }, null, false, true), 'Final scores. Ann and Ben share the win.');
  assert.equal(hostAnnouncement({ ...host, code: '' }, null, false, false), '');
});
