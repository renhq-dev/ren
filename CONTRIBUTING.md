# Contributing to ren

Thanks for helping improve `ren`. This guide covers setup, checks, and what a good pull request looks like. Engineering conventions live in [AGENTS.md](AGENTS.md), UI standards in [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md), and subsystem boundaries in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Prerequisites

- **Node 22.18+** (CI defaults to Node 26 and tests packaging on Node 22) and **pnpm 12**.
- **At least one supported AI coding CLI** installed and signed in (like Claude Code, Codex, or OpenCode) to run threads locally.
- **Rust and Xcode** only for native changes under `src-tauri/`. Install [Rust](https://rustup.rs) and Xcode Command Line Tools (`xcode-select --install`).

## Setup and local development

```sh
git clone https://github.com/renhq-dev/ren.git && cd ren
pnpm install && pnpm run build:daemon
```

- **`pnpm run up`** starts `ren`'s isolated daemon on `127.0.0.1:6768` and serves the built app on `http://127.0.0.1:5173`.
- **`pnpm run dev`** runs the live Vite dev server on `http://127.0.0.1:5174` and proxies `/ws` to the daemon on `:6768`, so keep `pnpm run up` running beside it.
- **`pnpm run build:daemon`** rebuilds `packages/daemon/` after you pull or edit it (it skips when sources are unchanged, and new worktrees reuse a matching build).

See [docs/SETUP.md](docs/SETUP.md#environment-variables) for environment variables and running a second copy of `ren` beside the first.

## Repository layout

- **`src/components/`** holds the thin SolidJS UI, with co-located `*.module.css`.
- **`src/lib/`** holds protocol, state, stream reducers, reconciliation, and parsers in pure TypeScript, tested with Vitest.
- **`server/`** is the thin HTTP and WebSocket edge that serves the app, proxies `/ws`, and runs the `ren` CLI (`up`, `service`, `update`).
- **`src-tauri/`** is the Tauri v2 shell for the native macOS, iOS, and iPadOS apps. See [docs/RELEASING.md](docs/RELEASING.md).
- **`packages/daemon/`** is `ren`'s maintained fork of [Paseo](https://github.com/getpaseo/paseo). Read the [fork guide](packages/daemon/UPSTREAM_GUIDE.md) before changing it.

## Regenerating files

Run `pnpm run regen` after editing translations or resolving conflicts in their sources. It runs `i18n:gen` and `i18n:review`. Vite and Vitest compile lazy locale modules from [catalogs](src/lib/i18n/catalogs) directly. Only the types, startup strings and loader map live in [generated](src/lib/i18n/generated).

`pnpm run i18n:review` refreshes [review manifests](src/lib/i18n/review) for catalog domains, What's new and native permission strings. Changes to the source or translation reset that entry to `draft`. A glossary change resets the whole locale. Use `pnpm run i18n:review --reviewed ja` only after reviewing every Japanese entry. Run `pnpm run i18n:check` to check for drift without writing files.

## Checks before opening a pull request

Run `pnpm run verify` for fast static, contract, and bundle checks, or the full suite from the repository root before opening a pull request:

```sh
pnpm run check && pnpm run build
```

`check` runs static checks (app, Node, ren-owned daemon, and builtin plugin typechecks, oxfmt, oxlint, stylelint, CSS Module checks, knip, i18n, Paseo, and iOS plist checks), unit tests, and accessibility checks. Use `pnpm run fmt` for the app, server, scripts, packaging, and ren-owned daemon code. `build` produces the production bundle and enforces the bundle size budget.

- **Daemon changes** (`packages/daemon/`): run `pnpm run paseo check` and the [relevant daemon suites](docs/TESTING.md#continuous-integration). Use `pnpm run test:daemon --all` for upstream syncs and releases.
- **Native changes** (`src-tauri/`): also run the [native checks](src-tauri/AGENTS.md#verification).

- **UI, CSS, layout, scroll, or motion changes:** check them in headless WebKit with `pnpm run qa:webkit` per [docs/TESTING.md](docs/TESTING.md), and attach screenshots to the pull request.

## Pull request guidelines

- **Keep pull requests small and focused.** One fix or feature per pull request is easier to review and revert.
- **Use Conventional Commits.** Format commit subjects and pull request titles as `type(scope): description` (for example `feat(settings): add export` or `fix: reconnect after sleep`). A local `commit-msg` hook in `.githooks/` and CI enforce this.
- **Test behavioral changes.** Add Vitest coverage for nontrivial logic, protocol and state boundaries, server and daemon features, and real keyboard and focus flows.
- **Write no code comments.** Prefer clear names and small functions; explain the why in the pull request description.
- **Follow the [terminology](docs/TERMINOLOGY.md#terms)** in user-facing copy and in the names you declare.
- **Add a line under `Unreleased`** in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), never in a public issue or pull request.

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
