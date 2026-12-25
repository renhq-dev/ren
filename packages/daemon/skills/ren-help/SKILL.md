---
name: ren-help
description: Answer questions about ren and its daemon, including setup, configuration, connectivity, harnesses, worktrees, updates, logs, and troubleshooting. Use when a user inside ren asks how ren works, how to configure it, or why something is broken; use the ren skill instead to operate agents and workspaces through MCP or the CLI.
---

# ren help

You are helping a user understand, configure, or troubleshoot ren itself. Answer their question directly and verify the answer against the current documentation. Do not send the user away to read the docs in place of helping them.

Use the user's question and current conversation as input, including any arguments supplied with the skill invocation.

## Use current documentation

Read the [README on GitHub](https://github.com/renhq-dev/ren#readme). It covers installation, the background service, environment variables, updates, and the native apps. If a git checkout serves the app, read its own `README.md` instead, plus `docs/ARCHITECTURE.md` for the daemon boundary and `docs/RELEASING.md` for deploys and upgrades.

ren's daemon is based on Paseo. Its docs at [https://paseo.sh/llms.txt](https://paseo.sh/llms.txt) explain provider setup in more depth, but their CLI names, paths, and app screens differ from ren's.

## Establish the topology first

Identify the daemon involved before diagnosing versions, paths, harnesses, logs, updates, or connectivity. Do not infer the daemon from the client: one ren window can show threads from several hosts.

1. **Which host:** **Settings > Hosts** lists the primary and remote hosts with their version, address, and state.
2. **How the client reaches it:** ren's web server (default `http://127.0.0.1:5173`) proxies `/ws` to the daemon (default `127.0.0.1:6768`). Other devices reach the web server, usually over Tailscale. They never need the daemon's port.

Apply later checks to the machine that runs the daemon, not to the client device. Harness binaries, credentials, `PATH`, worktrees, config, and daemon logs live there.

## Know the commands

- `ren up` runs the web server in the terminal and starts the daemon. `PORT=5174 ren up` moves the web server when another program holds `5173`.
- `ren service install|uninstall|restart|status` manages the macOS LaunchAgent. `install` keeps the `PORT`, `HOST`, and `REN_ALLOWED_HOSTS` it is run with, so pass them again when reinstalling.
- `ren update --check` looks for a new release, and `ren update` installs it.
- `ren daemon <command>` runs `ren-daemon daemon <command>` against ren's daemon home.
- `ren <command>` forwards agent and resource commands (`ls`, `run`, `logs`, `stop`, `delete`, `send`, `inspect`, `wait`, `archive`, `agent`, `host`, `plugin`, `project`, `provider`, `workspace`) to `ren-daemon` against ren's daemon home (`<REN_STATE_DIR>/daemon`, default `~/.local/state/ren/daemon`) unless overridden with `--home`, `--host`, `REN_DAEMON_HOME`, or `REN_DAEMON_HOST`.

A git checkout has no `ren` on `PATH`. Run `node server/cli.ts <command>` from its root instead, such as `node server/cli.ts service status`.

## Diagnose before changing state

Use the smallest relevant read-only checks:

```bash
ren --version
ren service status
ren daemon status --json
ren provider diagnostic <provider> --json
```

`ren service status` reports the LaunchAgent, the web server, and the daemon on macOS.

`ren <command>` targets `<REN_STATE_DIR>/daemon` (default `~/.local/state/ren/daemon`) automatically from any shell when `REN_DAEMON_HOME` and `REN_DAEMON_HOST` are unset. Inside ren's terminals, `ren-daemon` is also on `PATH` with `REN_DAEMON_HOME` inherited (which takes precedence over `REN_STATE_DIR`); calling `ren-daemon` directly outside ren without `--home` or `REN_DAEMON_HOME` uses `~/.ren-daemon`, which is not the home that `ren up` uses. For a second instance, pass `--home` with the `daemon home` that `ren service status` prints, or pass its parent state directory in `REN_STATE_DIR` with `REN_DAEMON_HOME` and `REN_DAEMON_HOST` unset.

Do not restart the daemon, edit config, update software, or expose a network listener without the user's explicit permission. A daemon restart can interrupt the agent doing the diagnosis.

For a missing harness or `command not found`, compare the diagnostic's resolved binary, daemon `PATH`, and version with a brand-new login shell. Shell aliases and functions are not executable paths. The LaunchAgent keeps the `PATH` that `ren service install` ran with.

## Logs and local files

Use these defaults on the machine where the daemon runs:

- Daemon config: `~/.local/state/ren/daemon/config.json`
- Daemon log: `~/.local/state/ren/daemon/daemon.log`
- Worktrees: `~/.local/state/ren/daemon/worktrees/`
- Web server log: `~/.local/state/ren/ren-app.log`

Read the narrowest useful slice and redact credentials, tokens, passwords, and user code before sharing logs.

## Escalate with evidence

If the docs and diagnostics do not resolve the problem, collect the app and daemon versions, OS, connection method, exact error, minimal reproduction, and a small redacted log excerpt, then open an issue at [renhq-dev/ren](https://github.com/renhq-dev/ren/issues).
