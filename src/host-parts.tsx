// Parts of the host screen that go with the phones: the room options they feel (theme, time to answer), the game
// leader, and the reveal's "who picked whom".
import { Check, Dices } from 'lucide-react';
import { ANSWER_SECONDS, MAX_THEME_LENGTH, type AnswerSeconds, type PlayerView, type Reveal } from '../shared/types';
import { groupGuesses } from './phase-text';
import { nameList } from './standings';
import { Swatch } from './ui';

const THEMES = [
  'Guilty pleasures',
  'Songs for a road trip',
  'The first song you were obsessed with',
  'Songs from the year you were born',
  'Songs you know every word of',
  'Best film or series song',
  'Songs that fill a dance floor',
  'Songs for a rainy Sunday',
  'One-hit wonders',
  'Covers better than the original',
  'Songs your parents played',
  'Songs nobody expects from you',
];

/** Never the theme that is already there, so every press changes something. */
function randomTheme(current: string): string {
  const others = THEMES.filter((t) => t !== current);
  return others[Math.floor(Math.random() * others.length)];
}

export function ThemeField({ theme, onChange }: { theme: string; onChange: (theme: string) => void }) {
  return (
    <fieldset>
      <legend>Theme (optional)</legend>
      <div className="theme-field">
        <input
          className="theme-input"
          list="themes"
          aria-label="Theme"
          placeholder="Choose one, or type your own"
          autoComplete="off"
          maxLength={MAX_THEME_LENGTH}
          value={theme}
          onChange={(e) => onChange(e.target.value)}
        />
        <datalist id="themes">
          {THEMES.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <button type="button" onClick={() => onChange(randomTheme(theme))}>
          <Dices className="icon" aria-hidden="true" /> Surprise me
        </button>
      </div>
    </fieldset>
  );
}

export function AnswerTimeField({ seconds, onChange }: { seconds: AnswerSeconds; onChange: (seconds: AnswerSeconds) => void }) {
  return (
    <fieldset>
      <legend>Time to answer</legend>
      <div className="answer-times">
        {ANSWER_SECONDS.map((s) => (
          <label key={s} className="choice song-count">
            <input type="radio" name="answer-time" checked={seconds === s} onChange={() => onChange(s)} />
            <span className="num">{s === 0 ? 'Off' : `${s} s`}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Who may run the game from their phone. The host screen always can. */
export function LeaderPicker({ players, leaderId, onPick }: { players: PlayerView[]; leaderId: string | null; onPick: (playerId: string | null) => void }) {
  return (
    <label className="leader-picker">
      <span>
        <strong>Game leader</strong> starts the game and plays the next song from their phone
      </span>
      <select
        value={leaderId ?? ''}
        onChange={(e) => {
          // After a mouse click the focus would stay here, and a focused field keeps the remote's keys for itself.
          if (!e.currentTarget.matches(':focus-visible')) e.currentTarget.blur();
          onPick(e.target.value || null);
        }}
      >
        <option value="">Nobody, only this computer</option>
        {players.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The guesses of this round, per picked player, with the tiles of who picked them. Only for after the answer shows. */
export function GuessGroups({ reveal, players }: { reveal: Reveal; players: PlayerView[] }) {
  const player = (id: string) => players.find((p) => p.id === id);
  if (reveal.guesses.length === 0) return <p className="status-line end-reason">Nobody guessed</p>;
  return (
    <ul className="guess-groups">
      {groupGuesses(reveal.guesses).map(({ guessId, voterIds }) => (
        <li key={guessId} data-colour={player(guessId)?.colour}>
          <p>
            <span className="num">{voterIds.length}</span> picked {player(guessId)?.name}
            {guessId === reveal.submitterId && <Check className="icon" aria-label="Right answer" />}
          </p>
          <p className="guess-voters">
            {voterIds.map((id) => (
              <span key={id} data-colour={player(id)?.colour}>
                <Swatch name={player(id)?.name ?? '?'} />
              </span>
            ))}
            <span className="visually-hidden">{nameList(voterIds.map((id) => player(id)?.name ?? 'A player'), Infinity)}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}
