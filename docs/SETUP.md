# Setup and configuration

Detailed setup, background services, in-app features, and environment variables for `ren`. For the quick start, see [README.md](../README.md).

## How `up` works

`pnpm run up` (or `ren up` from npm) handles setup automatically:

- In a checkout, runs `pnpm run build:daemon` on each start and reuses matching builds.
- Starts the headless daemon on `127.0.0.1:6768`, upgrading it cleanly with `--keep-terminals` when its version or build ID differs.
- Serves the web app from `~/.local/state/ren/app` on `http://127.0.0.1:5173`, proxying `/ws` to the daemon. A checkout builds the app only if the deployed `index.html` is missing. Use `pnpm run deploy` to [publish web changes](RELEASING.md#deploy-web-updates).

Press `Ctrl+C` to stop the web server. The daemon stays running in the background; stop it with `node server/cli.ts daemon stop` (or `ren daemon stop` from npm).

Packaged installs ship the web app and pin `@renhq/daemon` to the same version. `ren --version` prints both. `ren daemon <command>` manages the daemon. Agent and resource commands target `<REN_STATE_DIR>/daemon` unless overridden by `--home`, `--host`, `REN_DAEMON_HOME` or `REN_DAEMON_HOST`.

### Updating

For global npm installs, `ren update` installs the latest package and verifies that a matching background service serves the new build. If you run ren in a terminal, start `ren up` again after the upgrade.

```sh
ren update
```

For a git install, run the update from a clean `main` checkout tracking `origin/main`.

```sh
node server/cli.ts update
```

This fast-forwards `main`, runs `pnpm install --frozen-lockfile` and `pnpm run deploy`, and restarts the LaunchAgent if it belongs to this checkout. Restart a terminal-run server to load server changes. Both update commands accept `--check` to report available updates. Open clients offer `Reload` when a web update is ready.

## Background service

`pnpm run up` stops when you close its terminal. On macOS, install it as a LaunchAgent (`ren service install` from npm, or `pnpm run service:install` from a checkout) so your Mac, iPad, and iPhone stay connected across reboots:

```sh
pnpm run service:install    # build if needed, then install and start the LaunchAgent
pnpm run service:status     # check LaunchAgent, :5173 server, and :6768 daemon
pnpm run service:restart    # restart the server and daemon after server/* or daemon updates
pnpm run service:uninstall  # remove the LaunchAgent (leaves threads and state intact)
```

This writes `~/Library/LaunchAgents/dev.renhq.server.plist` with your current `PATH` (plus `PORT`, `HOST`, `REN_ALLOWED_HOSTS`, and `REN_NO_UPDATE_CHECK` when set) and logs to `~/.local/state/ren/ren-app.log`. Packaged installs keep the same entry path across `ren update`, and the server exits with code 75 after an upgrade so launchd relaunches it on the new release.

### Managed Mac host

On Apple silicon builds with [managed onboarding enabled](RELEASING.md#release-the-apps), choose `Use this Mac` to download and verify ren host. If asked, open System Settings, allow ren under Login Items and retry. Quitting ren.app leaves the host running. Node and npm are unnecessary.

From `Settings > Hosts`, choose `Install command-line tools` and confirm in the Mac setup screen. The command at `~/.local/bin/ren` follows the active runtime. Add `~/.local/bin` to your shell PATH if needed. Existing commands are preserved.

An npm host keeps running until you choose `Switch to managed host` and confirm. Finish active work first. If you run `ren up` in Terminal, stop it before confirming. The switch keeps your state, saves the old LaunchAgent in `npm-service.plist` under the state directory and leaves the npm package installed. Checkout hosts stay on their checkout.

macOS runs `dev.renhq.host` from ren.app and loads the current runtime in `~/Library/Application Support/dev.renhq.ren/runtimes`. Use `ren update` or `ren update --when-idle` to request an update. The host never installs an update on its own.

### Managed Linux host

On Linux x64 or arm64 with systemd user services, install `curl`, `jq` and `minisign`, then run the [installer](../scripts/install-host.sh). It verifies the signed manifest and archive hash before running `./ren service install` from the extracted tarball. Existing npm and checkout state stays with its owner.

```sh
curl -fsSL https://raw.githubusercontent.com/renhq-dev/ren/main/scripts/install-host.sh | sh
ren="${XDG_DATA_HOME:-$HOME/.local/share}/ren/runtimes/current/ren"
"$ren" service status
```

Use the same path for `service restart` or `service uninstall`. Uninstall keeps state and runtimes. The service uses its private Node executable. Login-shell tools stay on the normal user PATH. For a terminal install, keep `ren up` running in `tmux`.

`update --check` only reads release metadata. Run `update` or `update --when-idle` to request a signed upgrade. Use `update --status` or `update --cancel` to inspect or cancel a pending request. A failed boot restores the previous runtime unless the SQLite reader requirements changed. If recovery is required, check `journalctl --user -u ren-host.service` and repair the new runtime or restore a compatible backup before restarting.

## Remote access and native apps

- **iPhone and iPad over Tailscale:** HTTPS is required for microphone dictation and clipboard access. Open `Settings > Hosts > Remote access` on the host and choose `Turn on`, or run:

```sh
tailscale serve --bg --https=5173 http://127.0.0.1:5173
```

Scan the QR code in Settings or open the printed `https://<your-mac>.<your-tailnet>.ts.net:5173` URL in Safari, then tap `Share > Add to Home Screen`. To listen on plain HTTP on your local network instead, pass `HOST=0.0.0.0` to `pnpm run up`.
- **Native macOS app (`ren.app`):** install [Rust](https://rustup.rs) and Xcode Command Line Tools (`xcode-select --install`), then run `pnpm run deploy:app`. This builds an unsigned `ren.app` into `/Applications` (`REN_APP_DEST=/tmp/ren.app` puts it elsewhere). `ren.app` defaults to the local service (port `5173` unless configured otherwise) and leaves it running when you quit. In `Settings > Hosts > Primary host`, choose a connected host with a `wss://` edge address and confirm its HTTPS origin. The app remembers that choice on this Mac. To switch back, choose `This Mac` in Settings or `Use this Mac` if the host is unreachable at launch.
- **Native iOS and iPadOS app:** building from `src-tauri/` requires Xcode and your own Apple Developer Team ID and bundle identifier. See [docs/RELEASING.md](RELEASING.md).

## First steps inside ren

- **Harnesses and multiple accounts:** open `Settings > Harnesses` to see which coding CLIs are detected, turn harnesses on or off, or add alternate Claude Code or Codex accounts with isolated config directories.
- **API key fallback:** on the primary host, paste a Gemini API key in `Settings > Harnesses > Antigravity` or an Anthropic API key in `Settings > Harnesses > Claude Code` (default Claude Code account only). When a subscription hits quota, turn on `Use API key` to keep going in the same thread on pay per token billing.
- **Built-in daemon features:**
  - **Visuals:** `render_visual` and `visual_guide` tools for inline HTML/SVG figures and interactive prototypes that open in a dialog (`Settings > General > Visuals`).
  - **Thread titles:** names new threads from their first prompt with custom style instructions (`Settings > General > Thread titles`).
  - **Prompt predictions:** suggests a short follow up prompt after each reply (`Settings > General > Prompt predictions`).
  - **Thread links:** use `[@title](thread://<full-id>)` to peek at a thread on the same host or `[@title](thread://<serverId>:<full-id>)` for another host.
  - **Instructions:** injects instructions for every thread, one harness, or one model when a thread opens (`Settings > Instructions`).
  - **Sidebar tools:** lets a thread read and organize your sidebar (`sidebar.json`).
  - **Pull request watches:** lets a thread watch GitHub pull requests with your `gh` login and wake on checks, reviews, conflicts, or merges. Active watches appear under `Background` in the right sidebar, where you can stop them.
  - **Workflows:** runs reusable JavaScript workflows in isolated QuickJS workers with persistent history and resume (`run_workflow`, `list_workflows`). Active runs appear under `Background` in the right sidebar.
  - **Swarms:** coordinates peer threads on a shared SQLite board inside one worktree with scoped tools and serialized commits (`start_swarm`, `swarm_status`). Active swarms appear under `Background` in the right sidebar.
- **Remote hosts.** Open `Settings > Hosts > Add host` and enter an SSH address, `host:port` or a `wss://` URL. Turning off `Manage sidebar folders` keeps the host connection.
- **Sending files between threads:** the `create_agent` and `send_agent_prompt` tools take up to 16 absolute paths in `files` (regular files up to 50 MiB each). Paths belong to the calling host even when you specify a remote `serverId`. The destination saves a copy. The recipient sees PNG, JPEG, GIF and WebP images inline and gets destination-local paths for other files.
- **Voice dictation:** pick host dictation or bring your own Gemini API key in `Settings > General > Voice dictation`.
- **Running next to Paseo:** ren keeps its own daemon home, threads, and config separate from [Paseo](https://paseo.sh) (`~/.paseo`, `:6767`). Only CLI logins and skill folders (`~/.agents/skills`, `~/.claude/skills`, `~/.gemini/config/skills`) are shared, and ren's bundled skills use `ren*` names.

## Environment variables

- **`REN_STATE_DIR`:** where ren stores its state (`daemon/`, `app/`, `sidebar.json`, `visuals/`, `voice.json`, and settings). Defaults to `$XDG_STATE_HOME/ren` or `~/.local/state/ren`.
- **`REN_DAEMON_URL`:** WebSocket target for `pnpm run dev` and `pnpm run start` (default `ws://127.0.0.1:6768`). `up` uses the address reported by its daemon.
- **`REN_ALLOWED_HOSTS`:** comma separated extra hostnames allowed alongside `localhost`, IP addresses, `.ts.net`, `.local`, and your Mac's hostname (a leading dot allows subdomains, e.g. `ren.example.com,.corp.internal`).
- **`REN_NO_UPDATE_CHECK`:** set to `1` to stop an installed `renhq` server from checking npm for newer releases (git checkouts never check npm).
- **`PORT` / `HOST`:** override where `up` listens (defaults to `127.0.0.1:5173`).
- **`REN_DAEMON_PORT`:** port for a new daemon home (default `6768`, with `6767` reserved for Paseo). On an existing home it must match `daemon.listen`.

To run a second copy of ren alongside the first:

```sh
REN_STATE_DIR=~/.local/state/ren-second PORT=5180 REN_DAEMON_PORT=6780 pnpm run up
```
