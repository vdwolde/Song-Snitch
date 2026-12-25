// The one sentence per moment of the game that a screen reader speaks (ui.tsx Announcer), and the reveal's
// "who picked whom". Pure, so server/phase-text.test.ts covers them.
import type { HostState, LoginError, PlayerState, PlayerView, Reveal } from '../shared/types';
import { nameList, placeText, standings } from './standings';

const nameOf = (players: PlayerView[], id: string | undefined): string => players.find((p) => p.id === id)?.name ?? 'a player';

/** The reveal's guesses per picked player, the most picked one first. */
export function groupGuesses(guesses: Reveal['guesses']): { guessId: string; voterIds: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const { voterId, guessId } of guesses) groups.set(guessId, [...(groups.get(guessId) ?? []), voterId]);
  return [...groups].map(([guessId, voterIds]) => ({ guessId, voterIds })).sort((a, b) => b.voterIds.length - a.voterIds.length);
}

/** What the player has to do in the lobby. */
export function lobbyTask({ mode, songsPerPlayer: n }: Pick<PlayerState, 'mode' | 'songsPerPlayer'>): string {
  const goal = `The others will guess which ${n === 1 ? 'one is' : 'ones are'} yours.`;
  if (mode === 'top-tracks') return `Connect Spotify, and ${n === 1 ? '1 of your top songs joins' : `${n} of your top songs join`} the game. ${goal}`;
  return `Add ${n === 1 ? '1 song' : `${n} songs`}. ${goal}`;
}

/** The phone's result line below the answer: whom this player picked. Null for the one who added the song. */
export function yourGuessText(reveal: Reveal, players: PlayerView[], youId: string): string | null {
  if (reveal.submitterId === youId) return null;
  const guess = reveal.guesses.find((g) => g.voterId === youId);
  return guess ? `You guessed ${nameOf(players, guess.guessId)}` : 'You did not guess';
}

const roundText = (round: { index: number; total: number; track: { name: string; artists: string } }): string =>
  `Round ${round.index + 1} of ${round.total}. ${round.track.name}, by ${round.track.artists}.`;

export function allSetText({ leaderId, you }: Pick<PlayerState, 'leaderId' | 'you'>): string {
  return leaderId === you.id ? 'All set. Start the game when everyone is ready.' : 'All set. Waiting for the host to start.';
}

/** `now` is what only the phone knows: the reveal it holds, its own result in words, and if the standings are complete on screen. */
export function phoneAnnouncement(state: PlayerState, now: { reveal: Reveal | null; revealed: boolean; songsComplete: boolean; resultText: string; standingsShown: boolean }): string {
  const { players, round, you } = state;
  switch (state.phase) {
    case 'lobby':
      return now.songsComplete ? allSetText(state) : lobbyTask(state);
    case 'playing':
      if (!round) return '';
      if (round.isYours) return `${roundText(round)} This one is yours, so sit tight.`;
      return round.yourGuessId ? `Answer locked: ${nameOf(players, round.yourGuessId)}.` : `${roundText(round)} Who added this?`;
    case 'reveal':
      if (!now.reveal || !now.revealed) return 'The round is over.';
      return `Added by ${nameOf(players, now.reveal.submitterId)}. ${now.resultText}. Your score: ${you.score}.`;
    case 'finished':
      return now.standingsShown ? `Final scores. ${placeText(players, you.id)}.` : 'Final scores.';
  }
}

/** The lobby has a live status line of its own on the host screen, so the lobby's sentence only says where you are. */
export function hostAnnouncement(state: HostState, reveal: Reveal | null, revealed: boolean, standingsShown: boolean): string {
  if (!state.code) return '';
  switch (state.phase) {
    case 'lobby':
      return `The lobby is open. Room code ${[...state.code].join(' ')}.`;
    case 'playing':
      return state.round ? `${roundText(state.round)} Who added this song?` : '';
    case 'reveal':
      return reveal && revealed ? `Added by ${nameOf(state.players, reveal.submitterId)}.` : 'The round is over.';
    case 'finished': {
      if (!standingsShown) return 'Final scores.';
      const winners = standings(state.players).filter((s) => s.place === 1);
      return `Final scores. ${nameList(winners.map((w) => w.player.name), Infinity)} ${winners.length > 1 ? 'share the win' : 'wins the game'}.`;
    }
  }
}

const LOGIN_ERRORS: Record<LoginError, string> = {
  cancelled: 'Spotify was not connected. Choose Connect Spotify and agree, then you can host.',
  expired: 'This Spotify login took too long, or its link was opened twice. Try again.',
  profile: 'Could not read the Spotify profile. Try again.',
  'not-premium': 'Spotify Premium is required to host, and this account is not Premium.',
  failed: 'The Spotify login did not work. Try again.',
};

/** `/host?error=<code>`. Anybody can put any text in a link, so an unknown code gets the general sentence. */
export function loginErrorText(code: string): string {
  return Object.hasOwn(LOGIN_ERRORS, code) ? LOGIN_ERRORS[code as LoginError] : LOGIN_ERRORS.failed;
}
