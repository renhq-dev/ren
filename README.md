<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="ren" width="84" height="84" />
</p>

<p align="center">
  <strong>Every agent. Easy on the eyes.</strong><br />
  Run parallel threads across 30+ coding harnesses, multiple accounts, and remote machines in one calm, 120 FPS interface on Mac, iPad, iPhone, and any browser.
</p>

<p align="center">
  <a href="https://renhq.dev">renhq.dev</a> &nbsp;&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;&nbsp;
  <a href="#mac-ipad--iphone">Mac, iPad &amp; iPhone</a> &nbsp;&nbsp;
  <a href="#philosophy">Philosophy</a> &nbsp;&nbsp;
  <a href="#credits">Credits</a>
</p>

<p align="center">
  <img src="docs/assets/hero-desktop.webp" alt="ren workspace on macOS showing pinned threads, a 640px timeline with an inline latency chart, and changed files in the right sidebar" width="100%" />
</p>

## Highlights

- **Local daemon, no cloud account.** Everything runs on your machine (`127.0.0.1:6768`, state in `~/.local/state/ren/daemon`) with your existing CLI logins.
- **30+ harnesses and multiple accounts.** Run Claude Code, Codex, OpenCode, Antigravity, Pi, Cursor, GitHub Copilot, Goose, and other ACP harnesses side by side, with isolated accounts per CLI and API key fallback when a subscription hits quota.
- **Inline visuals, PR watches, and Peek.** Threads can show HTML and SVG charts inline, open interactive mockups in a dialog, watch GitHub pull requests quietly, and link related threads with clickable Peek cards.
- **Native workflows and swarms.** Run reusable JavaScript workflows in QuickJS and coordinate peer swarms on a shared SQLite board inside one worktree, with live progress in the right sidebar.
- **Multi host sidebar.** Add extra Macs or Linux machines so threads, terminals, diffs, and usage quotas across your hosts live in one sidebar.
- **Voice dictation.** Press `⌥Space` on Mac or tap the mic on iPad and iPhone to toggle Gemini Live dictation, with fallback to a local model on your host (460 MB, downloaded on first use).
- **Built for 120 FPS.** GPU composited springs, pane glides, streaming, and scrolling with full feature parity across Mac, iPad, iPhone, and any browser.

## Quick start

You need a **macOS or Linux host** (WSL2 on Windows), **Node 22.18+** (with **pnpm** for a git checkout), and at least one supported AI coding CLI installed and signed in.

```sh
npm install --global renhq
ren up                 # or ren service install on macOS
```

Then open **http://127.0.0.1:5173**.

If npm 12 warns that it blocked install scripts for `node-pty` and `esbuild`, you can ignore it on macOS and Linux since both ship prebuilt binaries.

Or run from a git checkout:

```sh
git clone https://github.com/renhq-dev/ren.git && cd ren
pnpm install
pnpm run up
```

See [docs/SETUP.md](docs/SETUP.md) for running in the background (`LaunchAgent` on macOS, `tmux`/systemd on Linux), updating, in-app settings, running alongside Paseo, and environment variables.

## Mac, iPad & iPhone

<p align="center">
  <img src="docs/assets/hero-ipad.webp" alt="ren on iPad landscape showing docked sidebars and thread timeline" width="68%" />
  &nbsp;
  <img src="docs/assets/hero-iphone.webp" alt="ren on iPhone showing touch timeline and composer" width="25%" />
</p>

- **Native macOS app (`ren.app`):** install with `brew install --cask renhq-dev/tap/ren` (or build from source with `pnpm run deploy:app`). You can also open `http://127.0.0.1:5173` in Chrome (`Install ren...`) or Safari (`File > Add to Dock...`).
- **iPad and iPhone:** join the [TestFlight public beta](https://testflight.apple.com/join/aHVaThwA) or add the PWA from Safari. On your Mac, turn on HTTPS over [Tailscale](https://tailscale.com) in `Settings > Hosts > Remote access` and scan the QR code. See [docs/RELEASING.md](docs/RELEASING.md) if you want to build the iOS app from source.

## Philosophy

ren focuses on reading and steering threads rather than trying to be an IDE. A few things are left out on purpose:

- **No plugins UI.** Plugin contributions target surfaces ren doesn't have.
- **Read only Git and PRs.** The Git dialog shows uncommitted changes, branch diffs, and commits without `Commit`, `Pull`, `Push`, `Merge`, or inline review comments. Those actions belong in the terminal, your forge, or with the thread itself.
- **No file editor or `ren.json` scripts.** Browse files in the right sidebar and preview them read-only. Use integrated terminals for long-running commands.
- **No prompt outline rail.** Find in thread (`⌘F`) and the jump button cover long threads without a second column competing with the timeline.
- **No realtime voice mode or OS notifications.** ren handles dictation into the composer and surfaces threads that finished or need input in the sidebar instead of sending badges or system alerts.

## Development

Built with SolidJS, TypeScript, Vite, and Tauri.

```sh
pnpm run dev     # live Vite dev server on :5174
pnpm run start   # serve the deployed build on :5173
pnpm run check   # typecheck, lint, unit tests, and accessibility checks
pnpm run build   # production build + bundle-size check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) to get started, plus [docs/SETUP.md](docs/SETUP.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md), [docs/RELEASING.md](docs/RELEASING.md), and [AGENTS.md](AGENTS.md).

## Credits

ren's daemon, client SDK, protocol, and CLI in `packages/daemon/` are a maintained fork of [Paseo](https://github.com/getpaseo/paseo), Copyright (c) 2025-present Mohamed Boudra and Paseo contributors, licensed under the [Apache License 2.0](packages/daemon/LICENSE). Huge credit to the Paseo team and community for building such a solid multi harness foundation. See [NOTICE](NOTICE) for attribution and [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md) for upstream differences.
