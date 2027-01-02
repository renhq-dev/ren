import { once } from "node:events";
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CliError, type Layout } from "./layout.ts";
import { runUp, serve, syncApp, watchForUpgrade } from "./up.ts";

const repo = path.resolve(import.meta.dirname, "..");
const CURRENT: string = JSON.parse(
  readFileSync(path.join(repo, "packages/daemon/packages/cli/package.json"), "utf8"),
).version;
const CLI = `#!/bin/sh
echo "ren-daemon $*" >> "$STUB_DIR/calls.log"
[ "$2" = start ] && echo "$REN_STATE_DIR" > "$STUB_DIR/state-env"
[ "$2" = start ] && printf '%s|%s|%s|%s|%s\n' "$REN_DAEMON_TERMINAL_ID" "$REN_DAEMON_WORKTREE_PATH" "$REN_DAEMON_BRANCH_NAME" "$REN_DAEMON_AGENT_ID" "$REN_DAEMON_WORKSPACE_ID" > "$STUB_DIR/scoped-env"
[ "$2" = config ] && [ "$3" = set ] && printf '{"daemon":{"listen":"%s"}}' "$5" > "$8/config.json"
if [ "$2" = status ]; then
  n=$(cat "$STUB_DIR/n" 2>/dev/null || echo 0)
  n=$((n + 1))
  echo "$n" > "$STUB_DIR/n"
  f="$STUB_DIR/status.$n"
  [ -f "$f" ] || f="$(ls "$STUB_DIR"/status.[0-9]* | sort -t. -k2 -n | tail -1)"
  cat "$f"
fi
`;

interface Run {
  code: number | null;
  calls: string[];
  stderr: string;
  stdout: string;
  config: string;
}

describe("ren up", { timeout: 15_000 }, () => {
  let root = "";
  afterEach(() => fsp.rm(root, { recursive: true, force: true }));

  function advancePollingClock() {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setTimerTickMode("nextTimerAsync");
    onTestFinished(() => void vi.useRealTimers());
    return Date.now();
  }

  const run = async (
    config: string | null,
    statuses: object[],
    seeded: Record<string, unknown> | string = {},
    stateEnv: (root: string) => {
      REN_STATE_DIR?: string;
      XDG_STATE_HOME?: string;
      REN_DAEMON_PORT?: string;
      REN_DAEMON_TERMINAL_ID?: string;
      REN_DAEMON_WORKTREE_PATH?: string;
      REN_DAEMON_BRANCH_NAME?: string;
      REN_DAEMON_AGENT_ID?: string;
      REN_DAEMON_WORKSPACE_ID?: string;
      PORT?: string;
      REN_SERVER_MODE?: string;
      TAILSCALE_BIN?: string;
      owner?: object;
    } = () => ({}),
    build: string | null = null,
    mode: Layout["mode"] = "checkout",
    listen = false,
    platform: NodeJS.Platform = "darwin",
  ): Promise<Run> => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-up-"));
    const home = path.join(root, "home");
    const stub = path.join(root, "stub");
    const bin = path.join(root, "bin");
    const work = path.join(root, "repo");
    const { owner, ...env } = stateEnv(root);
    const stateDir =
      env.REN_STATE_DIR?.trim() ||
      path.join(env.XDG_STATE_HOME?.trim() || path.join(home, ".local/state"), "ren");
    const daemonHome = path.join(stateDir, "daemon");
    const app = path.join(stateDir, "app");
    await Promise.all(
      [stub, bin, path.join(work, "node_modules/.bin"), daemonHome, app].map((dir) =>
        fsp.mkdir(dir, { recursive: true }),
      ),
    );
    if (owner) await fsp.writeFile(path.join(stateDir, "owner.json"), JSON.stringify(owner));
    const cliManifest = path.join(work, "packages/daemon/packages/cli/package.json");
    await fsp.mkdir(path.dirname(cliManifest), { recursive: true });
    await fsp.copyFile(path.join(repo, "packages/daemon/packages/cli/package.json"), cliManifest);
    const stamp = path.join(work, "packages/daemon/packages/server/dist/.ren-build");
    if (build !== null) {
      await fsp.mkdir(path.dirname(stamp), { recursive: true });
      await fsp.writeFile(stamp, build);
    }
    const daemonBin = path.join(work, "node_modules/.bin/ren-daemon");
    await fsp.writeFile(daemonBin, CLI, { mode: 0o755 });
    await fsp.writeFile(
      path.join(bin, "pnpm"),
      `#!/bin/sh\necho "pnpm $*" >> "$STUB_DIR/pnpm.log"\nexit 0\n`,
      {
        mode: 0o755,
      },
    );
    const configFile = path.join(daemonHome, "config.json");
    if (config !== null) {
      await fsp.writeFile(
        configFile,
        typeof seeded === "string"
          ? seeded
          : JSON.stringify({ daemon: { listen: config }, ...seeded }),
        { mode: 0o600 },
      );
    }
    await fsp.writeFile(path.join(app, "index.html"), "<html>");
    await Promise.all(
      statuses.map((status, i) =>
        fsp.writeFile(path.join(stub, `status.${i + 1}`), JSON.stringify(status)),
      ),
    );
    const appSource = path.join(work, "dist");
    if (mode === "package") {
      await fsp.mkdir(path.join(appSource, "assets"), { recursive: true });
      await fsp.writeFile(path.join(appSource, "index.html"), "<html>packaged");
      await fsp.writeFile(
        path.join(appSource, "manifest.json"),
        JSON.stringify({ bundleId: "packaged-1" }),
      );
      await fsp.writeFile(path.join(appSource, "assets/index-new.js"), "new");
    }
    const layout: Layout = {
      mode,
      root: work,
      entry: path.join(work, "server/cli.ts"),
      version: "0.0.1",
      daemon: [daemonBin],
      daemonManifest: cliManifest,
      daemonStamp: stamp,
      appSource: mode === "package" ? appSource : null,
    };
    const offlineFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    let stdout = "";
    let stderr = "";
    let code: number | null = 0;
    try {
      await runUp({
        layout,
        platform,
        env: {
          ...process.env,
          REN_STATE_DIR: undefined,
          XDG_STATE_HOME: undefined,
          REN_SERVER_MODE: undefined,
          PORT: "5199",
          TAILSCALE_BIN: path.join(bin, "missing-tailscale"),
          ...env,
          HOME: home,
          PNPM_BIN: path.join(bin, "pnpm"),
          STUB_DIR: stub,
          HOST: "127.0.0.1",
          UP_READY_SECONDS: "2",
        },
        ...(listen ? {} : { fetch: offlineFetch }),
        out: (line) => (stdout += `${line}\n`),
        err: (line) => (stderr += `${line}\n`),
        serve: async (options) => {
          await fsp.appendFile(
            path.join(stub, "calls.log"),
            `server ${options.daemonUrl} --port ${options.port} --host ${options.host} ${options.appDir === app}\n`,
          );
          return listen ? serve(options, { out: () => {}, err: () => {} }) : async () => {};
        },
      });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      stderr += `${error.message}\n`;
      code = error.code;
    }
    const log = await fsp.readFile(path.join(stub, "calls.log"), "utf8").catch(() => "");
    const calls = log
      .split("\n")
      .filter((line) => line && !line.startsWith("ren-daemon daemon status"))
      .map((line) => line.replaceAll(daemonHome, "<home>"));
    return {
      code,
      calls,
      stderr,
      stdout,
      config: await fsp.readFile(configFile, "utf8").catch(() => ""),
    };
  };

  it("rejects a competing owner before touching the daemon or published assets", async () => {
    const state = () => ({ owner: { kind: "checkout", root: "/other/repo", version: "0.1.0" } });
    const result = await run("127.0.0.1:6768", [], {}, state, null, "package");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("/other/repo");
    expect(result.calls).toEqual([]);
    await expect(fsp.stat(path.join(root, "stub/calls.log"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(
      await fsp.readFile(path.join(root, "home/.local/state/ren/app/index.html"), "utf8"),
    ).toBe("<html>");
  });

  it("serves the port the running daemon publishes, not a configured port 0", async () => {
    const { code, calls } = await run("127.0.0.1:0", [
      { localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:54321" },
    ]);
    expect(code).toBe(0);
    const owner = JSON.parse(
      await fsp.readFile(path.join(root, "home/.local/state/ren/owner.json"), "utf8"),
    );
    expect(owner).toMatchObject({
      kind: "checkout",
      root: await fsp.realpath(path.join(root, "repo")),
      version: "0.0.1",
    });
    expect(calls).toEqual([
      "ren-daemon daemon start --home <home>",
      "server ws://127.0.0.1:54321 --port 5199 --host 127.0.0.1 true",
    ]);
  });

  it("scrubs inherited terminal, worktree, and agent REN_DAEMON_* vars before launching daemon", async () => {
    const { code } = await run(
      "127.0.0.1:6768",
      [{ localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" }],
      {},
      () => ({
        REN_DAEMON_TERMINAL_ID: "trm_leaked",
        REN_DAEMON_WORKTREE_PATH: "/tmp/plant-kolibri",
        REN_DAEMON_BRANCH_NAME: "plant-kolibri",
        REN_DAEMON_AGENT_ID: "agent_leaked",
        REN_DAEMON_WORKSPACE_ID: "wks_leaked",
      }),
    );
    expect(code).toBe(0);
    expect(await fsp.readFile(path.join(root, "stub/scoped-env"), "utf8")).toBe("||||\n");
  });

  it.each([
    ["0.0.0.0:6780", "127.0.0.1"],
    ["[::]:6780", "[::1]"],
  ])("serves the first wildcard address %s over loopback", async (listen, host) => {
    const { code, calls } = await run("127.0.0.1:0", [
      { localDaemon: "running", daemonVersion: CURRENT, listen: `${listen},127.0.0.1:6781` },
    ]);
    expect(code).toBe(0);
    expect(calls.at(-1)).toContain(`server ws://${host}:6780 `);
  });

  it("follows a running supervisor whose saved config changed since it started", async () => {
    const { code, calls } = await run("127.0.0.1:6769", [
      { localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" },
    ]);
    expect(code).toBe(0);
    expect(calls.at(-1)).toBe("server ws://127.0.0.1:6768 --port 5199 --host 127.0.0.1 true");
  });

  it("waits for a daemon that is still starting, then upgrades an old version", async () => {
    const started = advancePollingClock();
    const { code, calls } = await run("127.0.0.1:6768", [
      { localDaemon: "not_ready", listen: null },
      { localDaemon: "running", daemonVersion: "0.20.4", listen: "127.0.0.1:6768" },
      { localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" },
    ]);
    expect(Date.now() - started).toBe(1000);
    expect(code).toBe(0);
    expect(calls).toEqual([
      "ren-daemon daemon stop --keep-terminals --home <home>",
      "ren-daemon daemon start --home <home>",
      "server ws://127.0.0.1:6768 --port 5199 --host 127.0.0.1 true",
    ]);
  });

  const WANT_BUILD = "0123456789ab";
  const OLD_BUILD = "ba9876543210";
  const UPGRADE_CALLS = [
    "ren-daemon daemon stop --keep-terminals --home <home>",
    "ren-daemon daemon start --home <home>",
    "server ws://127.0.0.1:6768 --port 5199 --host 127.0.0.1 true",
  ];
  const daemonAt = (renBuild?: string) => ({
    localDaemon: "running",
    daemonVersion: CURRENT,
    ...(renBuild === undefined ? {} : { renBuild }),
    listen: "127.0.0.1:6768",
  });

  it("accepts a stopped daemon only before starting it", async () => {
    const stopped = { localDaemon: "stopped" };
    const { code, calls, stderr } = await run("127.0.0.1:6768", [stopped, stopped]);
    expect(code).toBe(1);
    expect(calls).toEqual(["ren-daemon daemon start --home <home>"]);
    expect(stderr).toMatch(/is stopped; see .*\/daemon\.log/);
  });

  it("upgrades a daemon of the same version whose ren build changed, keeping terminals", async () => {
    const { code, calls, stdout } = await run(
      "127.0.0.1:6768",
      [daemonAt(OLD_BUILD), daemonAt(WANT_BUILD)],
      {},
      undefined,
      `${WANT_BUILD}\n`,
    );
    expect(code).toBe(0);
    expect(calls).toEqual(UPGRADE_CALLS);
    expect(stdout).toContain(
      `upgrading ren server from ${CURRENT}+${OLD_BUILD} to ${CURRENT}+${WANT_BUILD}`,
    );
  });

  it("leaves a daemon running whose version and ren build both match", async () => {
    const { code, calls } = await run(
      "127.0.0.1:6768",
      [daemonAt(WANT_BUILD)],
      {},
      undefined,
      WANT_BUILD,
    );
    expect(code).toBe(0);
    expect(calls).toEqual(UPGRADE_CALLS.slice(1));
  });

  it("upgrades a daemon that reports no ren build when this checkout has one", async () => {
    const { code, calls, stdout } = await run(
      "127.0.0.1:6768",
      [daemonAt(), daemonAt(WANT_BUILD)],
      {},
      undefined,
      WANT_BUILD,
    );
    expect(code).toBe(0);
    expect(calls).toEqual(UPGRADE_CALLS);
    expect(stdout).toContain(`upgrading ren server from ${CURRENT} to ${CURRENT}+${WANT_BUILD}`);
  });

  it("refuses to serve a daemon still on the old ren build after the upgrade", async () => {
    const { code, calls, stderr } = await run(
      "127.0.0.1:6768",
      [daemonAt(OLD_BUILD)],
      {},
      undefined,
      WANT_BUILD,
    );
    expect(code).toBe(1);
    expect(calls).toEqual(UPGRADE_CALLS.slice(0, 2));
    expect(stderr).toContain(
      `runs ${CURRENT}+${OLD_BUILD}, but ren needs ${CURRENT}+${WANT_BUILD}`,
    );
  });

  it("gives up on a daemon still starting after the deadline, measured in seconds", async () => {
    const realStart = vi.getRealSystemTime();
    const started = advancePollingClock();
    const { code, calls, stderr } = await run("127.0.0.1:6768", [
      { localDaemon: "not_ready", listen: null },
    ]);
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(stderr).toContain("still not ready");
    expect(Date.now() - started).toBe(2000);
    expect(vi.getRealSystemTime() - realStart).toBeLessThan(8000);
  });

  it("never stops a daemon that never reports its version", async () => {
    const started = advancePollingClock();
    const { code, calls, stderr } = await run("127.0.0.1:6768", [
      { localDaemon: "running", listen: "127.0.0.1:6768" },
    ]);
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(stderr).toContain("running but never reported its version");
    expect(Date.now() - started).toBe(2000);
  });

  it("gives a new home REN_DAEMON_PORT and serves that port", async () => {
    const { code, calls, stdout } = await run(
      null,
      [{ localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6780" }],
      undefined,
      () => ({ REN_DAEMON_PORT: " 6780 " }),
    );
    expect(code).toBe(0);
    expect(stdout).toContain("listening on 127.0.0.1:6780");
    expect(calls).toEqual([
      "ren-daemon daemon config set daemon.listen 127.0.0.1:6780 --string --home <home>",
      "ren-daemon daemon start --home <home>",
      "server ws://127.0.0.1:6780 --port 5199 --host 127.0.0.1 true",
    ]);
  });

  it("gives a new home 6768 without REN_DAEMON_PORT", async () => {
    const { code, calls } = await run(null, [
      { localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" },
    ]);
    expect(code).toBe(0);
    expect(calls[0]).toBe(
      "ren-daemon daemon config set daemon.listen 127.0.0.1:6768 --string --home <home>",
    );
  });

  it("stops, without touching the config, when REN_DAEMON_PORT disagrees with an existing home", async () => {
    const before = JSON.stringify({ daemon: { listen: "127.0.0.1:6768" } });
    const { code, calls, stderr, config } = await run(
      "127.0.0.1:6768",
      [{ localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" }],
      {},
      () => ({ REN_DAEMON_PORT: "6780" }),
    );
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(config).toBe(before);
    expect(stderr).toContain("listens on 127.0.0.1:6768, not port 6780");
  });

  it.each([
    ["127.0.0.1:6768,127.0.0.1:6770", "6770", false],
    ["127.0.0.1:6768,127.0.0.1:6770", "6768", true],
    ["127.0.0.1:6768 ,127.0.0.1:6770", "6768", true],
    ["127.0.0.1:6768 ,127.0.0.1:6770", "6770", false],
  ] as const)(
    "compares REN_DAEMON_PORT against the first address of %j (port %s)",
    async (listen, port, starts) => {
      const { code, calls, stderr } = await run(
        listen,
        [
          {
            localDaemon: "running",
            daemonVersion: CURRENT,
            listen: "127.0.0.1:6768,127.0.0.1:6770",
          },
        ],
        {},
        () => ({ REN_DAEMON_PORT: port }),
      );
      expect({
        code,
        started: calls.at(-1) ?? null,
        wrongPort: stderr.includes(`not port ${port}`),
      }).toEqual(
        starts
          ? {
              code: 0,
              started: "server ws://127.0.0.1:6768 --port 5199 --host 127.0.0.1 true",
              wrongPort: false,
            }
          : { code: 1, started: null, wrongPort: true },
      );
    },
  );

  it("stops when the running daemon still listens on another port than REN_DAEMON_PORT", async () => {
    const { code, calls, stderr } = await run(
      "127.0.0.1:6780",
      [{ localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" }],
      undefined,
      () => ({ REN_DAEMON_PORT: "6780" }),
    );
    expect(code).toBe(1);
    expect(calls.some((call) => call.startsWith("server"))).toBe(false);
    expect(stderr).toContain("still listens on 127.0.0.1:6768, not port 6780");
  });

  it("refuses a REN_DAEMON_PORT that isn't a usable port", async () => {
    for (const value of ["abc", "0", "070", "70000", "6767"]) {
      const { code, calls, stderr } = await run(null, [], undefined, () => ({
        REN_DAEMON_PORT: value,
      }));
      expect([value, code, calls]).toEqual([value, 1, []]);
      expect(stderr).toContain(value === "6767" ? "which is reserved" : "must be a port number");
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("refuses an invalid or out-of-range PORT before touching the daemon", async () => {
    for (const value of ["abc", "0", "0000", "-1", "65536", "70000", "5173abc"]) {
      const { code, calls, stderr } = await run(null, [], undefined, () => ({
        PORT: value,
      }));
      expect([value, code, calls]).toEqual([value, 1, []]);
      expect(stderr).toContain(`up: PORT must be a port number, not ${value}`);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("defaults a blank PORT to 5173 and keeps zero-padded service ports compatible", async () => {
    const blank = await run(
      "127.0.0.1:6768",
      [{ localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" }],
      undefined,
      () => ({ PORT: "   " }),
    );
    expect(blank.code).toBe(0);
    expect(blank.calls.at(-1)).toBe("server ws://127.0.0.1:6768 --port 5173 --host 127.0.0.1 true");
    await fsp.rm(root, { recursive: true, force: true });

    const padded = await run(
      "127.0.0.1:6768",
      [{ localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" }],
      undefined,
      () => ({ PORT: "08080" }),
    );
    expect(padded.code).toBe(0);
    expect(padded.calls.at(-1)).toBe(
      "server ws://127.0.0.1:6768 --port 8080 --host 127.0.0.1 true",
    );
  });

  it("refuses the reserved port and socket listeners", async () => {
    const reserved = await run("127.0.0.1:6767", [
      { localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6767" },
    ]);
    expect([reserved.code, reserved.calls.some((call) => call.startsWith("server"))]).toEqual([
      1,
      false,
    ]);
    expect(reserved.stderr).toContain("listens on 6767, which is reserved");
    await fsp.rm(root, { recursive: true, force: true });
    const socket = await run("/tmp/daemon.sock", [
      { localDaemon: "running", daemonVersion: CURRENT, listen: "/tmp/daemon.sock" },
    ]);
    expect(socket.code).toBe(1);
    expect(socket.stderr).toContain("ren needs host:port");
  });

  const RUNNING = { localDaemon: "running", daemonVersion: CURRENT, listen: "127.0.0.1:6768" };

  it("leaves an existing config byte for byte, tool groups and plugins included", async () => {
    const seeded = JSON.stringify({
      daemon: { listen: "127.0.0.1:6768", tools: { groups: { schedules: false } } },
      pluginsEnabled: true,
      plugins: {
        other: { source: "directory", path: "/elsewhere/other", enabled: true },
        "ren-pr-watch": { source: "directory", path: "/gone/pr-watch", enabled: false },
      },
    });
    const { code, config } = await run("127.0.0.1:6768", [RUNNING], seeded);
    expect(code).toBe(0);
    expect(config).toBe(seeded);
  });

  it("keeps ren's state in ~/.local/state/ren by default and passes it to the daemon", async () => {
    const { code, calls } = await run("127.0.0.1:6768", [RUNNING]);
    expect(code).toBe(0);
    expect(calls[0]).toBe("ren-daemon daemon start --home <home>");
    const stateDir = await fsp.readFile(path.join(root, "stub/state-env"), "utf8");
    expect(stateDir.trim()).toBe(path.join(root, "home/.local/state/ren"));
  });

  it("keeps ren's state under XDG_STATE_HOME/ren, and in REN_STATE_DIR over both", async () => {
    const xdg = await run("127.0.0.1:6768", [RUNNING], undefined, (dir) => ({
      XDG_STATE_HOME: path.join(dir, "xdg"),
    }));
    expect(xdg.code).toBe(0);
    expect(xdg.calls[0]).toBe("ren-daemon daemon start --home <home>");
    expect((await fsp.readFile(path.join(root, "stub/state-env"), "utf8")).trim()).toBe(
      path.join(root, "xdg/ren"),
    );
    await fsp.rm(root, { recursive: true, force: true });
    const blank = await run("127.0.0.1:6768", [RUNNING], undefined, (dir) => ({
      REN_STATE_DIR: " \t ",
      XDG_STATE_HOME: ` ${path.join(dir, "xdg")}\t`,
    }));
    expect(blank.code).toBe(0);
    expect(blank.calls[0]).toBe("ren-daemon daemon start --home <home>");
    expect((await fsp.readFile(path.join(root, "stub/state-env"), "utf8")).trim()).toBe(
      path.join(root, "xdg/ren"),
    );
    await fsp.rm(root, { recursive: true, force: true });
    const explicit = await run("127.0.0.1:6768", [RUNNING], undefined, (dir) => ({
      REN_STATE_DIR: ` ${path.join(dir, "Ren State")} `,
      XDG_STATE_HOME: path.join(dir, "xdg"),
    }));
    expect(explicit.code).toBe(0);
    expect(explicit.calls[0]).toBe("ren-daemon daemon start --home <home>");
    expect((await fsp.readFile(path.join(root, "stub/state-env"), "utf8")).trim()).toBe(
      path.join(root, "Ren State"),
    );
  });

  it.each([
    ["checkout", "darwin", "pnpm run up", "pnpm run service:install"],
    ["package", "darwin", "ren up", "ren service install"],
    ["checkout", "linux", "pnpm run up", null],
    ["package", "linux", "ren up", null],
  ] as const)(
    "names a busy port and how to pick another one from a %s on %s",
    async (mode, platform, up, install) => {
      const busy = net.createServer((socket) => socket.destroy());
      await new Promise<void>((resolve) => busy.listen(0, "127.0.0.1", resolve));
      const { port } = busy.address() as net.AddressInfo;
      const next = port < 65535 ? port + 1 : port - 1;
      try {
        const { code, stderr, stdout } = await run(
          "127.0.0.1:6768",
          [RUNNING],
          {},
          () => ({ PORT: String(port) }),
          null,
          mode,
          true,
          platform,
        );
        expect(code).toBe(1);
        expect(stderr).toBe(
          install
            ? `up: port ${port} is already in use; stop the other program, or try PORT=${next} ${up} or PORT=${next} ${install} (ren.app uses the LaunchAgent's configured port, default 5173)\n`
            : `up: port ${port} is already in use; stop the other program or try PORT=${next} ${up}\n`,
        );
        expect(stdout).not.toContain(`http://127.0.0.1:${port}`);
      } finally {
        await new Promise((resolve) => busy.close(resolve));
      }
    },
  );

  it("exits cleanly when ren already answers on the port, but fails under launchd so it keeps retrying", async () => {
    const ren = http.createServer((req, res) => {
      const api = req.url === "/api/daemon";
      res
        .writeHead(200, { "Content-Type": api ? "application/json" : "text/html" })
        .end(api ? '{"address":"127.0.0.1:6768"}' : "<html>");
    });
    await new Promise<void>((resolve) => ren.listen(0, "127.0.0.1", resolve));
    const { port } = ren.address() as net.AddressInfo;
    const up = (env: { REN_SERVER_MODE?: string }) =>
      run(
        "127.0.0.1:6768",
        [RUNNING],
        {},
        () => ({ PORT: String(port), ...env }),
        null,
        "package",
        true,
      );
    try {
      const terminal = await up({});
      expect([terminal.code, terminal.stderr]).toEqual([0, ""]);
      expect(terminal.stdout.trimEnd().split("\n").at(-1)).toBe(
        `up: ren is already running at http://127.0.0.1:${port}`,
      );
      expect(terminal.calls).toEqual([]);
      await expect(
        fsp.stat(path.join(root, "home/.local/state/ren/owner.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await fsp.rm(root, { recursive: true, force: true });

      const service = await up({ REN_SERVER_MODE: "service" });
      expect(service.code).toBe(1);
      expect(service.stderr).toContain(`port ${port} is already in use`);
    } finally {
      await new Promise((resolve) => ren.close(resolve));
    }
  });

  it("prints the active Tailscale HTTPS URL from JSON inspection and reports conflicts without suggesting --bg", async () => {
    const tsDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-up-ts-"));
    const tsBin = path.join(tsDir, "tailscale");
    await fsp.writeFile(
      tsBin,
      `#!/bin/sh
case "$1" in
  status) printf '{"BackendState":"Running","Self":{"DNSName":"box.tail1.ts.net."},"CertDomains":["box.tail1.ts.net"]}' ;;
  serve) printf '{"TCP":{"443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:5199"}}}}}' ;;
esac
`,
      { mode: 0o755 },
    );
    try {
      const { code, stdout } = await run("127.0.0.1:6768", [RUNNING], {}, () => ({
        TAILSCALE_BIN: tsBin,
      }));
      expect(code).toBe(0);
      expect(stdout).toContain("ren: https://box.tail1.ts.net\n");
      await fsp.rm(root, { recursive: true, force: true });

      await fsp.writeFile(
        tsBin,
        `#!/bin/sh
case "$1" in
  status) printf '{"BackendState":"Running","Self":{"DNSName":"box.tail1.ts.net."},"CertDomains":["box.tail1.ts.net"]}' ;;
  serve) printf '{"TCP":{"443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:5199"},"/files":{"Path":"/srv/files"}}}},"AllowFunnel":{"box.tail1.ts.net:443":true}}' ;;
esac
`,
        { mode: 0o755 },
      );
      const conflict = await run("127.0.0.1:6768", [RUNNING], {}, () => ({
        TAILSCALE_BIN: tsBin,
      }));
      expect(conflict.code).toBe(0);
      expect(conflict.stdout).toContain(
        "Tailscale already has a serve entry on port 443 pointing to port 5199; inspect it with: tailscale serve status",
      );
      expect(conflict.stdout).not.toContain("tailscale serve --bg");
    } finally {
      await fsp.rm(tsDir, { recursive: true, force: true });
    }
  });

  it("stops before starting the daemon when the config file is not JSON", async () => {
    const { code, calls, stderr } = await run("127.0.0.1:6768", [RUNNING], "{ nope");
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(stderr).toContain("couldn't read");
  });

  it("builds the daemon from a checkout, and publishes the packaged web build without pnpm in package mode", async () => {
    const checkout = await run("127.0.0.1:6768", [RUNNING]);
    expect(checkout.code).toBe(0);
    expect(await fsp.readFile(path.join(root, "stub/pnpm.log"), "utf8")).toBe(
      "pnpm run build:daemon\n",
    );
    await fsp.rm(root, { recursive: true, force: true });

    const packaged = await run("127.0.0.1:6768", [RUNNING], {}, undefined, null, "package");
    expect(packaged.code).toBe(0);
    expect(packaged.calls.at(-1)).toBe(
      "server ws://127.0.0.1:6768 --port 5199 --host 127.0.0.1 true",
    );
    expect(packaged.stdout).toContain("up: published renhq 0.0.1 into");
    await expect(fsp.readFile(path.join(root, "stub/pnpm.log"), "utf8")).rejects.toThrow(/ENOENT/);
    const app = path.join(root, "home/.local/state/ren/app");
    expect(await fsp.readFile(path.join(app, "index.html"), "utf8")).toBe("<html>packaged");
    expect(await fsp.readFile(path.join(app, "assets/index-new.js"), "utf8")).toBe("new");
  });
});

describe("syncApp", () => {
  let root = "";
  afterEach(() => fsp.rm(root, { recursive: true, force: true }));

  const bundle = async (dir: string, bundleId: string, assets: Record<string, string>) => {
    await fsp.mkdir(path.join(dir, "assets"), { recursive: true });
    await fsp.writeFile(path.join(dir, "index.html"), `<html>${bundleId}`);
    await fsp.writeFile(path.join(dir, "manifest.json"), JSON.stringify({ bundleId }));
    for (const [rel, body] of Object.entries(assets))
      await fsp.writeFile(path.join(dir, "assets", rel), body);
  };

  it("publishes a new bundle, keeps superseded assets for 24 hours, then prunes them", async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-sync-"));
    const state = path.join(root, "state");
    const app = path.join(state, "app");
    const day = 24 * 60 * 60 * 1000;
    const t0 = Date.now();

    await bundle(path.join(root, "v1"), "one", { "index-1.js": "1", "shared.css": "s" });
    expect(await syncApp(path.join(root, "v1"), app, state, t0)).toBe(true);
    expect(await syncApp(path.join(root, "v1"), app, state, t0)).toBe(false);

    await bundle(path.join(root, "v2"), "two", { "index-2.js": "2", "shared.css": "s" });
    expect(await syncApp(path.join(root, "v2"), app, state, t0 + 1000)).toBe(true);
    expect(JSON.parse(await fsp.readFile(path.join(app, "manifest.json"), "utf8")).bundleId).toBe(
      "two",
    );
    expect((await fsp.readdir(path.join(app, "assets"))).sort()).toEqual([
      "index-1.js",
      "index-2.js",
      "shared.css",
    ]);
    expect(await fsp.readFile(path.join(state, ".deploy-current-assets"), "utf8")).toBe(
      "index-2.js\nshared.css\n",
    );

    await bundle(path.join(root, "v3"), "three", { "index-3.js": "3", "shared.css": "s" });
    expect(await syncApp(path.join(root, "v3"), app, state, t0 + day + 2000)).toBe(true);
    expect((await fsp.readdir(path.join(app, "assets"))).sort()).toEqual([
      "index-2.js",
      "index-3.js",
      "shared.css",
    ]);
  });

  it("keeps assets it never listed for 24 hours after the first publish", async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-sync-"));
    const app = path.join(root, "state/app");
    const unlisted = path.join(app, "assets/unlisted.js");
    await fsp.mkdir(path.dirname(unlisted), { recursive: true });
    await fsp.writeFile(unlisted, "0");
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000);
    await fsp.utimes(unlisted, old, old);
    await bundle(path.join(root, "v1"), "one", { "index-1.js": "1" });
    expect(await syncApp(path.join(root, "v1"), app, path.join(root, "state"))).toBe(true);
    expect((await fsp.readdir(path.join(app, "assets"))).sort()).toEqual([
      "index-1.js",
      "unlisted.js",
    ]);
  });

  it("replaces a shared asset without touching a copy that is still being read", async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-sync-"));
    const app = path.join(root, "state/app");
    await bundle(path.join(root, "v1"), "one", { "shared.css": "shared" });
    await syncApp(path.join(root, "v1"), app, path.join(root, "state"));
    const reader = await fsp.open(path.join(app, "assets/shared.css"));
    const before = (await reader.stat()).ino;
    await bundle(path.join(root, "v2"), "two", { "shared.css": "shared" });
    await syncApp(path.join(root, "v2"), app, path.join(root, "state"));
    expect(await reader.readFile("utf8")).toBe("shared");
    await reader.close();
    expect((await fsp.stat(path.join(app, "assets/shared.css"))).ino).not.toBe(before);
  });

  it("refuses a package without a bundle manifest", async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-sync-"));
    await fsp.mkdir(path.join(root, "empty"));
    await expect(syncApp(path.join(root, "empty"), path.join(root, "app"), root)).rejects.toThrow(
      /no manifest\.json/,
    );
  });

  it("propagates source traversal errors without replacing the published bundle", async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-sync-"));
    const state = path.join(root, "state");
    const app = path.join(state, "app");
    const v1 = path.join(root, "v1");
    const v2 = path.join(root, "v2");
    await bundle(v1, "one", { "index-1.js": "1" });
    expect(await syncApp(v1, app, state)).toBe(true);

    await bundle(v2, "two", { "index-2.js": "2" });
    const blocked = path.join(v2, "assets", "locked");
    await fsp.mkdir(blocked, { recursive: true });
    await fsp.chmod(blocked, 0o000);
    try {
      await expect(syncApp(v2, app, state)).rejects.toThrow(/EACCES|EPERM/);
      expect(JSON.parse(await fsp.readFile(path.join(app, "manifest.json"), "utf8")).bundleId).toBe(
        "one",
      );
      expect(await fsp.readFile(path.join(app, "index.html"), "utf8")).toBe("<html>one");
    } finally {
      await fsp.chmod(blocked, 0o755);
    }
    expect(await syncApp(v2, app, state)).toBe(true);
    expect(JSON.parse(await fsp.readFile(path.join(app, "manifest.json"), "utf8")).bundleId).toBe(
      "two",
    );
  });

  it("cleans up .tmp files when atomic copy rename fails", async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-sync-"));
    const state = path.join(root, "state");
    const app = path.join(state, "app");
    const v1 = path.join(root, "v1");
    await bundle(v1, "one", { "index-1.js": "1" });
    const renameSpy = vi.spyOn(fsp, "rename").mockRejectedValueOnce(new Error("EXDEV"));
    try {
      await expect(syncApp(v1, app, state)).rejects.toThrow("EXDEV");
    } finally {
      renameSpy.mockRestore();
    }
    const leftovers = (await fsp.readdir(app, { recursive: true })).filter((entry) =>
      entry.endsWith(".tmp"),
    );
    expect(leftovers).toEqual([]);
  });
});

describe("watchForUpgrade", () => {
  it("reports a new package version once, ignoring rewrites of the running one", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-watch-"));
    const manifest = path.join(dir, "package.json");
    await fsp.writeFile(manifest, JSON.stringify({ name: "renhq", version: "1.0.0" }));
    const seen: string[] = [];
    const stop = watchForUpgrade(manifest, "1.0.0", (version) => seen.push(version), 20);
    const observe = () => {};
    const watcher = watchFile(manifest, observe);
    const rewrite = async (version: string) => {
      const next = path.join(dir, "next.json");
      await fsp.writeFile(next, JSON.stringify({ name: "renhq", version, touched: true }));
      const changed = once(watcher, "change");
      await fsp.rename(next, manifest);
      await changed;
    };
    try {
      await rewrite("1.0.0");
      expect(seen).toEqual([]);
      await rewrite("1.1.0");
      expect(seen).toEqual(["1.1.0"]);
      await rewrite("1.2.0");
      expect(seen).toEqual(["1.1.0"]);
    } finally {
      stop();
      unwatchFile(manifest, observe);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
