# DESIGN

Visual identity, UX patterns, and client-side interaction rules. Read this before changing
templates, styling, or front-end behavior. Front-end *code* conventions live in
[STACK.md](../.claude/STACK.md).

## Design language

Read: a party game shown on a shared screen and played on phones, so big display type and vivid
player colours on graphite, lit from the bottom edge.

| Part | Value |
| --- | --- |
| Style | vdWolde Brand Guide v1.3: graphite surfaces, one signal colour, a soft backlight rising from the bottom edge, 1 px hairlines and no drop shadows. Dark Mode default, Light Mode follows the system (no toggle) |
| Type pairing | Sora (names, numbers, display) + DM Sans (everything else) + system monospace for code |
| Colour strategy | Graphite neutrals + one signal colour: Amber `#F5A524` at glow High (1.7). The eight player colours are the guide's vivid set, the only other saturated colours |
| Layout archetype | Two screens: `.host` (read across a room) and `.player` (a phone column). The host uses the width of a TV: two columns in the lobby and the final scores, the cover beside the headline during a song. Below 56rem it is one column |
| Motion tier | Subtle: 120 / 200 / 300 ms, `cubic-bezier(0.2, 0.8, 0.2, 1)`, reduced motion = 120 ms fade |

Status: applied (2026-11-07).

Source of truth: the Development Base's `branding/vdwolde/brand.json` (Brand Guide v1.3). This file records what the
app does with it and never restates a value the guide owns. Amber carries glow High because the host screen
is large display type and the player colours are vivid; the guide's own screen
(`branding/vdwolde/screens/song-snitch-*.png`) is the reference.

## Brand

Values live in `src/brand/tokens.css` (copied from the guide, never edited) and the recipe in
`src/brand/vdwolde.css` (copied from the Base's `design/references/styles/vdwolde/web/`, with one change: its
`:focus-visible` border-radius is dropped so pills and tiles keep their own shape). `index.html` sets
`<html data-signal="amber">` and puts `vdw-backlight vdw-glow-high` on `<body>`, the single backlight, on the
root surface only. `src/styles.css` holds only the app's layout, the player-colour aliases and the shadcn
bridge. Never hardcode a hex value in a `.tsx` file; use a token (`var(--signal-ui)`, `var(--player-colour)`).

**shadcn/ui:** `components/ui/*` (via `npx shadcn add <component>`, on Base UI, never Radix) is available for
new UI work. `src/styles.css`'s "shadcn bridge" maps shadcn's semantic tokens onto the brand tokens
(`--primary` is the signal fill, `--accent-surface` is `--raised`), and `src/shadcn.css` binds
`--font-sans` / `--font-heading` to DM Sans / Sora. `@custom-variant dark` follows the system dark scheme.

### Colors

| Token | Used for |
| --- | --- |
| `--ground`, `--surface`, `--raised`, `--edge`, `--control-edge` | Page, cards and rows, disabled and raised surface, hairlines, control borders (swap with the system scheme) |
| `--text`, `--text-muted` | Primary and secondary text |
| `--signal-ui` | The one primary button per view, the winner's border, the "it was your song" card, selected text (with `--ink`) |
| `--signal-text` | Coloured text and icons: amber light shade in Dark Mode, `#956416` in Light Mode (never the vivid amber) |
| `--state-hover`, `--state-pressed` | A button under the pointer, and while it is pressed |
| `--signal-ring` | The 2 px focus ring and the text caret: vivid in Dark Mode, the deep shade in Light Mode |
| `--ok` / `--ok-text`, `--danger` / `--danger-text` | Right-guess card, error banner. Always with an icon and words. Red is for errors only |
| `--ink` | Dark label (`#0F1115`) on any vivid fill, signal or player colour, in both modes |

### The 8 player colours

`shared/types.ts::PLAYER_COLOURS`: pink, orange, amber, yellow, green, sky, violet, lime. All are vivid
signal colours of the guide (violet uses its UI fill). Names live in
`shared/types.ts`, values only in `src/styles.css`'s `--c-*` aliases onto `src/brand/tokens.css`; a
`[data-colour='x']` rule sets `--player-colour`, and `server/brand.test.ts` fails if a colour has no rule.
`MAX_PLAYERS` is `PLAYER_COLOURS.length` (8): the colour set is the player cap.

A colour is never the only cue: every player tile (`Swatch` in `src/ui.tsx`) carries the player's initial and
sits beside the name, and the join screen's colour buttons carry a number (1 to 8), a check when chosen and
"Taken" when somebody has that colour, with the name of the chosen colour below.
Several player colours sit in the amber/orange/yellow family, which is why the letter matters.

### Typography

| Role | Typeface | Fallback |
| --- | --- | --- |
| Brand title, headings and track headings, room code, the host question, counts (`.num`), tiles | Sora 700 (tabular figures, verified: the variable TTF carries `tnum`) | system-ui, sans-serif |
| Body, buttons, inputs, artist text, track names and typed names in lists | DM Sans 400 to 700 (no `tnum` feature, so counts are set in Sora) | system-ui, sans-serif |

Self-hosted from `src/brand/fonts/` (woff2, Vite hashes them into `dist/assets/`, so they get the immutable cache
header); no CDN. `html` runs at 16 px (the guide's body-large size, never below 14 px); the `.host` screen sets 18.4
px. Past 1280 x 720 the host screen's root grows with the window (24 px at 1080p), so a TV stays readable; type-role
tokens in px do not grow, so the host sizes its headings in rem. Large display type is Sora 700: `.host-question`
has negative tracking, `.room-code` is spaced out (0.1em) so it can be read aloud. Sora's glyph coverage is Latin
and Latin Extended: Spotify text in other scripts falls back to the system font, which is acceptable because it only
appears in list rows and track headings.

### Assets

The mark comes from `branding/vdwolde/icons/song-snitch/` (copied, never redrawn): `public/favicon.svg` and
`public/icons/mark.svg` (squircle), `public/favicon.ico`, `public/apple-touch-icon.png` (180),
`public/icons/pwa-192.png`, `pwa-512.png`, `pwa-maskable-512.png`, wired in `index.html` and
`public/manifest.webmanifest`. The mark sits at 40 px beside the title (`Brand` in `src/ui.tsx`); never below
24 px. The launcher icon is `branding/launcher.ico`. The README banner, divider and footer are in `branding/readme/`.
`github-pages/*.html` inline the guide's colours because they are published on their own; the mark and the
Sora and DM Sans files they use are copies in that folder. Both pages show the mark, the name and "By vdWolde".

### Writing

UK English; Title Case for names and screen titles (Song Snitch, Final Scores); sentence case for buttons,
labels and messages; no exclamation marks; no bare "OK"; English only. Short, plain, second person. Buttons
start with a verb ("Play next song", "Reveal the answer", "Create room"). A wrong guess is neutral ("Not this
time"), never red; red is for errors, which say what happened and what to do ("Lost the connection, check
you're still on the host's WiFi").

### Accessibility floor

4.5:1 text and 3:1 rings and strokes by construction (tokens from the guide); `:focus-visible` is a 2 px
signal ring with a gap (`--signal-ring`: the deep shade in Light Mode), on every interactive element, because the host laptop is as likely to be driven by
keyboard as touch. Targets are 40 px (48 px for the primary action, 56 px for colour and guess buttons), with
`touch-action: manipulation`; the Add and Remove buttons in song lists and the lobby's Remove button are 32 px
with a mouse and 44 px on touch, and the error banner's close button grows to 44 px on touch. Body text 16 px, and inputs never below it
(iOS zooms on focus). Status never by colour alone. Fonts are `font-display: swap` with system-ui fallbacks.
Both modes checked.

## Component philosophy

Two hand-rolled screens, `src/HostApp.tsx` and `src/PlayerApp.tsx`, no component library. Each owns its local
state; the server's next broadcast is the only source of truth. The shared pieces live in `src/ui.tsx`:

| Component | Notes |
| --- | --- |
| `Brand` | Mark 40 px + `h1.brand-title` |
| `Swatch` | Colour tile; reads `--player-colour` from the nearest `[data-colour]`; initial in dark ink |
| `AddedBy` | The phone's "who added it" line |
| `EndReason` | One line that says why a round ended |
| `Leaderboard` | Scores, best first; every top score gets the trophy and the border; `youId` marks the phone's own row |
| `Announcer`, `useScreenFocus` | One hidden sentence per phase for a screen reader, and the focus on the new screen's `data-phase-heading`. `useStandingsShown` holds the final result back until the winner is on screen |
| `CopyButton` | Copies a text and says so for 3 seconds |
| `SkeletonRows` | Placeholder rows for a list that loads; invisible for the first 300 ms |
| `ErrorBanner` | `role="alert"`, danger tokens; a repair link when `action` is given (`Reconnect Spotify`); a close button when `onDismiss` is given |

The host's own pieces (lobby seats, song progress, vote dots, score tiles, finale) stay in `src/HostApp.tsx`; its
options for the phones and the guesses are `src/host-parts.tsx`; the TV
behaviour (awake, full screen, remote keys) is `src/tv-mode.tsx`.

## Layout & spacing

Spacing and radii come from the guide (`--space-*`, `--radius-control` 8, `--radius-card` 14, `--radius-pill`).
`.host` is centred, 62.5rem wide (1000 px at 16 px), and 78rem on the lobby, song and final screens; big moments use `clamp()` so they scale down on a narrow
laptop. Below 48rem of height (a 1280 x 720 screen) the host's paddings shrink, so the main button of every phase
stays on the screen, also with 8 names of 24 letters and a two-line title. `.player` is a 480 px column with `env(safe-area-inset-bottom)` padding. Elevation is by lightness and a 1
px edge, never a drop shadow. The backlight is on the root surface only (never on a card, never animated).

## Motion

One global `prefers-reduced-motion` rule, from `src/brand/vdwolde.css` (animation off, transitions reduced to a 120
ms opacity fade); do not add per-rule checks, except for view transitions, which that rule does not reach. Durations
are the guide's tokens. Entrances and presses move, plus the small pulsing dot on `.status-line.pulsing` for
genuine waits. The host screen is a show, so three things more move there: the progress bar of the song, the light
that runs past the player tiles while the room waits for the answer, and the steps of the final scores. The recipe
shortens an animation but keeps its delay, so everything with a delay is switched off for reduced motion in
`src/styles.css`. The wait before an answer stays: it is a time the server sets, not a movement.

| Where | What | Why |
| --- | --- | --- |
| `button`, `a.button` | 120 ms background fade, 1 px press | Quiet feedback; no lift or shadow |
| `.roster li` | Staggered rise-in on mount (0 to 280 ms delays, 200 ms) | Replays only when the list remounts (a new phase) |
| `.leaderboard li`, `.finale` | Rows from the last place up, 400 ms per step (`--step`), the winner last, then the awards | The evening builds up to the winner, on the TV and the phones at the same time |
| `.score-tiles[data-suspense] li` | A light runs past every tile in turn | Holds the room for the 1.5 s before the answer; it treats all players alike |
| `.card-enter`, `.reveal-card`, `.answer-card` | Pop-in (scale 0.96 to 1, 300 ms, no overshoot) | Marks a phase change as a moment |

## Interaction rules

- Every action (search, submit, vote) is a direct WS send or `fetch`. Add, Remove and a vote show at once; the
  next state broadcast confirms them, and an error message or a new connection takes them back. Nothing else is predicted.
- Removing a lobby player asks first, in a native `<dialog>` with "Keep player" focused. A removed phone lands on
  the join screen with an error banner that says so.
- Errors are an `ErrorBanner`, never a browser `alert()`. A one-time error has a close button and is cleared at
  the next phase; the "can't reach" banners have none.
- A list that loads (search, top-tracks import) shows `SkeletonRows`; other waits a pulsing status line.
- Round progress is a count ("3/7 voted") with as many anonymous dots, never a per-player list of who voted or is ready (a submitter-identity
  leak; see ADR-003 and [SECURITY.md](../.claude/SECURITY.md)).
- The answer comes at the same moment everywhere: the server sends the wait (`Reveal.revealInMs`, 1.5 s) and
  `useRevealed` holds back the name, the result and the new score until then.
- On the host the cover, the title and the round counter keep their place from the song to the answer. The answer
  replaces the question: a card filled with the submitter's colour (safe, the reveal has happened), the name as the
  largest text on the screen, in dark ink. The player's `.reveal-card` uses
  `data-result="yes" | "no" | "own"` (green with a check, neutral with a cross, amber with a note) because the
  player cares whether they were right.
- A failed search is an error with `Try again`; a search without a match says so. An empty list never stands for a
  failure. A song that is already in the list says "Added", with a check.
- The phone fits the song and seven names on one small screen: a 56 px cover in a row, names in two columns from five
  names on. There a check takes the place of the initial on the chosen name, so the name does not wrap again. "Answer locked" shows only once the server has the vote.
- A pressed vote or "Added" button is `aria-disabled`, not `disabled`, so the keyboard focus stays where it was. A new
  phase moves the focus to its heading, which shows no ring because nothing can be pressed there.
- A time limit shows as whole seconds with a clock icon, on both screens. It never blinks and gives no points for speed.
- One primary button (`.primary`, signal fill) per view; every other button is secondary.
- The host screen works with one key or a presentation remote (Enter, Space, right arrow, Page Down). The key does
  what the main button does, and nothing while a control has the focus, a dialog is open, or the phase changed less
  than 0.8 s ago. On the final scores it does nothing: Play again clears them.
- The "No phone has reached this computer yet" card replaces 4 of the 8 free seats, so `Start game` stays in view.
- The lobby always says what it waits for, above `Start game`. A full set of songs shows a check, a lost connection
  an icon with "Offline".

## Extending this system

Add a screen inside `HostApp.tsx` or `PlayerApp.tsx`; reuse the shared pieces in `src/ui.tsx`; take colours from
`src/brand/tokens.css` through `src/styles.css`; mark the one primary action with `className="primary"`. A new
player colour needs a name in `shared/types.ts`, a `--c-*` alias and a `[data-colour]` rule (the test checks the
rule), and the player cap follows automatically. Run `npm run typecheck && npm test && npm run build`, then look at
both modes (`prefers-color-scheme`) on the host and phone widths.

## Changelog

- 2026-12-25 polish: the main button is on the screen at 1280 x 720 in every phase, award titles keep their line
  beside long names, whole names on the vote buttons of a 375 px phone, larger voter tiles, the glow reaches the end
  of a long page, votes and song progress show in forced colours.
- 2026-12-25 the host screen becomes a TV show: a two-column lobby with steps and 8 seats, one stage for the song and
  the answer, a shared moment of suspense, final scores that build up to the winner, awards. Reverses "two
  single-column screens" and the bordered answer card (owner, SS-U05, SS-U12, SS-U13, SS-U14, SS-F09). Button
  states take the fixed values of Brand Guide v1.3.
- 2026-12-25 the phone: a task and an optional theme in the lobby, taken colours, a low song row, "Answer locked", who
  picked whom, a countdown, and buttons for the game leader. The lobby headings are "Your songs" and "Players", which
  reverses "Songs added" (owner, SS-U08).
- 2026-12-24 the host can remove a lobby player, with a confirmation.
- 2026-12-22 review fixes: close button on one-time error banners, every top score wins, the lobby heading is
  "Songs added".
- 2026-12-22 polish: long names and titles wrap on every screen (no sideways scroll), phone screens get spacing
  between blocks, the host screen grows on a TV, error banners keep clear of their neighbours, Loading and
  Connecting are centred on the host.
- 2026-11-07 apply Brand Guide v1.0: Amber signal, glow High, Sora + DM Sans self-hosted, Dark and Light Mode,
  vivid player colours with initials, icon set, copy pass. fingerprint amended: style, Anton/Epilogue game-show
  blocks with sticker buttons and dark-only, to the guide's graphite and signal system.
