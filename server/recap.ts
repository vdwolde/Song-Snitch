// The end of the evening: the setlist and the awards, worked out from the rounds that were played.
// Pure, so every formula is testable without a room. The formulas are listed in .claude/DOMAIN.md.
import type { Award, Recap, TrackInfo } from '../shared/types';

interface PlayedRound {
  track: TrackInfo;
  submitterId: string;
  votes: Map<string, string>; // voterId -> guessedPlayerId
}

// The players with the best number, all of them on a tie.
function leaders(numbers: Map<string, number>, best: (...n: number[]) => number): string[] {
  const top = best(...numbers.values());
  return [...numbers].filter(([, n]) => n === top).map(([id]) => id);
}

export function buildRecap(rounds: PlayedRound[]): Recap {
  const songs = rounds.map((r) => ({
    name: r.track.name,
    artists: r.track.artists,
    url: `https://open.spotify.com/track/${r.track.uri.split(':')[2]}`,
    addedById: r.submitterId,
    correct: [...r.votes.values()].filter((guess) => guess === r.submitterId).length,
    votes: r.votes.size,
  }));
  return { songs, awards: buildAwards(rounds, songs) };
}

function buildAwards(rounds: PlayedRound[], songs: Recap['songs']): Award[] {
  const awards: Award[] = [];

  // Right guesses per vote on a player's own songs. A player whose songs drew no vote has no share.
  const guesses = new Map<string, { correct: number; votes: number }>();
  for (const s of songs) {
    if (s.votes === 0) continue;
    const sum = guesses.get(s.addedById) ?? { correct: 0, votes: 0 };
    guesses.set(s.addedById, { correct: sum.correct + s.correct, votes: sum.votes + s.votes });
  }
  const share = new Map([...guesses].map(([id, g]) => [id, g.correct / g.votes]));
  const percent = (id: string) => `${Math.round(share.get(id)! * 100)}%`;
  if (share.size > 0) {
    const open = leaders(share, Math.max);
    const closed = leaders(share, Math.min);
    if (share.get(open[0])! > 0) {
      awards.push({ title: 'Open Book', detail: `${percent(open[0])} of the guesses on their songs were right`, playerIds: open });
    }
    // With one share for everybody nobody hid better than the rest.
    if (share.get(closed[0]) !== share.get(open[0])) {
      awards.push({ title: 'Poker Face', detail: `Only ${percent(closed[0])} of the guesses on their songs were right`, playerIds: closed });
    }
  }

  const accused = new Map<string, number>();
  for (const r of rounds) {
    for (const guess of r.votes.values()) if (guess !== r.submitterId) accused.set(guess, (accused.get(guess) ?? 0) + 1);
  }
  if (accused.size > 0) {
    const suspects = leaders(accused, Math.max);
    const times = accused.get(suspects[0])!;
    awards.push({ title: 'Prime Suspect', detail: `Blamed ${times === 1 ? 'once' : `${times} times`} for a song that was not theirs`, playerIds: suspects });
  }

  // The most votes without one right guess; the first one played wins a tie.
  const missed = songs.filter((s) => s.votes > 0 && s.correct === 0).sort((a, b) => b.votes - a.votes)[0];
  if (missed) awards.push({ title: 'The Song Nobody Got', detail: `${missed.name}, by ${missed.artists}`, playerIds: [missed.addedById] });

  return awards;
}
