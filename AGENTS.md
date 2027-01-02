# ren

SolidJS and strict TypeScript for web, PWA and Tauri. Keep this the single root guide.

## Live services and host isolation

- Never stop, signal or restart the live daemon from an agent turn. It can own your thread.
- Never install, bootstrap, boot out or kickstart the `dev.renhq.server` LaunchAgent. It serves the daily app and can restart the daemon.
- Reserve `:5173` for the daily app (`ren-app`, `pnpm run start`). Never run dev there. The main checkout uses `:5174` (`ren-dev`, `pnpm run dev`).
- `pnpm run up` manages the live daemon at `127.0.0.1:6768` (`~/.local/state/ren/daemon`). Vite and `start` proxy `/ws` there by default, even in worktrees. Use [isolated QA](docs/TESTING.md#server-isolation--daily-driver-guardrails) for writes.
- Never read or open another host's paths or IDs locally. Follow [host boundaries](docs/ARCHITECTURE.md#hosts-and-data-host-id).

## Where to start

- [Setup](docs/SETUP.md) covers installs, services and environment.
- [Architecture](docs/ARCHITECTURE.md) covers runtime ownership, protocol and [allowed imports](src/test/contracts/folderImports.json). Solid 2 stages writes until the next microtask.
- For `server/` changes read [edge boundaries](docs/ARCHITECTURE.md#edge-server) and [what to restart](docs/ARCHITECTURE.md#what-to-restart).
- Start with [UI primitives](src/components/ui/) and [Settings pages](src/lib/settings/settingsTabs.ts). Follow the [design guides](docs/DESIGN_SYSTEM.md), [UI and code terms](docs/TERMINOLOGY.md) and [browser floor](docs/ARCHITECTURE.md#browser-support).
- Fix daemon defects in the [Paseo fork](packages/daemon/AGENTS.md). Follow the [fork guide](packages/daemon/UPSTREAM_GUIDE.md) and consult the [delta ledger](packages/daemon/UPSTREAM.md).
- Record [external workarounds](docs/UPSTREAM_WORKAROUNDS.md) with removal conditions. Get approval before filing upstream issues.
- Follow [type safety and guardrails](docs/ARCHITECTURE.md#type-safety-and-guardrails): model multi-state flows as discriminated unions, parse at untrusted boundaries, and fix compiler or lint root causes without casts, suppressions, or widened overrides.
- No code comments or speculative complexity. Keep docs evergreen without dates, SHAs, PR links or history.

## Verification

Use the [checks matrix](docs/TESTING.md), including WebKit for UI. Shell changes need the [native guide](src-tauri/AGENTS.md) and [bridge manifest](src-tauri/src/bridge.json).

## Shipping

- Before pushing small commits to `main`, run `gh run list --branch main --limit 5`. Report failing workflows and the first red commit. Leave unrelated failures alone.
- See [releases](docs/RELEASING.md) for web deploys. Only `src-tauri/`, icons, entitlements and plists need a native build.
- Run `pnpm run deploy:ios` only when asked. Never push `v*` tags without approval.
