# ren

SolidJS and strict TypeScript for web, PWA and Tauri. Keep this the single root guide. Start with the [architecture](docs/ARCHITECTURE.md) for process boundaries, state or protocol changes.

## Live services and host isolation

- Never read or open another host's paths or IDs locally. Set `data-host-id` on every new thread or workspace surface. See [host boundaries](docs/ARCHITECTURE.md#hosts-and-data-host-id).
- Reserve `:5173` for the daily app (`ren-app`, `pnpm run start`). Never start dev there. The main checkout uses `:5174` (`ren-dev`, `pnpm run dev`).
- `pnpm run up` manages the live daemon at `127.0.0.1:6768` (`~/.local/state/ren/daemon`). Even in worktrees Vite and `start` proxy `/ws` there unless you set `REN_DAEMON_URL`. Use [isolated QA](docs/TESTING.md#server-isolation--daily-driver-guardrails) for writes.
- Never stop, signal or restart the live daemon from an agent turn. Never install, bootstrap, boot out or kickstart the `dev.renhq.server` LaunchAgent. It serves the daily app and can restart your own thread's daemon.

## Working conventions

- Keep components thin and logic in `src/lib/<subsystem>/`. Check [allowed imports](src/test/contracts/folderImports.json), [Settings pages](src/lib/settings/settingsTabs.ts) and [UI primitives](src/components/ui/) at the source.
- Preserve the [browser floor](docs/ARCHITECTURE.md#browser-support) of Chrome/Edge 121+, Firefox 128+, Safari and WKWebView 17+.
- **Solid 2** stages writes until the next microtask. Derive with memos, split effects into tracked compute and untracked apply, and return cleanup from effects and `onSettled`. Use [stable list keys](docs/ARCHITECTURE.md#lists-and-hover). Wrap props read in handlers, timers or async work in component-scope `createMemo`. Pass named memos in place of inline conditions.
- Put shared CSS primitives in `@layer primitives` and leave component CSS Modules unlayered. Follow [design guides](docs/DESIGN_SYSTEM.md) and [UI terms](docs/TERMINOLOGY.md) for copy and code names. Keep SDK and stored keys intact.
- For [daemon work](packages/daemon/AGENTS.md), follow the [fork guide](packages/daemon/UPSTREAM_GUIDE.md). Look up subsystem differences in the [delta ledger](packages/daemon/UPSTREAM.md). Log [external workarounds](docs/UPSTREAM_WORKAROUNDS.md) with removal triggers in the same change. Get approval before filing upstream issues.
- No code comments or speculative complexity. Keep docs evergreen without dates, SHAs, PR links or history.

## Verification

Run `pnpm run build:daemon` after `pnpm install`. Follow the [checks matrix](docs/TESTING.md) for every affected area, including WebKit for UI and [native checks](src-tauri/AGENTS.md) for shell changes. Test logic, boundaries, security and keyboard/focus flows. Never mirror single-component source, CSS or copy, or fake layout in jsdom.

## Shipping

- Before pushing small commits to `main`, run `gh run list --branch main --limit 5`. Report any failing workflow and first red commit. Leave unrelated failures alone.
- [Deploy](docs/RELEASING.md) web changes with `pnpm run deploy` from clean `origin/main`. See [setup](docs/SETUP.md) and [what to restart](docs/ARCHITECTURE.md#what-to-restart).
- Only `src-tauri/`, icons, entitlements and plists need a native build. Run `pnpm run deploy:ios` only when asked. Never push `v*` tags without approval.
