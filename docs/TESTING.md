# Testing and live QA

## Required checks by change type

After `pnpm install` build the daemon as shown below. Iterate with `pnpm vitest run <files>`. Before handoff run each applicable row. Test behavior at the boundary, including failure, security and focus paths. Avoid single-component source, CSS or copy snapshots and simulated layout in jsdom.

| Change | Checks |
| --- | --- |
| Guides and documentation | `pnpm vitest run src/test/contracts/docsBudget.test.ts src/test/contracts/terminology.test.ts src/test/contracts/copy.test.ts` |
| Logic, state, protocol or server | `pnpm run verify` and `pnpm vitest related --run <changed files>` |
| UI, CSS, layout, scroll or motion | Logic checks plus [WebKit](#headless-webkit) with the matching scenario. Inspect the PNGs. |
| Tokens, `src/styles/`, `src/components/ui/` or `src/components/design/` | UI checks plus `pnpm run a11y -- --built` |
| `src/lib/i18n/` | `pnpm run regen`, `pnpm run i18n:check`, `pnpm run i18n:whats-new:check` and `pnpm vitest run src/test/contracts/i18n.test.ts` |
| Custom oxlint rules, Paseo or sandbox scripts, packing or iOS deployment scripts | `pnpm run verify` and `pnpm run test:scripts` |
| Daemon code | `pnpm run build:daemon`, `pnpm run test:daemon [suite]` and `pnpm run paseo check`. Use `--all` for syncs and releases. |
| Native shell code | [Cargo, Clippy and Simulator checks](../src-tauri/AGENTS.md#verification) |
| Shared plumbing (`src/lib/daemon/`, global stores, `src/test/`, `vitest.config.ts`, `package.json`, `packages/daemon/`) or release | Full `pnpm run test` or `pnpm run check` once per change |

## Continuous integration

`pnpm run verify` builds the daemon, runs static checks (including app, Node, ren-owned daemon, and builtin plugin typechecks), runs the full contract and CSS invariant suites, and builds the [web bundle](ARCHITECTURE.md#bundle). `pnpm run check` runs static checks, Node, DOM and accessibility tests. Neither runs the full scripts or daemon suites. Check [Vitest project selection](../vitest.config.ts) before filtering. Most script tests, including `qaWebkit.test.ts`, belong to Node.

See [Check](../.github/workflows/check.yml), [Rust](../.github/workflows/rust.yml) and [Fuzz UI](../.github/workflows/fuzz-ui.yml) for triggers. To reproduce individual jobs locally use the verified build.

- `pnpm run check:stability -- --built` exercises delayed startup and thread-to-draft switches in Chrome. Append `--browser webkit` to compare.
- `pnpm run fuzz:ui -- --preset default --built` runs exploratory Bombadil UI fuzzing against the sandbox (`scripts/fuzz/ren.spec.ts`); omit `--built` for Vite dev Solid diagnostics.
- `pnpm run a11y -- --built --concurrency 2` uses installed Chrome or `CHROME_PATH`.
- CI splits `server providers` and `e2e` into three shards each. Select one with `pnpm run test:daemon e2e --shard 1/3`. The default local run covers protocol, client, plugin, plugins, server and CLI.

## Server Isolation & Daily-Driver Guardrails

Follow [live service restrictions](../AGENTS.md#live-services-and-host-isolation). Keep the main dev server read-only. Changing the web port alone leaves the live daemon and state in use. For writes outside the sandbox set **both** `REN_STATE_DIR` to a temporary directory and `REN_DAEMON_URL` to a scratch daemon.

Use mocks or the sandbox for skill and CLI updates so they never touch live `~/.agents`, `~/.claude` or `~/.gemini`. For PR watches outside the sandbox use disposable state and a throwaway private repository.

## Headless WebKit

Run `pnpm run qa:webkit -- --list-scenarios` alone for [scenario](../scripts/qa-scenarios/index.ts) names, presets, descriptions and source files as JSON. Listing starts no browser or sandbox.

```sh
pnpm run qa:webkit -- --preset default --built --viewports desktop,ipad,phone --axe --out /tmp/ren-qa
pnpm run qa:webkit -- --preset stress --thread heavy --viewports desktop,narrow
pnpm run qa:webkit -- --scenario swarm-board --built --viewports desktop,phone
pnpm run qa:webkit -- --url 'http://127.0.0.1:5181/?design' --axe
```

Choose a URL, preset or scenario. A scenario supplies its preset unless overridden and excludes `--url` and `--script`. For a custom interaction before axe and capture, pass `--script` an ESM module exporting a default or named `run` function. See [the runner](../scripts/qa-webkit.mjs) for hook inputs and capture flags.

Reuse `--built` after verification. With a preset or scenario choose at most one of `--thread`, `--path` and `--entry`. Shell previews (`ios-setup`, `ios-setup-failed`, `macos-setup`) and `--lang en-XA` require dev mode.

Inspect the PNGs at the returned paths. Treat page, console, same-origin request, CSP and unexpected boot chunk errors as failures. Add `--axe` for serious and critical violations. WebKit can measure synthetic boot shifts even without native layout-shift support. `--max-cls` checks the larger available score and fails when neither is measured.

## Seeded QA sandbox

[Presets](../scripts/sandbox/presets.ts) start isolated daemons, fake harnesses, stubbed host tools and ephemeral Vite or built assets. For manual use run `pnpm run qa:sandbox -- --preset <name> [--built]` and stop with Ctrl+C. Use one Vite sandbox per checkout. Respect [host tool overrides](ARCHITECTURE.md#edge-server).

| Preset | Seeded state |
| --- | --- |
| `empty` | Onboarding controlled by `--state` |
| `default` | Dirty worktree, folders, pins, subagents, workflows, visuals, PR watch and schedules |
| `stress` | Heavy timeline, virtualized diff, long strings, CJK, RTL and emoji |
| `swarm` | Coordinator with active and finished swarms, peer work, a permission prompt and board activity |
| `live` | Streaming, actionable prompt, subagent, workflow follow-up, queued follow-up and error |
| `multi-host` | Primary, online peer and offline peer for [routing and provenance](ARCHITECTURE.md#hosts-and-data-host-id) |

- `--state` on `empty` selects `no-cli`, `cli-off`, `no-project`, `ready` or `daemon-down`. The last keeps the web server reachable.
- `--tailscale` selects `missing`, `stopped`, `no-https`, `ready` or `active`. In `no-https`, enabling exits successfully without serving. Read status back. The real CLI can block while HTTPS is disabled.
- `--server-mode` simulates `terminal` or `service`. Without it Vite reports `dev` and built assets report `terminal`.

## Layout and interaction

`/?design` runs without a daemon in dev and gallery mode. Production omits it, so built accessibility checks create a temporary gallery. Reuse `vite build --mode gallery` output with `--gallery-dir <dir>`. Preview shell chrome in dev with `?ren-shell=macos` or `?ren-shell=ios`.

| Viewport | Size and scale | Watch for |
| --- | --- | --- |
| `desktop` | 1440×900 @2× | Docked sidebars |
| `ipad` | 1024×768 @2× | Right sidebar docking |
| `ipad-portrait` | 820×1180 @2× | Popover right sidebar |
| `phone` | 390×844 @3× touch | Drawer, sheets and touch sizing |
| `narrow` | 360×800 @3× touch | Clipping and wrapping |

Drive visible controls through loading, empty, success, offline, error and stress states. Include cancellation and reload persistence. Check Tab order, rings, Escape layering, focus return, arrows, held Enter and reveal beneath floating chrome. Measure scroll range and frame positions directly. Reverse motion at roughly 30% and 70%.

For idle work, trace after settling in an isolated Chrome DevTools session. Expect no idle animation loops. Disconnect without taking focus. Headless WebKit skips backdrop blur, so judge glass in Chrome or the app. Distinguish automated evidence from physical checks of iPad corners and trackpad hover, Mac wallpaper compositing, microphone capture and haptic feel.

## Vitest

- Vitest substitutes a temporary `REN_STATE_DIR`. Use explicit fixture paths, [builders](../src/test/builders.ts) and [browser stubs](../src/test/domStubs.ts). Dispose resources and cancel pending work. Shuffle with `pnpm run test --sequence.shuffle` and replay with `--sequence.seed=<seed>`.
- Replay `runSeeded` cases with the reported seed and `pnpm vitest run <file> -t "<test name>"`. For daemon fuzzing run `pnpm run test:daemon protocol client server` or [isolate a file](../packages/daemon/UPSTREAM_GUIDE.md#porting-upstream-fixes).
- Node uses development Solid clients. Expose warnings with `pnpm run test --disableConsoleIntercept`. Create subjects in `createRoot`, return controls and disposer and drive writes outside the callback. Group one interaction's writes. Call `flush()` before dependent synchronous assertions or timer advances. Dispose the root.
- Use fake timers for debounces, holds and frames. A real delay can outlive `vi.waitFor`.
- `pnpm vitest run --project "dom*"` includes isolated location tests. [Shared preloading](../src/test/lazyImports.ts) covers nested literal dynamic imports. After releasing a gated mock, await its import before waiting for the UI.

### Multi-host

Run `pnpm vitest run src/test/multiHostChaos.test.ts` against [two isolated daemons](../scripts/sandbox/multi-host-fixture.ts). A peer draft must stay off primary and send once after reconnect.

Exercise [partial snapshots](ARCHITECTURE.md#several-hosts). A failed location list can unblock navigation while the catalog remains incomplete. An enabled peer can retain selection during an outage. Usage can outlive the display grace period.
