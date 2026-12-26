<a name="readme-top"></a>

<!-- HEADER -->
<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/readme/banner-dark.png" />
    <img src="branding/readme/banner-light.png" alt="Song Snitch: turn a room's own Spotify library into a party guessing game." width="800" />
  </picture>

  <p>🔒 Personal project — <a href="https://vdwolde.com/">By vdWolde</a></p>
  <p>
    <a href="https://github.com/vdwolde/Song-Snitch/issues/new?labels=bug">Report a Bug</a>
    &middot;
    <a href="https://github.com/vdwolde/Song-Snitch/issues/new?labels=enhancement">Request a Feature</a>
  </p>
</div>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

<details open>
  <summary><strong>Table of Contents</strong></summary>
  <ol>
    <li><a href="#about-the-project">About The Project</a></li>
    <li><a href="#architecture-at-a-glance">Architecture at a Glance</a></li>
    <li><a href="#built-with">Built With</a></li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#quick-start">Quick Start</a></li>
        <li><a href="#using-the-app">Using the App</a></li>
        <li><a href="#troubleshooting">Troubleshooting</a></li>
      </ul>
    </li>
    <li><a href="#project-workflow">Project Workflow</a></li>
    <li><a href="#deployment">Deployment</a></li>
    <li><a href="#design-language--brand">Design Language &amp; Brand</a></li>
    <li><a href="#project-structure">Project Structure</a></li>
    <li><a href="#contributing--code-quality">Contributing &amp; Code Quality</a></li>
    <li><a href="#documentation">Documentation</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
  </ol>
</details>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## About The Project

**Song Snitch** turns a room's own Spotify library into a party game. One host laptop
with a Spotify Premium account plays each submitted track out loud; everyone else joins
from their own phone's browser — no app install, no Spotify account needed (unless the
host turns on auto-import mode, see below) — and guesses who added the song that's
playing. Runs entirely on the host's home WiFi for the length of one evening: no cloud,
no server to deploy, no server data that outlives the process (see
[.claude/DECISIONS.md](.claude/DECISIONS.md) ADR-001).

### Key Capabilities

| Capability | Description |
| --- | --- |
| 🔍 **Search, don't log in** | Players search Spotify's catalog through the host's own account — no Spotify login needed to play |
| 🔁 **Auto-import top tracks** | Optional mode: each player connects their own Spotify and their most-played songs are submitted automatically, picking a different set on repeat games |
| 📺 **Shared screen + phone controllers** | One host laptop shows the game; everyone else's phone is just a controller — plays like Kahoot or Jackbox |
| 🏆 **Live scoring & reveal** | Points update and the answer reveals after every round, not just at the end |
| 📱 **QR code join** | Scan once and type a name: the address and the room code are in the QR code |
| 🎯 **Themes and a clock** | Optional: everyone picks songs for one theme, and each round gives 30 or 60 seconds to answer |
| 🛋️ **Game leader** | One player can run the game from their own phone, so nobody walks to the laptop |

> [!NOTE]
> For AI coding agents, start at **[CLAUDE.md](CLAUDE.md)** — Claude Code loads it
> automatically, and it routes to the document that owns each topic under `.claude/`.
> See the [Documentation](#documentation) table below for the full map.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Architecture at a Glance

```mermaid
flowchart LR
    H["Host browser<br/>(Web Playback SDK)"] <-->|WebSocket| S["Fastify server<br/>(in-memory room)"]
    P["Player phones"] <-->|WebSocket| S
    S -->|host token only| SP[("Spotify Web API")]
```

The flow: **Host connects Spotify → creates a room → players join and submit songs →
host starts → each round plays on the host's speakers while phones vote → reveal →
final leaderboard.** Full diagrams and the round-end race condition live in
[.claude/ARCHITECTURE.md](.claude/ARCHITECTURE.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Built With

[![Node.js][Node.badge]][Node-url]
[![TypeScript][TypeScript.badge]][TypeScript-url]
[![React][React.badge]][React-url]
[![Fastify][Fastify.badge]][Fastify-url]

- **Backend:** Node.js 22.12+, TypeScript (ESM, no compile step via `tsx`), Fastify 5 +
  `@fastify/websocket`, npm
- **Frontend:** React 19, Vite 8, plain CSS on Tailwind CSS v4's base styles, with shadcn/ui on Base UI ready for new parts
- **Data:** none — game state is in-memory only, nothing persists past the process

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Getting Started

### Prerequisites

| Tool | Purpose | Notes |
| --- | --- | --- |
| Node.js 22.12+ | Runtime | Needed by Vite 8 (and `process.loadEnvFile()`) |
| Spotify Premium account (host only) | Required for the Web Playback SDK to play audio | Players need no Spotify account of their own |
| A Spotify Developer app | Provides `SPOTIFY_CLIENT_ID` | Register at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) with redirect URI exactly `http://127.0.0.1:5178/callback` — see `.env.example` |

> [!TIP]
> **Top-tracks mode** (each player's own Spotify top tracks, auto-imported — see
> [.claude/DECISIONS.md](.claude/DECISIONS.md) ADR-004) needs a **second** redirect URI
> on the same Spotify Developer app: `https://vdwolde.github.io/Song-Snitch/callback.html`.
> That's `github-pages/callback.html` in this repo, published automatically by
> `.github/workflows/pages.yml` — nothing to upload by hand. Not needed for manual mode.

### Quick Start

```sh
git clone https://github.com/vdwolde/Song-Snitch.git
cd Song-Snitch
```

Run **`Start Song Snitch.bat`**. The first time it makes `.env` from `.env.example`, opens
it in Notepad and stops: fill in `SPOTIFY_CLIENT_ID`, save, and run the file again. (An
existing `.env` is never changed.) Without a client ID the host screen shows the setup
steps and the two redirect addresses.

`Start Song Snitch.bat` does the following:

1. Checks Node.js is on `PATH` (22.12+).
2. Installs dependencies on first run, after a failed install, or when `package.json` or
   `package-lock.json` changed.
3. Checks port 5178. If Song Snitch already runs, it opens the host screen. If another
   program uses the port, it says so and stops.
4. Builds the client, if a source or package file changed since the last build. Then it
   starts the server bound to your LAN, and prints the host's own URL and the URL phones
   should join. The first LAN connection may trigger
   a Windows Firewall prompt; choose **Private networks** and **Allow**, or phones won't
   connect.

> [!TIP]
> **Manual fallback** (no script): `npm install && npm run build`, then
> `set BIND_LAN=1&& set OPEN_BROWSER=1&& npm run serve` (PowerShell:
> `$env:BIND_LAN=1; $env:OPEN_BROWSER=1; npm run serve`). Omit `BIND_LAN` to stay
> loopback-only, e.g. while developing alone. `npm start` without it serves this PC only.

### Using the App

1. On the host laptop, open `http://127.0.0.1:5178/host` and connect Spotify (Premium).
2. Choose where the songs come from (**Everyone picks songs**, or **Everyone's top
   tracks**), how many songs each player adds, an optional theme, the time to answer (off,
   30 or 60 seconds), and whether the next song starts by itself.
   Then create the room. The lobby shows how to join and what it still waits for.
3. Each player scans the QR code, which fills in the room code, or opens the address shown
   and types the code. They pick a name and a free colour. In manual mode they search for and submit that many songs; in top-tracks
   mode they tap **Connect Spotify** (needs internet for that one step) and their
   most-played songs are added automatically.
4. Once everyone's submitted enough, tap **Start game** on the host screen. Or pick a
   **Game leader** first: that player starts the game, reveals the answer and plays the next
   song from their phone.
5. Each round, the host plays a track while everyone guesses on their phone who added
   it. The host can choose **Reveal the answer** at any time. The TV and the phones show
   the answer at the same moment, and the TV shows who picked whom.
6. After the last round the final scores build up to the winner (players who share the top
   score all win), followed by the awards. **Copy results** puts the scores, the awards and
   every song with its link on the clipboard. **Play again** starts another game with the
   same players; **New room** starts over with a new code.

On a TV, choose **Full screen**. The screen stays awake while a room is open. Enter, Space,
the right arrow and Page Down (so also a presentation remote) run the main action: start the
game, reveal the answer, play the next song.

### Troubleshooting

| Symptom | Fix |
| --- | --- |
| No sound, and the host screen says Spotify could not start the song | Choose **Try again**. If it stays, check that Spotify Premium is still connected and that the browser may play sound |
| `node` "is not recognized" | Prepend it to `PATH` for this shell — see the Development base's `CLAUDE.md` § Windows dev-machine hygiene |
| "Another program uses port 5178" | Close that program, then run `Start Song Snitch.bat` again |
| Phones can't reach the join URL | Check for a dismissed Windows Firewall prompt; also confirm the router doesn't have AP/client (guest network) isolation enabled — test this before the party, not at it. If no phone arrives within a minute, the lobby lists these causes on screen |
| Top-tracks mode's "Connect Spotify" doesn't work | That one step needs internet (it opens Spotify's own site, then a small GitHub Pages page bounces back) — a phone with WiFi but no mobile data, or a WiFi network with no internet uplink, can join and use manual mode but not this |
| "Spotify Premium is required to host" | The Web Playback SDK needs a full Premium plan — Premium Mini/Lite aren't supported |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Project Workflow

Default branch is **`main`**. Solo personal project: no PR review process,
changes land directly.

```mermaid
gitGraph
   commit id: "main"
   branch feature/example
   checkout feature/example
   commit id: "build feature"
   checkout main
   merge feature/example tag: "review → main"
```

| Branch | Purpose | Auto-deploys to |
| --- | --- | --- |
| **`main`** | Stable code | GitHub Pages — the `github-pages/` folder only, see [Deployment](#deployment); the game itself never deploys anywhere |
| **`feature/*`** | Larger changes, merged back into `main` | — |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Deployment

The game itself has no deployment target: it runs only on the host's own laptop. The one
exception is the Spotify login bounce page for top-tracks mode, see
[.claude/DECISIONS.md](.claude/DECISIONS.md) ADR-006.

| What | Where | Trigger |
| --- | --- | --- |
| The `github-pages/` folder (`callback.html`, `index.html`) | GitHub Pages | `.github/workflows/pages.yml`, when a file there or the workflow itself changes, and only if its tests pass |
| Server, host screen, player screen | The host's own laptop | `Start Song Snitch.bat` — never deployed. `npm start` serves this PC only |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Design Language & Brand

Song Snitch follows the vdWolde Brand Guide v1.3 with the Amber signal colour; the rules, colours and
type live in [branding/DESIGN.md](branding/DESIGN.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Project Structure

```text
shared/               Wire contract shared between client and server, and the top-tracks picker
server/               Fastify + WebSocket backend, Spotify integration, in-memory game state
src/                  React client — host screen, player screen, shared styles
scripts/              The launcher's build step
github-pages/         Published to GitHub Pages — the Spotify OAuth bounce page and an index page
.github/workflows/    CI (typecheck, test, build) and the GitHub Pages deploy
.claude/              Agent-facing docs — architecture, security, decisions, and more
```

A fully annotated file map and code patterns live in
[.claude/ARCHITECTURE.md](.claude/ARCHITECTURE.md) and
[.claude/STACK.md](.claude/STACK.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Contributing & Code Quality

- **Quality gate:** `npm run typecheck && npm test`.
- **Code review:** runs only when you ask for one by name; the command is then
  **`/code --changes`** (configured by [.claude/REVIEW.md](.claude/REVIEW.md)).
- **AI agent guides** live under [.claude/](.claude/), routed from [CLAUDE.md](CLAUDE.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Documentation

| Document | What's inside |
| --- | --- |
| [CLAUDE.md](CLAUDE.md) | Entry point for AI agents: hard rules + routing index |
| [.claude/PRODUCT.md](.claude/PRODUCT.md) | Goals, non-goals, known gaps |
| [.claude/ARCHITECTURE.md](.claude/ARCHITECTURE.md) | Structure, data flow, deployment topology |
| [.claude/DOMAIN.md](.claude/DOMAIN.md) | Game state model, scoring, round lifecycle |
| [.claude/API.md](.claude/API.md) | HTTP routes and the full WebSocket protocol |
| [.claude/STACK.md](.claude/STACK.md) | Conventions, patterns, commands, quality gates |
| [.claude/SECURITY.md](.claude/SECURITY.md) | Threat model, controls, secrets |
| [branding/DESIGN.md](branding/DESIGN.md) | Brand tokens, layout, accessibility |
| [.claude/DECISIONS.md](.claude/DECISIONS.md) | ADR log — why things are the way they are |
| [.claude/GLOSSARY.md](.claude/GLOSSARY.md) | Project-specific terms |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## License

All rights reserved — Thomas van der Wolde (vdWolde). Personal project, not licensed
for reuse or redistribution.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<p align="center"><img src="branding/readme/divider.png" alt="" width="800" /></p>

## Contact

**Thomas van der Wolde** (vdWolde) — [https://vdwolde.com/](https://vdwolde.com/)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/readme/footer-dark.png" />
  <img src="branding/readme/footer-light.png" alt="By vdWolde, vdwolde.com" width="800" />
</picture>

<!-- MARKDOWN LINKS & IMAGES -->
[Node.badge]: https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=node.js&logoColor=white
[Node-url]: https://nodejs.org/
[TypeScript.badge]: https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white
[TypeScript-url]: https://www.typescriptlang.org/
[React.badge]: https://img.shields.io/badge/React-61DAFB?style=for-the-badge&logo=react&logoColor=black
[React-url]: https://react.dev/
[Fastify.badge]: https://img.shields.io/badge/Fastify-000000?style=for-the-badge&logo=fastify&logoColor=white
[Fastify-url]: https://fastify.dev/
