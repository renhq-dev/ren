# Testing and Live QA

## Required Checks by Change Type

Run `pnpm run build:daemon` after `pnpm install`. Iterate with `pnpm vitest run <files>` and `pnpm run typecheck && pnpm run lint`; before handoff or ship, run every row that matches your diff:

| Change type | Required checks |
| --- | --- |
| Docs only (`AGENTS.md`, `docs/`) | `pnpm vitest run src/test/contracts/docsBudget.test.ts src/test/contracts/terminology.test.ts src/test/contracts/copy.test.ts` |
| Logic, state, protocol, or server | `pnpm run verify`, `pnpm vitest related --run <changed files>`, `pnpm vitest run src/test/contracts/` |
| UI, CSS, layout, scroll, or motion | Above + `pnpm run qa:webkit` (reuse `--built`, inspect PNGs; run matching `--scenario`) |
| Tokens, `src/styles/`, `src/components/ui/`, or `design/` | Above + `pnpm run a11y -- --built` |
| Heavy scripts (`scripts/paseo/`, `scripts/sandbox/`, `scripts/pack.mjs`, `scripts/deploy-ios.sh`) | `pnpm run verify` + `pnpm run test:scripts` |
| Daemon (`packages/daemon/`) | `pnpm run build:daemon`, `pnpm run test:daemon [suite|--all]`, `pnpm run paseo check` |
| Native shell (`src-tauri/`) | Native Cargo/Clippy/Simulator checks in [src-tauri/AGENTS.md](../src-tauri/AGENTS.md#verification) |
| Shared core / plumbing (`src/lib/daemon/`, global stores, `src/test/`, `vitest.config.ts`, `package.json`, `packages/daemon/`) or release | Full `pnpm run test` (or `pnpm run check`) once per change |

If a change alters canonical registries tracked by [FEATURE_MAP.json](FEATURE_MAP.json), run `pnpm run feature-map` so `src/test/contracts/repoContracts.test.ts` stays green.

## Primary: Headless WebKit (`pnpm run qa:webkit`)

**Headless WebKit** is the primary UI QA engine because `ren` runs on WebKit (`WKWebView` and Safari PWA). Keep Chrome DevTools MCP for DevTools traces and interactive debugging, and `pnpm run a11y` (Playwright with installed Chrome, or `CHROME_PATH`) for axe checks. Do not build custom CDP drivers.

`qa:webkit` uses `playwright-core` with the cached macOS WebKit binary in `~/Library/Caches/ms-playwright/` and steals no macOS focus. It fails non-zero on `pageerror`, `console.error`, failed or `>= 400` same-origin requests, or (`--axe`) `serious`/`critical` axe violations, printing a JSON summary with screenshot paths.

```sh
pnpm run qa:webkit -- --preset default --viewports desktop,ipad,phone --axe --out /tmp/ren-qa
pnpm run qa:webkit -- --preset stress --thread heavy --viewports desktop,narrow --out /tmp/ren-qa
pnpm run qa:webkit -- --scenario multi-host-provenance --built --axe --out /tmp/ren-qa-scenarios
pnpm run qa:webkit -- --url 'http://127.0.0.1:5181/?design' --out /tmp/ren-qa --viewports desktop,ipad,phone --axe
```

- **Flags:** `--url <http/https>`, `--preset <name>`, or `--scenario <name>` (`--scenario` auto-selects its preset unless `--preset` overrides it, rejects `--url` and `--script`, and prints descriptions on `--scenario list`), `--thread <alias>` / `--path <suffix>` / `--entry <name>` / `--built` / `--state` / `--tailscale` / `--server-mode` (with `--preset` or `--scenario`), `--out <dir>`, `--viewports <list>` (default `desktop,phone`), `--axe`, `--wait-ms <ms>` (default `400`), `--script <path>`, `--full-page`.
- **Named scenarios (`scripts/qa-scenarios/`):** `multi-host-provenance` (`multi-host`), `host-settings-isolation` (`multi-host`), `sidebar-and-keyboard-flow` (`default`), `timeline-scroll-and-stream` (`live`), `composer-draft-mention-queue` (`live`), and `offline-reconnect-recovery` (`default`). Run `--scenario list` for full descriptions.
- **Single-session captures:** After `pnpm run verify` (or `pnpm run build`), pass `--built` and capture all needed viewports and states in one `qa:webkit --built --script ...` or `qa:sandbox --built` session instead of restarting Vite or the sandbox per screenshot.
- **Hook (`--script`):** ESM module exporting a default or `run` async function receiving `{ page, viewport, name, sandbox }` (`sandbox` holds the seeded manifest under `--preset`) to drive real interactions before `--axe` and capture.
- Inspect the generated 2×/3× PNGs before reporting UI changes done.
- Headless WebKit skips `backdrop-filter`, so glass renders unblurred. Judge glass legibility in desktop Chrome or the real app.

## Seeded QA Sandbox (`qa:sandbox` & `--preset`)

Use seeded presets for daemon-backed UI QA instead of relying on `:6768`. Each preset boots isolated child daemon(s) (`HOME`, `REN_STATE_DIR`, stub `gh`, `tailscale`, and `launchctl`, hermetic fake providers covering every built-in harness) + ephemeral Vite (or `dist/` with `--built`) and cleans up automatically.

| Preset | Seeded state |
| --- | --- |
| `empty` | 0 harnesses, 0 projects, 0 threads — onboarding & first-run cues, varied with `--state` |
| `default` | 2 temp git repos (dirty worktree), 8 threads, folders/pins/subagents, static+interactive visuals, PR watch, schedules |
| `stress` | 65 threads, 224-item heavy thread, 2,800-line diff (`> VIRTUAL_LINE_THRESHOLD`), long/CJK/RTL/emoji strings |
| `live` | Active streaming turn, live approvable permission prompt, running subagent/bg work, queued follow-up, error banner |
| `multi-host` | Primary + online peer (`buildbox`) + offline peer (`staging-gpu`) — host switchers, remote visuals/Git, `[data-host-id]` |

Run `pnpm run qa:sandbox -- --preset <name> [--built] [--state <s>] [--tailscale <s>] [--server-mode <m>] [--port <n>] [--json]` for persistent DevTools traces or manual interactive checks (prints JSON manifest; `Ctrl+C` cleans up). Vite allows one dev server per checkout, so run Vite-backed sandboxes one at a time.

- **`--state`** (`empty` only): `no-cli` (default), `cli-off` (harnesses installed but turned off), `no-project` (harness, 0 projects), `ready` (harness + project, 0 threads), `daemon-down` (web server up, daemon unreachable).
- **`--tailscale`**: `missing` (default), `stopped`, `no-https`, `ready`, `active`. `tailscale serve --bg --https=<port> …` and `… off` change the stub's state. In `no-https`, enabling exits `0` and serves nothing, so read the serve status back. The real CLI can also block there until HTTPS is enabled.
- **`--server-mode`**: `terminal` or `service` (LaunchAgent installed and loaded). Without it, Vite reports `dev`.
- **`--entry`** (`qa:webkit`, Vite only): `ios-setup`, `ios-setup-failed` (host probe fails), `macos-setup` (local server fails to start).
- Host commands must run through `TAILSCALE_BIN` and `LAUNCHCTL_BIN`, which the sandbox points at its stubs. An absolute path or an app-bundle fallback would reach the real tools.

## Secondary: DevTools Traces & Debugging (Chrome DevTools MCP)

Use Chrome DevTools MCP only for DevTools performance traces (idle `requestAnimationFrame` checks) or live debugging. Blink misses WebKit glass, `-webkit-*`, scroll anchoring, and subpixel paint quirks, so Chrome never substitutes for WebKit screenshots. Launch `browser_session` with `mode: "isolated"`, pass `sessionId` + `pageId`, disconnect cleanly, and never steal focus.

## Server Isolation & Daily-Driver Guardrails

- **Worktree ports (`:5181–:5184`):** Manual servers (`vite --port 5181` or `node server/index.ts --port 5181 --appDir dist`) default to `ws://127.0.0.1:6768` and `~/.local/state/ren`. For mutating sweeps outside `qa:sandbox`, set `REN_STATE_DIR=<tmp>` and `REN_DAEMON_URL` against a scratch daemon. `:5174` (`ren-dev`) is read-only only.
- Never run a dev server on `:5173` (`ren-app`) or mutate/restart `:6768` or `~/.local/state/ren` during QA.
- Never mutate `~/.agents`, `~/.claude`, or `~/.gemini` with live skill/CLI updates; use `qa:sandbox` or mocks.
- For `ren-pr-watch` QA, use `qa:sandbox` or a throwaway `REN_STATE_DIR` and a throwaway private repo.

## Dev Preview Flags & Viewport Matrix

- **`/?design`:** Daemon-free specimen (`Full`/`820`/`390` frames, `Normal`/`Stress` copy, `Motion` lab; target of `pnpm run a11y`). Only the Vite dev server has it. `pnpm run a11y -- --built` makes its own temporary build in the `gallery` mode, because `dist/` leaves the gallery out.
- **`?ren-shell=macos` / `?ren-shell=ios`:** Vite dev-only shell previews (`36px` top chrome, traffic lights, drag band).

| Preset | Size & DPR | Profile | Key layout check |
| --- | --- | --- | --- |
| `desktop` | `1440×900` @2× | Desktop | Split view with docked sidebars |
| `ipad` | `1024×768` @2× | iPad landscape | Right sidebar docking (`>= 920px`) |
| `ipad-portrait` | `820×1180` @2× | iPad portrait | Undocked popover right sidebar |
| `phone` | `390×844` @3× touch | iPhone | Touch sizing (`< 768px`), drawer, sheets |
| `narrow` | `360×800` @3× touch | Narrow stress | Truncation, wrapping, no overflow |

## QA Proof Checklist & Non-Drivable Paths

1. Drive real user controls (visible text, ARIA roles/labels, real clicks/drags/shortcuts), never internal store state.
2. Verify real keyboard traversal (`Tab`/`Shift+Tab` focus order and rings, `Escape` layering and focus return, arrow-key roving focus, held-`Enter` single-actuation safety, and scroll-reveal clearance behind floating chrome) alongside `qa:webkit` and `a11y`.
3. Verify **loading**, **empty**, **error/offline**, **active/success**, and **stress** (plus cancel/escape and reload persistence) with `0` console/page/HTTP errors.
4. For idle-work checks, record a Chrome DevTools trace after settle (`0` idle `rAF` loops); for motion, reverse mid-flight (`~30%`/`~70%`).
5. State explicitly as unverified: physical iPadOS `corner-shape`/Magic Keyboard hover, live macOS `NSVisualEffectView` wallpaper compositing, physical mic capture, how haptics feel.

## Vitest

- Build threads, projects, locations, and models with `src/test/builders.ts`, and stub browser APIs with `src/test/domStubs.ts`.
- The `node` project swaps `solid-js` for its production client build, because Node would load the server build, where effects never run. That build drops Solid's development warnings, so a test that asserts on one mocks `solid-js` with `solid-js/dist/dev.js`.
- `dom` files load every `src/` module that source code imports with `import()` before their tests (`src/test/lazyImports.ts`); never preload lazy views per file. After releasing a gated `vi.mock` factory, `await import()` it before waiting on the UI.
- Drive debounces, holds, and frames with fake timers (`advanceTimersByTimeAsync`, `advanceTimersToNextFrame`), never real timers inside `vi.waitFor`'s 1 s window.

## iOS / iPadOS Simulator

See [src-tauri/AGENTS.md](../src-tauri/AGENTS.md#verification) for when to use one, and [scripts/sim/README.md](../scripts/sim/README.md) for how.
