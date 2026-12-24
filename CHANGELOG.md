# Changelog

All notable changes to `ren` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-24

### Added

- **Markdown file preview:** render Markdown files in the file preview with a Preview/Source toggle and strict HTML sanitization.
- **Drag-and-drop organization:** reorder threads, drafts, and folders in the left sidebar, plus reorder Profiles and Usage rows in Settings.
- **Native macOS updates and service restart:** bridge the macOS native app updater into the web UI, add Check for updates in Settings › About with left sidebar handoff, add `ren restart` and local Background service restart, and add an iOS TestFlight update CTA.
- **Context handoff compaction:** support target-model context handoff compaction and activity pagination in `@renhq/daemon`.
- **Subagent model visibility:** show the model running on native harness subagents.
- **Automated TestFlight distribution:** automatically attach tagged iOS builds to the `Public Beta` group and submit them for Beta App Review in CI.

### Changed

- **Settings and update chrome:** reorganize Settings into two scopes with a utility footer, unify Settings and update notices in the left sidebar footer (dropping the footer version pill), and align Prompt predictions with Thread titles.
- **Timeline layout and pacing:** decouple step groups from the bottom turn working row, pace active step-group headers with dwell hold and swap transitions, refine timeline chrome to a 13px muted typographic hierarchy, and add resilient image loading with recovery and retry states.
- **Right sidebar and dialogs:** redesign the Changes row into a quiet two-line layout, move Thread Peek's Open thread action into the reading header, reorder Git location picker options above the drill-in row, and unify hover-only trailing actions.
- **Design system and copy:** standardize pills, tinted/armed buttons, copy controls, inline callouts, diagnostic blocks, status dots, keycaps, file chips, and selected rail rows; migrate setup, recovery, Background service, update, and splash cards to compact editorial cards; unify user-facing copy onto `ren` and `Host`.

### Fixed

- **New-thread flow:** eliminate UI jumps and intermediate states across new-thread creation and use the target host catalog for pending capabilities.
- **iOS composer and mobile timeline:** prevent iOS selection handle clipping when the keyboard is open, bound keyboard-open attachment and input heights, preserve 44px non-overlapping mobile touch targets on adjacent work rows, and keep mobile tail height stable across status changes.
- **macOS window chrome:** align macOS header controls vertically with the native traffic lights.
- **Prompt predictions:** add provider fallback with billing/auth cooldown and tighten triggering, repeat filtering, habits, and pin fallback.
- **Usage discovery and background work:** fix Claude Keychain and OpenCode Go usage discovery (including profile-scoped identity and `v1` overrides), and clear deleted background work on resubscribe and thread switch.
- **Timeline reconciliation and reconnects:** preserve running commands across separated steers and reused call lifecycles, apply server turn start times on reconnect, and fix left-edge clipping on usage header brand icons.

## [0.1.0] - 2026-12-23

Initial public release of `ren`: a local-first web, PWA, macOS, and iOS workspace for running parallel AI coding agent threads across 30+ harnesses, multiple accounts, and remote machines.

### Highlights

- **Local daemon (`@renhq/daemon`):** runs on `127.0.0.1:6768` with state in `~/.local/state/ren/daemon`, with no cloud account.
- **Multi harness and multi account:** Claude Code, Codex, OpenCode, Antigravity, Pi, Cursor, GitHub Copilot, Goose, and 30+ ACP harnesses side by side, with isolated accounts per CLI and Gemini/Anthropic API key fallback when a subscription hits quota.
- **Built-in agent features:** inline HTML/SVG visuals and sandboxed interactive prototypes, GitHub pull request watches, clickable Peek thread links, custom thread titles, prompt predictions, per-harness and per-model instructions, Skills manager, and integrated terminals.
- **Multi host sidebar:** connect extra Macs or Linux machines into one shared sidebar for threads, diffs, terminals, and usage quotas.
- **Voice dictation:** Gemini Live real time transcription with fallback to a local host model.
- **Mac, iPad, iPhone, and browser:** 120 FPS ProMotion web app and PWA, native macOS app (`brew install --cask renhq-dev/tap/ren`), and iOS/iPadOS TestFlight public beta.

[Unreleased]: https://github.com/renhq-dev/ren/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/renhq-dev/ren/releases/tag/v0.1.0
