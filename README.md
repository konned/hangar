<p align="center"><img src="build/icon.png" width="128" alt="Hangar icon"></p>

<h1 align="center">Hangar</h1>

<p align="center">A macOS desktop terminal for running many <a href="https://docs.claude.com/en/docs/claude-code/overview">Claude Code</a> agents at once: several Claude accounts side by side, tabs and split panes, sessions that keep running after you quit the app, and notifications when an agent finishes or needs you.</p>

<p align="center"><a href="README.pl.md">Polski</a> · <a href="docs/how-it-works.pl.md">How it works (PL)</a></p>

> **Note:** the app's interface is in Polish.
>
> Hangar is an independent project. It is not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic.

![Hangar: two Claude accounts, agents in tabs, statuses and usage limits](docs/screenshots/01-glowne-okno.png)

## Features

- **Multiple Claude accounts at once.** Each account is a separate Claude Code config folder (`CLAUDE_CONFIG_DIR`) with its own login, settings, history and usage limits, for example a personal Pro plan next to a company Team plan.
- **Tabs and tmux-style split panes.** Watch and type into up to four agents at once, from any account (⌘D, ⌘⇧D, ⌘⌥1–4, zoom with ⌘⇧⏎).
- **Sessions survive quitting the app.** Every agent runs in its own background process. Quit Hangar with ⌘Q and the agents keep working; open it again and it reattaches to them with their screen history. After a reboot, tabs resume their conversations with `--resume`.
- **Know who needs you.** Status on every tab (working, waiting for a decision, finished), native notifications, unread badges, ⌘J to jump to the next agent that needs attention, and a menu bar icon with every agent's status.
- **Usage limits at a glance.** The status bar shows the 5-hour and weekly limits of the active account, when they reset, and when you will hit them at the current pace. It also shows how full the context window is.
- **Keep the Mac awake.** Per tab (☕), optionally only until the agent finishes its task, or app-wide with the screen kept on as well. It keeps working while the app is closed.
- **A plain terminal too.** The "Ten komputer" (this computer) entry in the sidebar opens your normal login shell, without Claude, in a tab or pane next to the agents (⌘⌥T). It survives quitting the app just like the agents.
- **Artifact panel for HTML and Markdown.** When an agent writes or mentions an `.html` or `.md` file, a side panel previews it (Markdown rendered) and reloads it live. Clicking such a path in the terminal opens it there too.
- **Read the history while you type.** Scroll up and the input box stays pinned at the bottom, updated live, so you can keep typing while reading earlier output. Click it to jump back down.
- **Clickable file paths.** `src/app.ts:42` in the output opens in your editor at that line (Cursor, VS Code, Windsurf, Zed, Sublime, Xcode or the macOS default app).
- **16 colour themes** (Dracula, Tokyo Night, Catppuccin, Nord, Gruvbox, Solarized, GitHub…), optionally following macOS light/dark mode. Font options include a bundled JetBrains Mono, plus cursor and spacing settings.
- **Quick switcher (⌘P), search in the terminal (⌘F), hover cards with each tab's last prompt.**

## Screenshots

The projects, accounts and conversations below are made-up demo data.

| | |
|---|---|
| ![Four agents in split panes, including a plain terminal](docs/screenshots/03-panele.png) | ![Markdown report in the artifact panel](docs/screenshots/02-panel-artefaktow.png) |
| Split panes: agents from two accounts and a plain terminal | Artifact panel with a rendered Markdown report |
| ![Settings with 16 themes](docs/screenshots/04-ustawienia.png) | ![Light theme (Catppuccin Latte)](docs/screenshots/05-jasny-motyw.png) |
| Settings: themes, font, cursor | Light theme (Catppuccin Latte) |

## Requirements

- macOS on Apple Silicon (M1 or newer). Intel Macs are untested.
- [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) installed and on your `PATH`:
  ```sh
  curl -fsSL https://claude.ai/install.sh | bash
  ```
- A Claude subscription (Pro, Max, Team, Enterprise) or an Anthropic Console API key.

## Install

### Download a release

1. Download `Hangar-<version>-mac-arm64.zip` from [Releases](../../releases), unzip it and move `Hangar.app` to `/Applications`.
2. The app is not signed with an Apple Developer ID, so macOS blocks the first launch ("cannot be opened" or "is damaged"). Remove the quarantine flag once:
   ```sh
   xattr -dr com.apple.quarantine /Applications/Hangar.app
   ```
   Or open it once via System Settings → Privacy & Security → "Open Anyway".

### Build from source

You need Node.js 20 or newer and the Xcode Command Line Tools (`xcode-select --install`), because `node-pty` is a native module.

```sh
git clone https://github.com/konned/hangar.git
cd hangar
npm ci                # also rebuilds node-pty for Electron
npm start             # run in development mode
./install.sh          # build, sign ad hoc and install into /Applications
./dist.sh             # or: build a zip in dist/ to share
```

`install.sh` quits a running Hangar, moves the old app aside instead of overwriting it, so agents running in the background keep working, and opens the new version.

## Getting started

1. **Add an account:** click **+** next to "Konta" (Accounts). Hangar suggests a config folder such as `~/.claude-work`. For a new folder it opens a login tab right away; choose a subscription or Console login and sign in in the browser. To reuse a Claude Code login you already have, point the account to its folder, usually `~/.claude`. On first launch Hangar detects `~/.claude` and `~/.claude-*` on its own. Full guide in the app: Pomoc (Help) → "Jak dodać konto Claude".
2. **Open a session:** ⌘T, pick a folder and an account.
3. **Work on several agents:** split with ⌘D, switch with ⌘P, jump to whoever needs you with ⌘J.

## Keyboard shortcuts

| | |
|---|---|
| ⌘T / ⌘W / ⌘⇧T | new tab / close / reopen closed |
| ⌘⌥T | new plain terminal (no Claude) |
| ⌘1–9, ⌘⇧[ ] | switch tabs |
| ⌘J | next tab that needs you |
| ⌘P | quick switcher |
| ⌘F, ⌘G | search in the terminal |
| ⌘D / ⌘⇧D | split right / down |
| ⌘⌥1–4, ⌘⌥ arrows, ⌘⇧⏎, ⌘⌥W | layouts, move between panes, zoom, close pane |
| ⌘⇧A, ⌘O | artifact panel, open an HTML file in it |
| ⌘⇧O | open the current artifact in the browser (or ⌘-click a path) |
| ⌘⇧K / ⌘⌥K | keep awake (tab) / until the task is done |
| ⌘⇧E | keep the Mac and screen awake (app-wide) |
| ⌘, | settings: theme, font, cursor, editor |
| ⌘Q / ⌘⌥Q | quit (agents keep running) / quit and stop all sessions |
| Shift+Enter | new line in the prompt |
| ⌘← ⌘→ ⌥← ⌥→ ⌘⌫ | line start/end, word left/right, delete line |

## How it works

- Electron + [xterm.js](https://xtermjs.org/) + [node-pty](https://github.com/microsoft/node-pty), no other runtime dependencies.
- Each tab's `claude` runs inside a small detached "holder" process (`holder.js`), which owns the PTY and talks to the app over a Unix socket. That is what lets sessions outlive the app.
- Hangar starts Claude Code with an extra `--settings` file that adds hooks (`Stop`, `Notification`, `UserPromptSubmit`, `SessionStart`, `PostToolUse`) and a status line. They report status, usage limits and written HTML files to the app over `localhost` with a random token, and queue events on disk while the app is closed. Your own `settings.json` and status line keep working.
- Keeping the Mac awake uses the system `caffeinate` from a small helper process (`keeper.js`).
- App data: `~/Library/Application Support/Hangar` (`state.json` with your tabs, plus backups).

More detail, in Polish: [docs/how-it-works.pl.md](docs/how-it-works.pl.md).

## Privacy

Hangar sends nothing anywhere. It has no telemetry and makes no network requests of its own; everything stays on your Mac. Claude Code itself talks to Anthropic as usual.

## Contributing

Issues and pull requests are welcome. Good first contributions: Intel and universal builds, signing and notarization in CI.

## License

[MIT](LICENSE). Bundled JetBrains Mono font: [SIL Open Font License 1.1](src/fonts/JetBrainsMono-OFL.txt).
