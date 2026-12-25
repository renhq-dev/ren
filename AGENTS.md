# ren

Web, PWA, and Tauri workspace for AI coding agents on macOS, iPadOS, and iOS. SolidJS + strict TypeScript; `packages/daemon/` is a maintained fork of Paseo. Single root guide (no `CLAUDE.md`/`GEMINI.md` duplicates).

## Guides

Open the relevant guide (harnesses may not auto-load nested ones):

- [docs/FEATURE_MAP.json](docs/FEATURE_MAP.json): auto-generated DAG, routes, plugins/RPCs, Settings pages, shell commands, QA scenarios, contracts (`pnpm run feature-map`).
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): processes, security/host boundaries, daemon protocol, state, rejected approaches.
- [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md): UI rules, primitives catalog, `docs/design/` guides.
- [docs/TERMINOLOGY.md](docs/TERMINOLOGY.md): UI glossary and copy rules.
- [docs/TESTING.md](docs/TESTING.md): change-type checks matrix, WebKit QA, sandboxes, isolation rules.
- [docs/RELEASING.md](docs/RELEASING.md): deploys, native builds, releases, daemon upgrades.
- [docs/UPSTREAM_WORKAROUNDS.md](docs/UPSTREAM_WORKAROUNDS.md): external workarounds and removal triggers.
- [src-tauri/AGENTS.md](src-tauri/AGENTS.md): native shell, command ACL, Rust/iOS checks.
- [packages/daemon/AGENTS.md](packages/daemon/AGENTS.md) & [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md): daemon guide and Paseo deltas.
- [scripts/sim/README.md](scripts/sim/README.md): iOS/iPadOS Simulator driver.

## Safety & Live Environment

- **Host isolation:** never read or open another host's paths/IDs locally; set `data-host-id` on every new thread/workspace surface ([rules](docs/ARCHITECTURE.md#hosts-and-data-host-id)).
- **Live servers:** `ren-app` (`pnpm run start`, `:5173`) is the daily app; `ren-dev` (`pnpm run dev`, `:5174`) is dev (main checkout). Never start a dev server on `:5173`.
- **Live daemon:** `pnpm run up` runs on `127.0.0.1:6768` (`~/.local/state/ren/daemon`); `/ws` targets it unless `REN_DAEMON_URL` is set, so worktree servers reach live threads. Never install, bootstrap, boot out, or kickstart `dev.renhq.server` LaunchAgent from an agent turn — it serves the daily app and can restart your thread's daemon.

## Code & Docs

- Put logic/state/protocol/parsers in `src/lib/<subsystem>/` (acyclic DAG: `docs/FEATURE_MAP.json`), `src/components/` thin; no code comments or speculative complexity.
- Follow [Browser Support](docs/ARCHITECTURE.md#browser-support) (Chrome/Edge 121+, Firefox 128+, Safari & WKWebView 17+).
- **Non-linted SolidJS traps:**
  - `<For>` keys by identity — reconcile timeline data and render other daemon lists with `<Keyed>` or rows remount and lose state ([details](docs/ARCHITECTURE.md#lists-and-hover)).
  - Wrap props read in handlers, timers, or async code in `createMemo` at component scope; pass named memos instead of inline `&&`/ternaries.
- Put shared CSS primitives in `@layer primitives`; keep component CSS Modules unlayered. Use [TERMINOLOGY.md](docs/TERMINOLOGY.md#terms) for UI copy/names (SDK/stored keys keep theirs).
- Fix daemon bugs in `packages/daemon/` (`UPSTREAM.md`); log external workarounds in `docs/UPSTREAM_WORKAROUNDS.md` in same change; never file upstream issues unapproved.
- Keep docs evergreen (no dates, SHAs, PR links, or history). Test logic, boundaries, security, and keyboard/focus flows — never mirror single-component source/CSS/copy or fake layout in jsdom.

## Verification

Run `pnpm run build:daemon` after `pnpm install`. Match checks to your diff ([matrix & flags](docs/TESTING.md)):

- **Code:** `pnpm run verify`, `pnpm vitest related --run <files>`, `pnpm vitest run src/test/contracts/` (docs-only: `docsBudget`, `terminology`, `copy`)
- **UI/CSS/motion:** add `pnpm run qa:webkit` (`--built`; inspect PNGs; WebKit skips `backdrop-filter`); tokens/`ui/`/`design/` add `pnpm run a11y -- --built`
- **Scripts/Daemon:** `pnpm run test:scripts` (heavy scripts); `pnpm run build:daemon` + `pnpm run test:daemon [suite|--all]` (daemon)
- **Core/plumbing/release:** full `pnpm run test` (or `pnpm run check`) once per change

## Shipping

- Run `gh run list --branch main --limit 5` before pushing; if `main` is red, name failing workflow + first red commit, leaving unrelated failures alone.
- Push small commits to `main`, run `pnpm run deploy` from clean `origin/main`, and restart `ren-app`/daemon when needed ([what to restart](docs/ARCHITECTURE.md#what-to-restart)).
- Web ships via deploy alone; only `src-tauri/`, icons, entitlements, and plists need a native build. Run `pnpm run deploy:ios` only when asked; never push `v*` tags without approval.
