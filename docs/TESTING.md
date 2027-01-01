# Testing and Live QA

## Required Checks by Change Type

Run `pnpm run build:daemon` after `pnpm install`. Iterate with `pnpm vitest run <files>` and `pnpm run typecheck && pnpm run lint`; before handoff or ship, run every row that matches your diff:

| Change type | Required checks |
| --- | --- |
| Guides and generated docs | `pnpm vitest run src/test/contracts/docsBudget.test.ts src/test/contracts/terminology.test.ts src/test/contracts/copy.test.ts` |
| Logic, state, protocol, or server | `pnpm run verify`, `pnpm vitest related --run <changed files>`, `pnpm vitest run src/test/contracts/` |
| UI, CSS, layout, scroll, or motion | Above + `pnpm run qa:webkit` (reuse `--built`, inspect PNGs; run matching `--scenario`) |
| Tokens, `src/styles/`, `src/components/ui/`, or `src/components/design/` | Above + `pnpm run a11y -- --built` |
| Heavy scripts (`scripts/paseo/`, `scripts/sandbox/`, `scripts/pack.mjs`, `scripts/deploy-ios.sh`) | `pnpm run verify` + `pnpm run test:scripts` |
| Daemon code (`packages/daemon/`) | `pnpm run build:daemon`, `pnpm run test:daemon [suite|--all]`, `pnpm run paseo check` |
| Native shell code (`src-tauri/`) | Native Cargo/Clippy/Simulator checks in [src-tauri/AGENTS.md](../src-tauri/AGENTS.md#verification) |
| Shared core / plumbing (`src/lib/daemon/`, global stores, `src/test/`, `vitest.config.ts`, `package.json`, `packages/daemon/`) or release | Full `pnpm run test` (or `pnpm run check`) once per change |

If a change alters canonical registries tracked by [FEATURE_MAP.json](FEATURE_MAP.json), run `pnpm run feature-map` and verify the result with `pnpm vitest run src/test/contracts/repoContracts.test.ts`.

## Continuous integration

[Check](../.github/workflows/check.yml) validates PR titles or pushed commits and prepares the daemon cache. After that, `verify` builds the web app, the test matrix runs node, dom and scripts (including offline Paseo checks), and eligible daemon shards and the accessibility scan run in parallel. The Node 22 pack job [smoke-tests](../scripts/smoke-pack.mjs) both tarballs with the verified web build. [Rust](../.github/workflows/rust.yml) splits macOS and iOS checks for native changes outside Markdown and changes to that workflow.

- The `timeline-qa` job runs WebKit against the verified build on desktop and phone. Test frame positions, scroll range and keyboard landings directly.
- The `stability` job runs `pnpm run check:stability -- --built` in Chrome. Append `--browser webkit` for WebKit. Both check delayed startup and thread-to-draft switches.
- Reproduce the CI accessibility scan with `pnpm run a11y -- --built --concurrency 2` (or isolate a slice with `--shard <index>/<total>`).
- `pnpm run test:daemon` defaults to `protocol client plugin server cli`. CI groups core suites with `plugins` and runs three shards each for `server providers` and `e2e`. Reproduce one with `pnpm run test:daemon e2e --shard 1/3`. Daemon code, workspace or lockfile changes, setup, daemon scripts and daemon job edits trigger these jobs. Use `--all` for syncs and releases.
- Locally `pnpm run verify` builds the daemon, runs static checks and builds the [web bundle](ARCHITECTURE.md#bundle). `pnpm run check` runs static checks, node, dom and accessibility scans. Run scripts and daemon suites separately.

## Primary: Headless WebKit (`pnpm run qa:webkit`)

Use headless WebKit for Safari and WKWebView fidelity. The runner uses cached Playwright WebKit without taking focus and prints screenshot paths as JSON. Treat page, console, same-origin request, CSP and unexpected boot chunk errors as failures. Add `--axe` for serious or critical accessibility violations. `clsSupported` indicates native `layout-shift` support. WebKit can still measure boot geometry changes (`syntheticCls`, null when unmeasured). `--max-cls <number>` checks the larger available score and fails if neither is available.

```sh
pnpm run qa:webkit -- --preset default --built --viewports desktop,ipad,phone --axe --out /tmp/ren-qa
pnpm run qa:webkit -- --preset stress --thread heavy --viewports desktop,narrow --out /tmp/ren-qa
pnpm run qa:webkit -- --scenario ui-monkey-chaos --built --viewports desktop,narrow
pnpm run qa:webkit -- --url 'http://127.0.0.1:5181/?design' --out /tmp/ren-qa --viewports desktop,ipad,phone --axe
```

- **Flags:** `--url <http/https>`, `--preset <name>`, or `--scenario <name>` select the target. A scenario supplies its preset unless overridden and excludes `--url` and `--script`. With a preset or scenario you can pass `--built`, `--state`, `--tailscale`, `--server-mode` and at most one of `--thread <alias>`, `--path <suffix>`, or `--entry <name>`.
- **Capture options** include `--lang <locale>` (`en-XA` requires dev), `--out <dir>`, `--viewports <list>` (default `desktop,phone`), `--wait-ms <ms>` (default `400`), and `--full-page`.
- Find scenario names, presets, descriptions and source files in `qaScenarios` in [FEATURE_MAP.json](FEATURE_MAP.json). Regenerate with `pnpm run feature-map`.
- Reuse `--built` after verification. Capture all viewports and states in one session. For custom interactions before axe and capture, pass `--script` an ESM module exporting a default or `run` async function. It receives `{ page, context, viewport, name, sandbox, outDir, targetUrl, bootRequests }`.
- Inspect the generated 2×/3× PNGs before reporting UI changes done.
- Headless WebKit skips `backdrop-filter`, so glass renders unblurred. Judge glass legibility in desktop Chrome or the real app.

## Seeded QA Sandbox (`qa:sandbox` & `--preset`)

Use seeded presets for daemon-backed UI QA instead of relying on `:6768`. Each preset boots isolated child daemon(s) (`HOME`, `REN_STATE_DIR`, stub `gh`, `tailscale`, and `launchctl`, hermetic fake providers covering every built-in harness) + ephemeral Vite (or `dist/` with `--built`) and cleans up automatically.

| Preset | Seeded state |
| --- | --- |
| `empty` | Onboarding and first-run cues controlled by `--state` |
| `default` | Dirty Git worktree, folders, pins, subagents, workflows, visuals, PR watch and schedules |
| `stress` | Heavy timeline, virtualized diff, long strings, CJK, RTL and emoji |
| `live` | Streaming, actionable prompt, subagent, workflow follow-up, queued follow-up and error |
| `multi-host` | Primary, online peer and offline peer for routing and `data-host-id` checks |

For manual checks run `pnpm run qa:sandbox -- --preset <name> [--built]` and stop with Ctrl+C. Use one Vite-backed sandbox per checkout.

- **`--state`** (`empty` only): `no-cli` (default), `cli-off` (harnesses installed but turned off), `no-project` (harness, 0 projects), `ready` (harness + project, 0 threads), `daemon-down` (web server up, daemon unreachable).
- **`--tailscale`**: `missing` (default), `stopped`, `no-https`, `ready`, `active`. `tailscale serve --bg --https=<port> …` and `… off` change the stub's state. In `no-https`, enabling exits `0` and serves nothing, so read the serve status back. The real CLI can also block there until HTTPS is enabled.
- **`--server-mode`**: `terminal` or `service` (LaunchAgent installed and loaded). Without it, Vite reports `dev` and `--built` reports `terminal`.
- **`--entry`** (`qa:webkit`, Vite only): `ios-setup`, `ios-setup-failed` (host probe fails), `macos-setup` (local server fails to start).
- Host commands must run through `TAILSCALE_BIN` and `LAUNCHCTL_BIN`, which the sandbox points at its stubs. An absolute path or an app-bundle fallback would reach the real tools.

## Secondary: DevTools Traces & Debugging (Chrome DevTools MCP)

Use Chrome DevTools MCP for traces or interactive debugging only. Use isolated `browser_session`, pass `sessionId` and `pageId`, disconnect cleanly and never steal focus. Avoid custom CDP drivers. Accessibility scans use installed Chrome or `CHROME_PATH`.

## Server Isolation & Daily-Driver Guardrails

- Manual servers on `:5181–:5184` still default to the live daemon and state. For writes outside the sandbox set `REN_STATE_DIR` to a temporary directory and `REN_DAEMON_URL` to a scratch daemon. Keep `:5174` read-only.
- Never run a dev server on `:5173` (`ren-app`) or mutate/restart `:6768` or `~/.local/state/ren` during QA.
- Never mutate `~/.agents`, `~/.claude`, or `~/.gemini` with live skill/CLI updates; use `qa:sandbox` or mocks.
- For `ren-pr-watch` QA, use `qa:sandbox` or a throwaway `REN_STATE_DIR` and a throwaway private repo.

## Dev Preview Flags & Viewport Matrix

- **`/?design`:** Daemon-free specimen (`Full`/`820`/`390` frames, `Normal`/`Stress` copy, optional `?only=<sections>`; target of `pnpm run a11y`). Vite enables it in dev and in `gallery` mode. `pnpm run a11y -- --built` makes a temporary `gallery` build because production `dist/` omits it. Pass `--gallery-dir <dir>` to reuse output from `vite build --mode gallery`.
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

- Vitest overrides inherited `REN_STATE_DIR` with a temporary directory for the run. Supply a fixture path when a test needs its own state.
- Node workers reset modules, timers and Vitest stubs before each file. Dispose resources and cancel pending work. Check order independence with `pnpm run test --sequence.shuffle` and replay with `--sequence.seed=<seed>`.
- Seeded frontend fuzz cases run in Vitest. Replay `runSeeded` failures with `pnpm vitest run <file> -t "<test name>"` and the reported seed. Run daemon fuzz cases with `pnpm run test:daemon protocol client server` or [isolate a file](../packages/daemon/UPSTREAM.md#porting-upstream-fixes). Native fuzz cases run under `cargo test`.
- Build threads, projects, locations, and models with `src/test/builders.ts`, and stub browser APIs with `src/test/domStubs.ts`.
- The `node` project uses the development client builds of `solid-js` and `@solidjs/web`. Run `pnpm run test --disableConsoleIntercept` to expose Solid warnings that Vitest can hide. Use the installed `solid-js` reactivity diagnostics guide to interpret them.
- Set up reactive test subjects in `createRoot`, return the controls and disposer, and drive writes outside the root callback. Use `flush()` from `solid-js` before synchronous assertions or timer advances that depend on staged writes. Keep writes for a single interaction together. Dispose each root after use.
- Run `pnpm vitest run --project "dom*"` for all jsdom tests. `dom` reuses threads with a fresh VM per file. `dom-location` uses isolated threads for tests that replace `window.location`. Before each suite, `src/test/lazyImports.ts` preloads the literal dynamic imports into `src/` registered by the loaded source modules, including nested imports. Avoid per-file preloads. After releasing a gated `vi.mock` factory, `await import()` it before waiting on the UI.
- Drive debounces, holds, and frames with fake timers (`advanceTimersByTimeAsync`, `advanceTimersToNextFrame`), never real timers inside `vi.waitFor`'s 1 s window.

### Multi-host

Run `pnpm vitest run src/test/multiHostChaos.test.ts` for recovery and routing through [two isolated daemons](../scripts/sandbox/multi-host-fixture.ts). A peer draft must stay off the primary and send once after reconnect.

Distinguish settled lists from authoritative snapshots in [host tests](ARCHITECTURE.md#several-hosts). Navigation may proceed after a failed location list while the catalog remains incomplete. During outages an enabled peer can retain selection even when navigation stops waiting. Usage survives the display grace period.

## iOS / iPadOS Simulator

See [src-tauri/AGENTS.md](../src-tauri/AGENTS.md#verification) for when to use one, and [scripts/sim/README.md](../scripts/sim/README.md) for how.
