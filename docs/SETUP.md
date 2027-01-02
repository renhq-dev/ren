# Setup and configuration

See [Quick start](../README.md#quick-start) for installation. The service commands below are for operators. Agents must observe [live service restrictions](../AGENTS.md#live-services-and-host-isolation).

## How `up` works

Run `pnpm run up` in a checkout or `ren up` from npm. A checkout reuses matching daemon builds and builds the web app only if the deployed `index.html` is missing. [Deploy web changes](RELEASING.md#deploy-web-updates) separately. Packaged installs ship the web app and pin `@renhq/daemon` to the same version. Check both with `ren --version`.

The edge serves `<stateDir>/app` and proxies `/ws` to the daemon. A version or build mismatch can trigger an upgrade with terminal preservation. Ctrl+C stops the foreground edge and leaves the daemon running. Operators can stop it with `node server/cli.ts daemon stop` in a checkout or `ren daemon stop` from npm.

Agent and resource commands target `<stateDir>/daemon` unless overridden by `--home`, `--host`, `REN_DAEMON_HOME` or `REN_DAEMON_HOST`.

### Updating

Use `ren update` for global npm installs. It installs the latest package and verifies a matching background service. Start `ren up` again for a terminal session.

For Git installs run `node server/cli.ts update` from clean `main` tracking `origin/main`. It fast-forwards, installs from the frozen lockfile, deploys and restarts the LaunchAgent if this checkout owns it. Restart a terminal-run server to load server changes. Both commands accept `--check`. Open clients offer Reload for web updates.

## Background service

On macOS, `ren service install` from npm or `pnpm run service:install` from a checkout starts a LaunchAgent that outlives the terminal. Use `pnpm run service:status` to inspect it and `pnpm run service:restart` after [server changes](ARCHITECTURE.md#what-to-restart). `pnpm run service:uninstall` keeps threads and state.

The plist at `~/Library/LaunchAgents/dev.renhq.server.plist` captures PATH and any configured `PORT`, `HOST`, `REN_ALLOWED_HOSTS` and `REN_NO_UPDATE_CHECK`. Check `<stateDir>/ren-app.log`. Packaged upgrades keep the entry path stable and exit with code 75 so launchd relaunches the new version.

### Managed Mac host

On Apple silicon choose **Use this Mac** to download and verify the host runtime. If prompted, allow ren in System Settings › Login Items and retry. Quitting the app leaves the host running. No separate Node or npm installation is needed.

In `Settings › Hosts` choose **Install command-line tools** and confirm on the setup screen. Add `~/.local/bin` to PATH to use `ren` from the active runtime. Existing commands are preserved.

For npm migration choose **Switch to managed host**. Finish active work and stop a terminal-run server before confirming. The switch keeps state, saves the old LaunchAgent as `npm-service.plist` under the state directory and leaves npm installed. Checkout hosts stay on their checkout.

macOS runs `dev.renhq.host` from ren.app using `~/Library/Application Support/dev.renhq.ren/runtimes`. Request updates explicitly with `ren update` or `ren update --when-idle`.

### Managed Linux host

On Linux x64 or arm64 with systemd user services, install `curl`, `jq` and `minisign`. The [installer](../scripts/install-host.sh) verifies the signed manifest and archive hash before installing the service. Existing npm and checkout state stays with its owner.

```sh
curl -fsSL https://raw.githubusercontent.com/renhq-dev/ren/main/scripts/install-host.sh | sh
ren="${XDG_DATA_HOME:-$HOME/.local/share}/ren/runtimes/current/ren"
"$ren" service status
```

Use the same path for `service restart` or `service uninstall`. Uninstall keeps state and runtimes. The service uses private Node and the login shell's PATH for tools. For a terminal install keep `ren up` running in `tmux`.

Use `update --check` for metadata, `update` or `update --when-idle` to request a signed upgrade and `update --status` or `update --cancel` to manage it. A failed boot restores the previous runtime unless SQLite reader requirements changed. If recovery is required, check `journalctl --user -u ren-host.service` and repair the new runtime or restore a compatible backup before restarting.

## Remote access and native apps

For iPhone or iPad use HTTPS over Tailscale for microphone and clipboard access. On the primary host choose `Settings › Hosts › Remote access › Turn on` or run the following command.

```sh
tailscale serve --bg --https=5173 http://127.0.0.1:5173
```

Scan the QR code or open the printed HTTPS address in Safari. Choose `Share › Add to Home Screen`. For plain HTTP on a trusted LAN, `HOST=0.0.0.0` makes `up` listen on all IPv4 interfaces.

To build the Mac app, install [Rust](https://rustup.rs) and Xcode Command Line Tools (`xcode-select --install`). See [native development](RELEASING.md#native-app-development) for Mac and iOS builds. On Mac use `Settings › Hosts › Primary host` to choose a connected host with a `wss://` edge address. Confirm its HTTPS origin. This Mac remembers the choice. Choose **This Mac** to return or **Use this Mac** if the host is unreachable at launch.

## First steps inside ren

- Open `Settings › Harnesses` to enable installed CLIs or add alternate Claude Code or Codex accounts with isolated configuration.
- On primary, add a Gemini API key under `Settings › Harnesses › Antigravity` or a Claude API key under `Settings › Harnesses › Claude Code` (default account only). Choose **Continue on API key** at quota to resume the thread with per-token billing. **Use API key** controls the setting for eligible threads.
- In `Settings › General` configure Visuals, Thread titles and Prompt predictions. Open `Voice dictation` there to choose host transcription or live dictation with a Gemini API key. Use `Settings › Instructions` for text applied on thread open.
- Add a remote host in `Settings › Hosts › Add host` using SSH, `host:port` or a `wss://` URL. Turning off **Manage left sidebar folders** keeps the connection.
- Link a thread as `[@title](thread://<full-id>)` on the same host or `[@title](thread://<serverId>:<full-id>)` across hosts. In the right sidebar, find PR watches under Background and runs in Workflows or Swarm.
- For agent callers, `create_agent` and `send_agent_prompt` accept up to 16 absolute file paths on the calling host, even with a remote `serverId`. The receiving host saves copies. Limit regular files to 50 MiB each and 100 MiB total. PNG, JPEG, GIF and WebP appear inline.
- Alongside [Paseo](https://paseo.sh), ren keeps separate threads and configuration. CLI logins and skill directories are shared. Bundled skills use `ren*` names.

## Environment variables

- `REN_STATE_DIR` defaults to `$XDG_STATE_HOME/ren` or `~/.local/state/ren`. It contains daemon state, deployed assets and settings.
- `REN_DAEMON_URL` overrides the WebSocket target for `dev` and `start`. `up` uses the address reported by its daemon.
- `REN_ALLOWED_HOSTS` adds comma-separated hostnames to localhost, IP addresses, `.ts.net`, `.local` and the machine hostname. A leading dot permits subdomains.
- `REN_NO_UPDATE_CHECK=1` disables automatic release checks in installed servers. Git checkouts skip them.
- `PORT` and `HOST` override the edge listener (default `127.0.0.1:5173`). `REN_DAEMON_PORT` selects a new daemon home's port. On an existing home it must match `daemon.listen`. Reserve 6767 for Paseo.

For a second copy, separate both ports and the state directory.

```sh
REN_STATE_DIR=~/.local/state/ren-second PORT=5180 REN_DAEMON_PORT=6780 pnpm run up
```
