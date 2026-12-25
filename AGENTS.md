# ren

Web, PWA, and Tauri workspace for AI coding agents on macOS, iPadOS, and iOS. The app uses SolidJS and strict TypeScript. Its daemon, `packages/daemon/`, is a maintained fork of Paseo.

## Guides

Read the one for the area you're changing. Some harnesses don't load nested guides, so open them from here.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): processes, security boundaries, daemon protocol, state, and rejected approaches.
- [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md): UI, icons, glass, keyboard, motion, and WebKit traps.
- [docs/TERMINOLOGY.md](docs/TERMINOLOGY.md): the glossary, and how to write UI copy.
- [docs/TESTING.md](docs/TESTING.md): visual QA, seeded sandboxes, and what a test run must not touch.
- [docs/RELEASING.md](docs/RELEASING.md): deploys, native builds, releases, and daemon upgrades.
- [docs/UPSTREAM_WORKAROUNDS.md](docs/UPSTREAM_WORKAROUNDS.md): workarounds for software `ren` doesn't own.
- [src-tauri/AGENTS.md](src-tauri/AGENTS.md): the native shell, its command ACL, and its checks.
- [packages/daemon/AGENTS.md](packages/daemon/AGENTS.md): the daemon guide. [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md) records every difference from Paseo.
- [scripts/sim/README.md](scripts/sim/README.md): the iOS Simulator driver.

## Code

- Keep protocol, state, reducers, reconciliation, and parsers in plain TypeScript under `src/lib/`, and keep `src/components/` thin. Put a new module in its `src/lib/<subsystem>/` folder; only helpers that several subsystems share stay at the top level.
- Write no code comments, and don't add complexity for speculative cases.
- Shared primitives go in `@layer primitives`. Component CSS Modules stay unlayered, so their rules win.
- `<For>` keys by identity. Reconcile timeline data and render other daemon lists with `<Keyed>`, or rows remount and lose their state ([details](docs/ARCHITECTURE.md#lists-and-hover)).
- Wrap props read in handlers, timers, or async code in a `createMemo` at component scope. Pass named memos as props instead of inline `&&` or ternaries.
- Use the UI terms from [TERMINOLOGY.md](docs/TERMINOLOGY.md#terms) in copy and in names `ren` declares. SDK fields and stored keys keep theirs.
- Content from another host must never be read or opened on this one. Set `data-host-id` on every new surface that renders thread content ([rules](docs/ARCHITECTURE.md#hosts-and-data-host-id)).

## Workarounds

- `ren` owns `packages/daemon/`, so fix a daemon defect there and record the change in its `UPSTREAM.md`.
- For anything else, add or update the entry in `docs/UPSTREAM_WORKAROUNDS.md` in the same change.
- When you upgrade a dependency, check its **Removable when**, and delete the code, guard, and entry together once it holds.
- Never file an upstream issue without approval.

## Docs

- Write down only what the code can't show: reasons, constraints, and traps. No dates or change history.
- State facts in full instead of pointing to a `ren` commit or pull request, because the history may not survive.
- `src/test/contracts/docsBudget.test.ts` limits the size of the `AGENTS.md` guides and checks every doc's links and paths.

## Tests

- Test nontrivial logic, protocol and state boundaries, security, server and daemon features, and real keyboard and focus flows.
- Don't write tests that mirror one component's source, CSS, or copy, or that fake layout in jsdom.
- `*.test.tsx` runs in the `dom` project, for rendering. `*.test.ts` runs in `node`, for logic.

## Commands

- `pnpm run build:daemon`: run after `pnpm install`; `@ren/*` resolves to `packages/daemon/packages/*/dist`.
- `pnpm run test:daemon [suite|--all]`: runs core suites by default; add `providers`/`plugins` for harnesses or `--all` on syncs/releases.
- `pnpm vitest run <files>` with `pnpm run typecheck && pnpm run lint` while working.
- Before handing off or shipping: run `pnpm run verify` (parallel `typecheck`, `lint`, and `build`), `pnpm vitest related --run <changed files>` (or affected suites), and `pnpm vitest run src/test/contracts/`. Docs-only needs just `docsBudget`, `terminology`, and `copy`.
- Run `pnpm run a11y -- --built` only when changing `src/styles/`, tokens, `src/components/ui/`, or `src/components/design/` (`/?design`).
- Run full `pnpm run test` (or `pnpm run check`) only when touching shared core or test/build plumbing (`src/lib/daemon/`, global stores, `src/test/`, `vitest.config.ts`, `package.json`, `packages/daemon/`) or cutting a release. Run once per change (skip repeats across worker/parent or clean rebase with unchanged `git patch-id`).
- `pnpm run qa:webkit`: run for UI, CSS, layout, scrolling, or motion changes; inspect screenshots. Reuse `--built` in one session. Headless WebKit skips `backdrop-filter` (glass looks unblurred; judge it in Chrome or the app).

## Running Servers

- `ren-app` (`pnpm run start`, `:5173`) is the user's daily app, and `ren-dev` (`pnpm run dev`, `:5174`) is the dev server. Both run from the main checkout. Never start a dev server on `:5173`.
- `pnpm run up` starts the app's daemon on `127.0.0.1:6768`, with its state in `~/.local/state/ren/daemon`. `/ws` goes there unless `REN_DAEMON_URL` is set, so a server you start in a worktree reaches the user's real threads.
- Never install, bootstrap, boot out, or kickstart the real `dev.renhq.server` LaunchAgent from an agent turn. It serves the user's app, and starting it can restart the daemon that runs your own thread.

## Shipping

- Before pushing to `main`, run `gh run list --branch main --limit 5`. If `main` is already red, name the failing workflow and its first red commit in your reply, and leave unrelated failures alone unless asked.
- Push small commits straight to `main`, then run `pnpm run deploy` from a clean checkout at `origin/main`.
- Restart `ren-app` or the daemon if the change needs it ([what to restart](docs/ARCHITECTURE.md#what-to-restart)).
- Web changes ship with the deploy alone. Only `src-tauri/`, icons, entitlements, and plists need a native build.
- Run `pnpm run deploy:ios` only when asked, and never push a `v*` tag without explicit approval.
