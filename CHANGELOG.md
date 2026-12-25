# Changelog

All notable changes to `ren` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-25

### Added

- **Black surface mode:** choose between Slate and the new Black dark surface with rebuilt elevation hierarchy and theme-adaptive embedded visuals.
- **Subagent tree and unified reading navigation:** inspect active, waiting, and completed subagents (including harness and archived subagents) in one unified tree, step across subagents from the reading sheet and Quick Switcher, and jump back from the unified leading back pill in the thread title bar.
- **What's new dialog:** read release notes for the running version offline from Settings › About or the Left sidebar update notice.
- **Git file tree and Smart diff order:** browse Changes in a compact file tree or flat list from the unified View popover, sort diffs with Smart diff order via the Sort picker, and step through diffs on mobile with the swipeable Git stepper.
- **Archive thread shortcut:** archive the current thread from the keyboard, with overlay gating and focus continuity.
- **Idle main checkout auto-update:** automatically update a project's main checkout when its last active thread goes idle.
- **CLI forwarding:** run `ren-daemon` subcommands directly through `ren`.
- **Unresolved harness diagnostics:** surface unresolved harness issues directly in the Usage popover.
- **Drag starting threads:** drag and organize threads in the Left sidebar while they are still starting.

### Changed

- **New-thread experience:** use the centered New Thread canvas as the empty fallback with a borderless location strip, removing the temporary sidebar draft row and passive right sidebar sections.
- **Media tiles and unified lightbox:** standardize image and video attachment tiles with stage caps, a unified zoomable lightbox (including iOS trackpad zoom), and keyboard focus trapping.
- **Three-tier focus ring system and keyboard ergonomics:** introduce a three-tier focus ring system (inline controls, framed scroll panes, and bounded scroll regions), roving tabindex across lists and menus, held-Enter guards, live copy and confirmation announcements, and pass-through tooltips.
- **Quiet permanent copy rail and refined chrome:** replace hover-replacing copy buttons with a quiet permanent rail, polish Slate floating glass elevation and AA control contrast, unify corner icon badges, render editorial timeline error cards, and replace the boot wordmark with a machined app tile.
- **Motion and rendering performance:** open keyboard-triggered overlays instantly while tightening pointer springs, reduce layout thrashing across timeline, sidebar, composer, and popovers, and isolate reactive tracking to eliminate O(N) fan-out.
- **Server, host, and native hardening:** enforce typed edge route security policies and native command maps, persist `lastUsage` on stored threads, unify per-host config ownership, and enforce stricter Rust/Clippy lints with poison-safe locks and ACL sync tests.

### Fixed

- **Mid-send disconnect recovery:** recover in-flight messages across disconnects using receipts, queue tombstones, and wire-level rejection flags so failed sends never confirm falsely or deadlock retries.
- **Subagent and timeline continuity:** keep failed harness children of archived subagents visible and steppable, remove wheel-owner locking so nested tool details chain overscroll cleanly, preserve quota continuation across dividers, and prevent video preview height flicker and pillarbox sizing.
- **Sidebar and host config reliability:** keep thread placement and pins intact when a target folder is deleted, retry peer config reads on reconnect, and fix cross-tab draft folder cleanup.
- **Keyboard, IME, and touch polish:** preserve focus continuity across async transitions, dialogs, and armed confirmations (cancelling all armed confirmations on a single Escape), guard IME composition and repeated Enter keys, and keep phone split-pill touch targets disjoint and full-height.
- **Visuals, terminals, and local media:** resync terminal palettes on reconnect, isolate local lightbox image URLs from WebKit thumbnail caches, strip untrusted Markdown data attributes, and keep framed textarea scroll fades synchronized while typing.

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

[Unreleased]: https://github.com/renhq-dev/ren/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/renhq-dev/ren/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/renhq-dev/ren/releases/tag/v0.1.0
