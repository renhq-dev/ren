<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="ren" width="84" height="84" />
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <strong>A clean, fast workspace for your coding agents.</strong><br />
  Run 30+ harnesses, multiple accounts, and remote hosts in one local-first app. Serious tools when you reach for them, zero clutter when you don’t.
</p>

<p align="center">
  <a href="https://renhq.dev">renhq.dev</a> &nbsp;&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;&nbsp;
  <a href="#apps">Apps</a> &nbsp;&nbsp;
  <a href="#philosophy">Philosophy</a> &nbsp;&nbsp;
  <a href="#credits">Credits</a>
</p>

<p align="center">
  <img src="docs/assets/hero-desktop.webp" alt="ren on Mac with a thread open between the thread list and the right sidebar" width="100%" />
</p>

## Highlights

- **Your harnesses, your accounts.** Run Antigravity, Codex, DeepSeek, Grok Build, OpenCode, Pi, Cursor, GitHub Copilot, Amp, and Claude Code side by side. Choose from 30+ ACP harnesses and keep accounts separate. On supported harnesses, switch to an API key when your subscription hits its limit.
- **One sidebar for every host.** Connect a remote Linux host or another Mac. Follow threads, open terminals, inspect diffs, and check usage across hosts. Each host runs ren server with your existing CLI logins. No ren account required.
- **Inline visuals and Peek.** See HTML and SVG charts right in a reply, try an interactive mockup, or use Peek to read a linked thread without losing your place.
- **Subscribe to PR changes.** A thread can pick up where it left off when GitHub checks finish, a review comes in, a conflict appears, or the pull request merges.
- **Subagents, workflows, and swarms.** Delegate a task to a subagent. Write native QuickJS workflows in JavaScript to automate reviews and get structured verdicts. In Swarms, peers share a worktree and coordinate on one board.
- **Dictation with Gemini Live.** Get ren’s most accurate real-time dictation for code identifiers, file paths, and technical speech. Start with a [free Gemini API key](https://aistudio.google.com/apikey) and generous free limits, or transcribe offline on your host. Press `⌥Space` on Mac or tap the mic on iPhone or iPad.

### Performance

ren targets 120 fps while you scroll, switch panes, and stream replies. We measured the following on Apple silicon (arm64).

- **8.6 MB** for the signed macOS DMG, **20 MB** installed.
- **~250 MB** of RAM for the Mac app, steady across 100+ threads over 17+ hours.
- **~110 MB** of RAM for ren server, **0 MB** per closed thread.
- **< 1%** idle CPU for the Mac app and ren server combined.

## Quick start

Install and sign in to at least one supported coding CLI on your host. On Apple silicon, the [Mac app](#mac) can set up ren server for you without Node or npm.

For the command line, use **Node 22.18+** on **macOS or Linux** (WSL2 on Windows).

```sh
npm install --global renhq
ren up
```

Keep the terminal open and visit <http://127.0.0.1:5173>. On macOS, use `ren service install` in place of `ren up` to run ren server in the background.

If npm 12 warns about blocked install scripts for `node-pty` and `esbuild`, you can ignore the warning on macOS and Linux. Both ship prebuilt binaries.

To run from a Git checkout, you’ll also need **pnpm**.

```sh
git clone https://github.com/renhq-dev/ren.git && cd ren
pnpm install
pnpm run up
```

By default, ren server listens on `127.0.0.1:6768` and stores thread data in `~/.local/state/ren/daemon`. See [the setup guide](docs/SETUP.md) for background services on macOS and Linux, updates, settings, environment variables, and running alongside Paseo.

## Apps

### Mac

Install `ren.app` with Homebrew or build it from source with `pnpm run deploy:app`.

```sh
brew install --cask renhq-dev/tap/ren
```

On Apple silicon, open ren and choose **Use this Mac** to set up a managed host. Quitting the app leaves ren server running.

### iPhone & iPad

<p align="center">
  <img src="docs/assets/hero-ipad.webp" alt="ren on iPad with a thread and both sidebars open" width="68%" />
  &nbsp;
  <img src="docs/assets/hero-iphone.webp" alt="ren on iPhone with a thread and the message composer" width="25%" />
</p>

Join the [TestFlight public beta](https://testflight.apple.com/join/aHVaThwA) or use Safari. On your host, open `Settings > Hosts > Remote access`, turn on HTTPS over [Tailscale](https://tailscale.com), and scan the QR code with your device. For a Home Screen app, choose **Share > Add to Home Screen** in Safari. To build from source, see [the release guide](docs/RELEASING.md).

### Browser

Open <http://127.0.0.1:5173> on the host or use its Tailscale HTTPS URL from another device. On Mac, you can also install ren from Chrome or choose **File > Add to Dock** in Safari.

## Philosophy

To keep the focus on reading and steering threads, ren leaves a few things out by design.

- **No plugin UI.** Plugins extend parts of an IDE that ren doesn’t have.
- **Read-only Git and pull requests.** Inspect uncommitted changes, branch diffs, and commits. Use the terminal, your Git hosting service, or the thread itself to commit, pull, push, merge, or leave review comments.
- **No file editor or `ren.json` scripts.** Preview files in the right sidebar and run long-running commands in integrated terminals.
- **No separate prompt outline.** Use `⌘F` and the jump button to navigate long threads.
- **No live voice chat or system notifications.** Dictate into the composer. The sidebar shows which threads have finished or need your input.

## Development

Built with SolidJS, TypeScript, Vite, and Tauri.

```sh
pnpm run dev     # live Vite dev server on :5174
pnpm run start   # serve the deployed build on :5173
pnpm run check   # typecheck, lint, unit tests, and accessibility checks
pnpm run build   # production build + bundle-size check
```

Start with [CONTRIBUTING.md](CONTRIBUTING.md). See also [setup](docs/SETUP.md), [architecture](docs/ARCHITECTURE.md), [design system](docs/DESIGN_SYSTEM.md), [releases](docs/RELEASING.md), and [AGENTS.md](AGENTS.md).

## Credits

ren maintains a fork of [Paseo](https://github.com/getpaseo/paseo) in `packages/daemon/` for the daemon, client SDK, protocol, and CLI. Thanks to the Paseo team and community for building the foundation for running multiple harnesses together.

Copyright (c) 2025-present Mohamed Boudra and Paseo contributors. Licensed under the [Apache License 2.0](packages/daemon/LICENSE). See [NOTICE](NOTICE) for attribution and [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md) for differences from upstream.
