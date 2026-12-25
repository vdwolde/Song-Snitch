// Texts and numbers both screens and "Copy results" work out from the last state: places, the lobby's
// status line, the order in which the final standings appear. Pure, so server/standings.test.ts covers them.
import type { HostState, PlayerView, Recap } from '../shared/types';

/** Best score first; a tie shares its place, so two winners are followed by number 3. */
export function standings(players: PlayerView[]): { player: PlayerView; place: number }[] {
  const sorted = [...players].sort((a, b) => b.score - a.score);
  return sorted.map((player) => ({ player, place: 1 + sorted.findIndex((p) => p.score === player.score) }));
}

/** The step at which each row of the standings appears: the last place first, every winner together at the end. */
export function finaleStep(players: PlayerView[], place: number, index: number): number {
  return place === 1 ? lastStep(players) : players.length - 1 - index;
}

/** How long one of those steps takes: `--finale-step` in styles.css (server/brand.test.ts compares them). */
export const FINALE_STEP_MS = 400;

export function lastStep(players: PlayerView[]): number {
  return standings(players).filter((s) => s.place > 1).length;
}

const ORDINALS = ['', '1st', '2nd', '3rd']; // the rest ends in "th": a room has at most 8 players

/** What a phone says about its own player. */
export function placeText(players: PlayerView[], id: string): string {
  const rows = standings(players);
  const place = rows.find((s) => s.player.id === id)?.place;
  if (!place) return '';
  if (place > 1) return `You came ${ORDINALS[place] ?? `${place}th`} of ${players.length}`;
  return rows.filter((s) => s.place === 1).length > 1 ? 'You share the win' : 'You won';
}

export function nameList(names: string[], max = 3): string {
  const shown = names.length > max ? [...names.slice(0, max - 1), `${names.length - max + 1} more`] : names;
  return shown.length < 2 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** Why the game cannot start yet, or that it can. Start game and the remote's keys follow `ready`. */
export function lobbyStatus({ players, songsPerPlayer, needsDevice }: Pick<HostState, 'players' | 'songsPerPlayer' | 'needsDevice'>): { ready: boolean; text: string } {
  const waiting = players.filter((p) => p.submittedCount !== songsPerPlayer).map((p) => p.name);
  if (players.length === 0) return { ready: false, text: 'Waiting for players to join' };
  if (players.length === 1) return { ready: false, text: 'One more player needed: a game takes at least 2' };
  if (waiting.length > 0) return { ready: false, text: `Waiting for songs from ${nameList(waiting)}` };
  if (needsDevice) return { ready: false, text: 'Waiting for Spotify to connect on the host computer' };
  return { ready: true, text: 'Everyone is ready' };
}

/** "Copy results": plain text, so it survives any chat app. */
export function resultsText(players: PlayerView[], recap: Recap): string {
  const name = (id: string) => players.find((p) => p.id === id)?.name ?? 'a player';
  const lines = ['Song Snitch: Final Scores'];
  for (const { player, place } of standings(players)) lines.push(`${place}. ${player.name}: ${player.score}`);
  if (recap.awards.length > 0) {
    lines.push('', 'Awards');
    for (const a of recap.awards) lines.push(`${a.title}: ${nameList(a.playerIds.map(name), Infinity)}. ${a.detail}`);
  }
  lines.push('', 'Songs');
  recap.songs.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.name}, by ${s.artists}. Added by ${name(s.addedById)}, ${s.correct} of ${s.votes} got it. ${s.url}`);
  });
  return lines.join('\n');
}
