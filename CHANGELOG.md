# Changelog

All notable changes to `ren` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-23

Initial public release of `ren`: a local-first web, PWA, macOS, and iOS workspace for running parallel AI coding agent threads across 30+ harnesses, multiple accounts, and remote machines.

### Highlights

- **Local daemon (`@renhq/daemon`):** runs on `127.0.0.1:6768` with state in `~/.local/state/ren/daemon`, with no cloud account.
- **Multi harness and multi account:** Claude Code, Codex, OpenCode, Antigravity, Pi, Cursor, GitHub Copilot, Goose, and 30+ ACP harnesses side by side, with isolated accounts per CLI and Gemini/Anthropic API key fallback when a subscription hits quota.
- **Built-in agent features:** inline HTML/SVG visuals and sandboxed interactive prototypes, GitHub pull request watches, clickable Peek thread links, custom thread titles, prompt predictions, per-harness and per-model instructions, Skills manager, and integrated terminals.
- **Multi host sidebar:** connect extra Macs or Linux machines into one shared sidebar for threads, diffs, terminals, and usage quotas.
- **Voice dictation:** Gemini Live real time transcription with fallback to a local host model.
- **Mac, iPad, iPhone, and browser:** 120 FPS ProMotion web app and PWA, native macOS app (`brew install --cask renhq-dev/tap/ren`), and iOS/iPadOS TestFlight public beta.

[Unreleased]: https://github.com/renhq-dev/ren/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/renhq-dev/ren/releases/tag/v0.1.0
