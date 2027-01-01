import { execFileSync } from "node:child_process";
import fsp from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliError, type Layout } from "./layout.ts";
import { runRestart, runService } from "./service.ts";
import { spawnDetachedServiceRestart, stableNode } from "./launchd.ts";

const LABEL = "dev.renhq.server";
const ODD = ` & <x> "q" 'a'`;
const uid = process.getuid?.() ?? 0;

const STUBS: Record<string, string> = {
  launchctl: `#!/bin/sh
printf 'launchctl %s\\n' "$*" >> "$STUB_DIR/calls.log"
case "$1" in
  print)
    [ -f "$STUB_DIR/print" ] || { echo "Could not find service" >&2; exit 113; }
    cat "$STUB_DIR/print" ;;
  kickstart)
    [ ! -f "$STUB_DIR/kickstart-fails" ] || exit 113 ;;
  bootout)
    [ ! -f "$STUB_DIR/bootout-fails" ] || exit 5 ;;
esac
exit 0
`,
  pnpm: `#!/bin/sh
printf 'pnpm %s\\n' "$*" >> "$STUB_DIR/calls.log"
printf '%s\\n%s\\n' "$(pwd -P)" "$REN_STATE_DIR" > "$STUB_DIR/deploy-env"
mkdir -p "$REN_STATE_DIR/app"
printf '<html>' > "$REN_STATE_DIR/app/index.html"
`,
  "ren-daemon": `#!/bin/sh
printf 'ren-daemon %s\\n' "$*" >> "$STUB_DIR/calls.log"
case "$1 $2" in
  "daemon config")
    for last; do :; done
    mkdir -p "$last"
    printf '{"daemon":{"listen":"%s"}}' "$5" > "$last/config.json"
    exit 0 ;;
  "daemon stop")
    [ ! -f "$STUB_DIR/stop-fails" ] || { echo "daemon stop failed" >&2; exit 1; }
    exit 0 ;;
  "daemon start")
    [ ! -f "$STUB_DIR/start-fails" ] || { echo "daemon start failed" >&2; exit 1; }
    exit 0 ;;
  "daemon restart")
    [ ! -f "$STUB_DIR/restart-fails" ] || { echo "daemon restart failed" >&2; exit 1; }
    exit 0 ;;
  *)
    cat "$STUB_DIR/daemon.json" 2>/dev/null || exit 1 ;;
esac
`,
};

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  calls: string[];
}

function decode(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function readPlist(xml: string) {
  for (const [, raw] of xml.matchAll(/<string>([^]*?)<\/string>/g)) {
    expect(raw).toMatch(/^(?:[^<>"'&]|&(?:amp|lt|gt|quot|apos);)*$/);
  }
  const strings = (block: string) =>
    Object.fromEntries(
      [...block.matchAll(/<key>([^<]+)<\/key>\s*<string>([^]*?)<\/string>/g)].map(
        ([, key = "", value = ""]) => [key, decode(value)],
      ),
    );
  const env = xml.match(/<key>EnvironmentVariables<\/key>\s*<dict>([^]*?)<\/dict>/)?.[1] ?? "";
  const args = xml.match(/<key>ProgramArguments<\/key>\s*<array>([^]*?)<\/array>/)?.[1] ?? "";
  return {
    top: strings(xml.replace(env, "")),
    env: strings(env),
    args: [...args.matchAll(/<string>([^]*?)<\/string>/g)].map(([, value = ""]) => decode(value)),
  };
}

describe("ren service", () => {
  let root = "";
  let work = "";
  let home = "";
  let state = "";
  let agents = "";
  let stub = "";
  let bin = "";
  let plist = "";
  const oddPath = `/opt/odd dir${ODD}/bin`;

  beforeEach(async () => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "ren-service-")));
    work = path.join(root, `repo${ODD}`);
    home = path.join(root, `home${ODD}`);
    state = path.join(root, `state${ODD}`);
    agents = path.join(root, `agents${ODD}`);
    stub = path.join(root, "stub");
    bin = path.join(root, "bin");
    plist = path.join(agents, `${LABEL}.plist`);
    await Promise.all([work, home, stub, bin].map((dir) => fsp.mkdir(dir, { recursive: true })));
    await Promise.all(
      Object.entries(STUBS).map(([name, body]) =>
        fsp.writeFile(path.join(bin, name), body, { mode: 0o755 }),
      ),
    );
    await fsp.symlink(process.execPath, path.join(bin, "node"));
  });

  afterEach(() => fsp.rm(root, { recursive: true, force: true }));

  const layoutFor = (env: Record<string, string | undefined>): Layout => ({
    mode: "checkout",
    root: work,
    entry: path.join(work, "server/cli.ts"),
    version: "0.0.1",
    daemon: [env.REN_DAEMON_BIN ?? path.join(bin, "ren-daemon")],
    daemonManifest: path.join(work, "missing/package.json"),
    daemonStamp: path.join(work, "missing/.ren-build"),
    appSource: null,
  });

  const stubFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    await fsp.appendFile(path.join(stub, "calls.log"), `fetch ${url}\n`);
    const ok = await fsp
      .stat(path.join(stub, "fetch-ok"))
      .then(() => true)
      .catch(() => false);
    if (!ok) throw new Error("ECONNREFUSED");
    return url.endsWith("/api/daemon")
      ? new Response('{"address":"127.0.0.1:6768"}', {
          headers: { "Content-Type": "application/json" },
        })
      : new Response("<html>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
  };

  const run = async (
    command: string,
    overrides: Record<string, string | undefined> = {},
    platform: NodeJS.Platform = "darwin",
    mode: Layout["mode"] = "checkout",
    fetcher: typeof fetch | null = stubFetch,
  ): Promise<Run> => {
    const env = {
      ...process.env,
      XDG_STATE_HOME: undefined,
      PORT: undefined,
      HOST: undefined,
      REN_DAEMON_PORT: undefined,
      REN_ALLOWED_HOSTS: undefined,
      REN_NO_UPDATE_CHECK: undefined,
      HOME: home,
      REN_STATE_DIR: state,
      REN_LAUNCH_AGENTS_DIR: agents,
      LAUNCHCTL_BIN: path.join(bin, "launchctl"),
      PNPM_BIN: path.join(bin, "pnpm"),
      REN_DAEMON_BIN: path.join(bin, "ren-daemon"),
      PATH: `${bin}:${process.env.PATH}:${oddPath}`,
      STUB_DIR: stub,
      SERVICE_READY_SECONDS: "0",
      ...overrides,
    };
    let stdout = "";
    let stderr = "";
    let code: number | null = 0;
    try {
      await runService(command || undefined, {
        layout: { ...layoutFor(env), mode },
        env,
        platform,
        uid,
        execPath: process.execPath,
        ...(fetcher ? { fetch: fetcher } : {}),
        out: (line) => (stdout += `${line}\n`),
        err: (line) => (stderr += `${line}\n`),
      });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      stderr += `${error.message}\n`;
      code = error.code;
    }
    const log = await fsp.readFile(path.join(stub, "calls.log"), "utf8").catch(() => "");
    await fsp.rm(path.join(stub, "calls.log"), { force: true });
    return { code, stdout, stderr, calls: log.split("\n").filter(Boolean) };
  };

  const runRestartCmd = async (
    args: string[] = [],
    overrides: Record<string, string | undefined> = {},
    platform: NodeJS.Platform = "darwin",
    mode: Layout["mode"] = "checkout",
    fetcher: typeof fetch | null = stubFetch,
  ): Promise<Run> => {
    const env = {
      ...process.env,
      XDG_STATE_HOME: undefined,
      PORT: undefined,
      HOST: undefined,
      REN_DAEMON_PORT: undefined,
      REN_ALLOWED_HOSTS: undefined,
      REN_NO_UPDATE_CHECK: undefined,
      HOME: home,
      REN_STATE_DIR: state,
      REN_LAUNCH_AGENTS_DIR: agents,
      LAUNCHCTL_BIN: path.join(bin, "launchctl"),
      PNPM_BIN: path.join(bin, "pnpm"),
      REN_DAEMON_BIN: path.join(bin, "ren-daemon"),
      PATH: `${bin}:${process.env.PATH}:${oddPath}`,
      STUB_DIR: stub,
      SERVICE_READY_SECONDS: "0",
      ...overrides,
    };
    let stdout = "";
    let stderr = "";
    let code: number | null = 0;
    try {
      await runRestart(args, {
        layout: { ...layoutFor(env), mode },
        env,
        platform,
        uid,
        execPath: process.execPath,
        ...(fetcher ? { fetch: fetcher } : {}),
        out: (line) => (stdout += `${line}\n`),
        err: (line) => (stderr += `${line}\n`),
      });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      stderr += `${error.message}\n`;
      code = error.code;
    }
    const log = await fsp.readFile(path.join(stub, "calls.log"), "utf8").catch(() => "");
    await fsp.rm(path.join(stub, "calls.log"), { force: true });
    return { code, stdout, stderr, calls: log.split("\n").filter(Boolean) };
  };

  const deployed = async () => {
    await fsp.mkdir(path.join(state, "app"), { recursive: true });
    await fsp.writeFile(path.join(state, "app/index.html"), "<html>");
  };

  it("writes an escaped LaunchAgent plist that runs ren up from this checkout with the resolved state dir", async () => {
    await deployed();
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    const { code } = await run("install");
    expect(code).toBe(0);
    const xml = await fsp.readFile(plist, "utf8");
    expect((await fsp.stat(plist)).mode & 0o777).toBe(0o644);
    expect(await fsp.readdir(agents)).toEqual([`${LABEL}.plist`]);
    expect(xml).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(xml).toContain(
      "<key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>",
    );
    const parsed = readPlist(xml);
    expect(parsed.args).toEqual([path.join(bin, "node"), path.join(work, "server/cli.ts"), "up"]);
    expect(parsed.top).toEqual({
      Label: LABEL,
      WorkingDirectory: work,
      StandardOutPath: path.join(state, "ren-app.log"),
      StandardErrorPath: path.join(state, "ren-app.log"),
    });
    expect(parsed.env).toEqual({
      PATH: `${bin}:${process.env.PATH}:${oddPath}`,
      HOME: home,
      REN_STATE_DIR: state,
      REN_SERVER_MODE: "service",
    });
  });

  it.runIf(process.platform === "darwin")(
    "writes a LaunchAgent plist that plutil parses cleanly on macOS",
    async () => {
      await deployed();
      await fsp.writeFile(path.join(stub, "fetch-ok"), "");
      const { code } = await run("install");
      expect(code).toBe(0);
      const parsed = readPlist(await fsp.readFile(plist, "utf8"));
      const plutil = JSON.parse(
        execFileSync("plutil", ["-convert", "json", "-o", "-", plist], { encoding: "utf8" }),
      );
      expect(plutil).toEqual({
        Label: LABEL,
        ProgramArguments: parsed.args,
        WorkingDirectory: work,
        RunAtLoad: true,
        KeepAlive: { SuccessfulExit: false },
        EnvironmentVariables: parsed.env,
        StandardOutPath: path.join(state, "ren-app.log"),
        StandardErrorPath: path.join(state, "ren-app.log"),
      });
    },
  );

  it("resolves the state dir like ren up and bakes only PATH, HOME, REN_STATE_DIR, and REN_SERVER_MODE into a default plist", async () => {
    const xdg = path.join(root, `xdg${ODD}`);
    await fsp.mkdir(path.join(xdg, "ren/app"), { recursive: true });
    await fsp.writeFile(path.join(xdg, "ren/app/index.html"), "<html>");
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    const { code } = await run("install", {
      REN_STATE_DIR: "  ",
      XDG_STATE_HOME: `  ${xdg}\t`,
      PORT: " ",
      HOST: "",
    });
    expect(code).toBe(0);
    const { env, top } = readPlist(await fsp.readFile(plist, "utf8"));
    expect(env.REN_STATE_DIR).toBe(path.join(xdg, "ren"));
    expect(Object.keys(env).slice().sort()).toEqual([
      "HOME",
      "PATH",
      "REN_SERVER_MODE",
      "REN_STATE_DIR",
    ]);
    expect(top.StandardOutPath).toBe(path.join(xdg, "ren/ren-app.log"));
    await fsp.rm(plist);
    await fsp.mkdir(path.join(home, ".local/state/ren/app"), { recursive: true });
    await fsp.writeFile(path.join(home, ".local/state/ren/app/index.html"), "<html>");
    await run("install", { REN_STATE_DIR: undefined });
    expect(readPlist(await fsp.readFile(plist, "utf8")).env.REN_STATE_DIR).toBe(
      path.join(home, ".local/state/ren"),
    );
  });

  it("deploys first when the app isn't published, then loads the LaunchAgent", async () => {
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    const { code, calls, stdout } = await run("install");
    expect(code).toBe(0);
    expect(calls.slice(0, 3)).toEqual([
      "pnpm run deploy",
      `launchctl bootout gui/${uid} ${plist}`,
      `launchctl bootstrap gui/${uid} ${plist}`,
    ]);
    expect((await fsp.readFile(path.join(stub, "deploy-env"), "utf8")).split("\n")).toEqual([
      work,
      state,
      "",
    ]);
    expect(stdout).toContain(`service: installed ${plist}`);
    expect(stdout).toContain("LaunchAgent: installed, not loaded");
  });

  it("stops before installing when deploy fails after writing index.html", async () => {
    await fsp.appendFile(path.join(bin, "pnpm"), "exit 1\n");
    const { code, calls, stderr } = await run("install");
    expect(code).toBe(1);
    expect(calls).toEqual(["pnpm run deploy"]);
    expect(stderr).toContain("deploy failed");
    await expect(fsp.stat(plist)).rejects.toThrow(/ENOENT/);
  });

  it("fails when the deploy doesn't publish the app, before writing a plist", async () => {
    await fsp.writeFile(
      path.join(bin, "pnpm"),
      `#!/bin/sh\nprintf 'pnpm %s\\n' "$*" >> "$STUB_DIR/calls.log"\n`,
      {
        mode: 0o755,
      },
    );
    const { code, calls, stderr } = await run("install");
    expect(code).toBe(1);
    expect(calls).toEqual(["pnpm run deploy"]);
    expect(stderr).toContain("didn't publish");
    await expect(fsp.stat(plist)).rejects.toThrow(/ENOENT/);
  });

  it("skips the deploy when the app is published and reinstalls idempotently", async () => {
    await deployed();
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    const first = await run("install");
    const before = await fsp.readFile(plist, "utf8");
    const second = await run("install");
    expect([first.code, second.code]).toEqual([0, 0]);
    expect(await fsp.readFile(plist, "utf8")).toBe(before);
    for (const { calls } of [first, second]) {
      expect(
        calls.filter(
          (call) =>
            !call.startsWith("launchctl print") &&
            !call.startsWith("fetch") &&
            !call.startsWith("ren-daemon"),
        ),
      ).toEqual([
        `launchctl bootout gui/${uid} ${plist}`,
        `launchctl bootstrap gui/${uid} ${plist}`,
      ]);
    }
    expect(second.stdout).toContain("server: up at http://127.0.0.1:5173");
  });

  it("fails when nothing answers after the install, naming the address and the log", async () => {
    await deployed();
    const { code, stdout, stderr } = await run("install");
    expect(code).toBe(1);
    expect(stdout).toBe(`service: installed ${plist}\n`);
    expect(stderr).toBe(
      `service: installed, but nothing answers at http://127.0.0.1:5173 yet; check ${path.join(state, "ren-app.log")}\n`,
    );
  });

  it("fails clearly when launchctl can't load the plist", async () => {
    await deployed();
    await fsp.writeFile(
      path.join(bin, "launchctl"),
      `#!/bin/sh\nprintf 'launchctl %s\\n' "$*" >> "$STUB_DIR/calls.log"\n[ "$1" = bootstrap ] && exit 5\nexit 0\n`,
      { mode: 0o755 },
    );
    const { code, stderr } = await run("install");
    expect(code).toBe(1);
    expect(stderr).toContain(`launchctl couldn't load ${plist}`);
  });

  it("restarts the LaunchAgent, waits for server_up, and restarts a previously running daemon keeping terminals", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    await fsp.writeFile(path.join(stub, "daemon.json"), JSON.stringify({ localDaemon: "running" }));
    const { code, calls, stdout, stderr } = await run("restart");
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `launchctl kickstart -k gui/${uid}/${LABEL}`,
      "fetch http://127.0.0.1:5173/api/daemon",
      "fetch http://127.0.0.1:5173/",
      `ren-daemon daemon stop --keep-terminals --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon start --home ${path.join(state, "daemon")}`,
    ]);
    expect(stdout).toBe(
      `service: restarted ${LABEL}\nservice: restarted ren in ${path.join(state, "daemon")}\n`,
    );
  });

  it("skips a redundant daemon restart when the daemon was stopped before kickstart", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    await fsp.writeFile(path.join(stub, "daemon.json"), JSON.stringify({ localDaemon: "stopped" }));
    const { code, calls, stdout, stderr } = await run("restart");
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `launchctl kickstart -k gui/${uid}/${LABEL}`,
      "fetch http://127.0.0.1:5173/api/daemon",
      "fetch http://127.0.0.1:5173/",
    ]);
    expect(stdout).toBe(`service: restarted ${LABEL}\n`);
  });

  it("handles missing ren-daemon binary, server_up timeout, and daemon restart failures safely", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    const missingBin = await run("restart", {
      REN_DAEMON_BIN: path.join(root, "missing-ren-daemon"),
    });
    expect(missingBin.code).toBe(0);
    expect(missingBin.stderr).toBe("");
    expect(missingBin.stdout).toBe(`service: restarted ${LABEL}\n`);
    expect(missingBin.calls.some((call) => call.startsWith("ren-daemon "))).toBe(false);

    const unreachable = await run("restart");
    expect(unreachable.code).toBe(0);
    expect(unreachable.stderr).toBe("");
    expect(unreachable.stdout).toBe(`service: restarted ${LABEL}\n`);
    expect(unreachable.calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `launchctl kickstart -k gui/${uid}/${LABEL}`,
      "fetch http://127.0.0.1:5173/api/daemon",
      "fetch http://127.0.0.1:5173/",
    ]);

    await fsp.rm(path.join(stub, "fetch-ok"));
    await fsp.writeFile(path.join(stub, "daemon.json"), JSON.stringify({ localDaemon: "running" }));
    const timedOut = await run("restart");
    expect(timedOut.code).toBe(1);
    expect(timedOut.stderr).toContain("skipped ren server restart");
    expect(timedOut.calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `launchctl kickstart -k gui/${uid}/${LABEL}`,
      "fetch http://127.0.0.1:5173/api/daemon",
    ]);

    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    await fsp.writeFile(path.join(stub, "stop-fails"), "");
    const daemonFailed = await run("restart");
    expect(daemonFailed.code).toBe(1);
    expect(daemonFailed.stderr).toContain(`couldn't restart ren in ${path.join(state, "daemon")}`);
  });

  it("refuses to restart when the LaunchAgent isn't installed", async () => {
    const { code, calls, stderr } = await run("restart");
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(stderr).toContain("run pnpm run service:install first");
  });

  it("reports a kickstart that launchctl rejects", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "kickstart-fails"), "");
    const { code, stderr } = await run("restart");
    expect(code).toBe(1);
    expect(stderr).toContain("run pnpm run service:install again");
  });

  it("never switches a registered service to another installation or state directory", async () => {
    await deployed();
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    expect((await run("install")).code).toBe(0);
    const other = path.join(root, "separate");
    for (const command of ["install", "restart", "uninstall"]) {
      const result = await run(command, { REN_STATE_DIR: other });
      expect(result.code).toBe(1);
      expect(result.calls).toEqual([]);
    }
    await expect(fsp.stat(other)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uninstalls the LaunchAgent and leaves the daemon home and state alone", async () => {
    await deployed();
    await run("install");
    await fsp.mkdir(path.join(state, "daemon"), { recursive: true });
    await fsp.writeFile(path.join(state, "daemon/config.json"), '{"daemon":{}}');
    await fsp.writeFile(path.join(state, "sidebar.json"), "{}");
    const { code, calls } = await run("uninstall");
    expect(code).toBe(0);
    expect(calls).toEqual([`launchctl bootout gui/${uid} ${plist}`]);
    await expect(fsp.stat(plist)).rejects.toThrow(/ENOENT/);
    expect(await fsp.readFile(path.join(state, "daemon/config.json"), "utf8")).toBe(
      '{"daemon":{}}',
    );
    expect((await fsp.readdir(state)).slice().sort()).toEqual([
      "app",
      "daemon",
      "owner.json",
      "sidebar.json",
    ]);
    const again = await run("uninstall");
    expect(again.code).toBe(0);
  });

  it("keeps the plist and fails when launchctl can't unload a job that is still loaded", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "bootout-fails"), "");
    await fsp.writeFile(
      path.join(stub, "print"),
      `gui/${uid}/${LABEL} = {\n\tstate = running\n}\n`,
    );
    const { code, calls, stderr } = await run("uninstall");
    expect(code).toBe(1);
    expect(calls).toEqual([
      `launchctl bootout gui/${uid} ${plist}`,
      `launchctl print gui/${uid}/${LABEL}`,
    ]);
    expect(stderr).toContain(`launchctl couldn't unload ${LABEL}`);
    expect((await fsp.stat(plist)).isFile()).toBe(true);
  });

  it("removes the plist when bootout fails because launchd has no such job", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "bootout-fails"), "");
    const { code, calls } = await run("uninstall");
    expect(code).toBe(0);
    expect(calls).toEqual([
      `launchctl bootout gui/${uid} ${plist}`,
      `launchctl print gui/${uid}/${LABEL}`,
    ]);
    await expect(fsp.stat(plist)).rejects.toThrow(/ENOENT/);
  });

  it("reports a missing LaunchAgent, a silent server, and an unreachable daemon", async () => {
    const { code, calls, stdout } = await run("status");
    expect(code).toBe(0);
    expect(stdout.split("\n").slice(0, 3)).toEqual([
      "LaunchAgent: not installed",
      "server: not answering at http://127.0.0.1:5173",
      "ren server: unreachable",
    ]);
    expect(calls).toEqual([
      "fetch http://127.0.0.1:5173/api/daemon",
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
    ]);
  });

  it("probes the LaunchAgent's own address whatever PORT and HOST the shell exports", async () => {
    await deployed();
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    const install = await run("install");
    const status = await run("status", { PORT: "3000", HOST: "0.0.0.0" });
    for (const { code, calls, stdout } of [install, status]) {
      expect(code).toBe(0);
      expect(stdout).toContain("server: up at http://127.0.0.1:5173\n");
      expect([...new Set(calls.filter((call) => call.startsWith("fetch")))]).toEqual([
        "fetch http://127.0.0.1:5173/api/daemon",
        "fetch http://127.0.0.1:5173/",
      ]);
    }
  });

  it("keeps PORT, HOST, REN_ALLOWED_HOSTS, and REN_NO_UPDATE_CHECK from the install and probes that address afterwards", async () => {
    await deployed();
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    const install = await run("install", {
      PORT: " 5174 ",
      HOST: "0.0.0.0",
      REN_ALLOWED_HOSTS: "ren.example.com,.corp.internal",
      REN_NO_UPDATE_CHECK: "1",
    });
    expect(readPlist(await fsp.readFile(plist, "utf8")).env).toMatchObject({
      PORT: "5174",
      HOST: "0.0.0.0",
      REN_ALLOWED_HOSTS: "ren.example.com,.corp.internal",
      REN_NO_UPDATE_CHECK: "1",
    });
    const status = await run("status");
    const restart = await run("restart");
    for (const { code, calls } of [install, status, restart]) {
      expect(code).toBe(0);
      expect([...new Set(calls.filter((call) => call.startsWith("fetch")))]).toEqual([
        "fetch http://127.0.0.1:5174/api/daemon",
        "fetch http://127.0.0.1:5174/",
      ]);
    }
    await run("install", { HOST: "::1" });
    expect((await run("status")).stdout).toContain("server: up at http://[::1]:5173\n");
  });

  it("reports only a server that answers like ren as up, using native fetch against loopback servers", async () => {
    const serve = async (handler: http.RequestListener) => {
      const server = http.createServer(handler);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const { stdout } = await run("status", { REN_SERVICE_URL: url }, "darwin", "checkout", null);
      await new Promise((resolve) => server.close(resolve));
      return stdout.split("\n")[1];
    };
    const html = (res: http.ServerResponse) =>
      res.writeHead(200, { "Content-Type": "text/html" }).end("<html>");
    const json = (res: http.ServerResponse, body: string) =>
      res.writeHead(200, { "Content-Type": "application/json" }).end(body);
    const spa = await serve((_req, res) => html(res));
    expect(spa).toMatch(/^server: not answering at /);
    const noAddress = await serve((req, res) =>
      req.url === "/" ? html(res) : json(res, '{"address":""}'),
    );
    expect(noAddress).toMatch(/^server: not answering at /);
    const jsonPage = await serve((_req, res) => json(res, '{"address":"127.0.0.1:6768"}'));
    expect(jsonPage).toMatch(/^server: not answering at /);
    const redirect = await serve((req, res) =>
      req.url === "/"
        ? res.writeHead(302, { Location: "https://example.com/" }).end()
        : json(res, '{"address":"127.0.0.1:6768"}'),
    );
    expect(redirect).toMatch(/^server: not answering at /);
    const ren = await serve((req, res) =>
      req.url === "/" ? html(res) : json(res, '{"address":"127.0.0.1:6768"}'),
    );
    expect(ren).toMatch(/^server: up at http:\/\/127\.0\.0\.1:\d+$/);

    let badPortServer: http.Server | null = null;
    let boundPort: number | null = null;
    for (const candidate of [6000, 6665, 6666, 6667, 6668, 6669, 6697]) {
      const server = http.createServer((req, res) =>
        req.url === "/" ? html(res) : json(res, '{"address":"127.0.0.1:6768"}'),
      );
      const bound = await new Promise<boolean>((resolve) => {
        server.once("error", () => resolve(false));
        server.listen(candidate, "127.0.0.1", () => resolve(true));
      });
      if (bound) {
        badPortServer = server;
        boundPort = candidate;
        break;
      }
    }
    expect(boundPort).not.toBeNull();
    try {
      const badPortStatus = await run(
        "status",
        { REN_SERVICE_URL: `http://127.0.0.1:${boundPort}` },
        "darwin",
        "checkout",
        null,
      );
      expect(badPortStatus.stdout.split("\n")[1]).toBe(
        `server: up at http://127.0.0.1:${boundPort}`,
      );
    } finally {
      await new Promise((resolve) => badPortServer?.close(resolve));
    }
  });

  it("reports an installed LaunchAgent launchd hasn't loaded and a stopped daemon", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "daemon.json"), JSON.stringify({ localDaemon: "stopped" }));
    const { stdout } = await run("status");
    expect(stdout.split("\n").slice(0, 3)).toEqual([
      "LaunchAgent: installed, not loaded",
      "server: not answering at http://127.0.0.1:5173",
      "ren server: stopped",
    ]);
  });

  it("reports a running LaunchAgent with its pid, a healthy server, and the running daemon", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(
      path.join(stub, "print"),
      `gui/${uid}/${LABEL} = {\n\tendpoints = {\n\t\tstate = active\n\t}\n\tstate = running\n\tpid = 4242\n}\n`,
    );
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    await fsp.writeFile(
      path.join(stub, "daemon.json"),
      JSON.stringify({
        localDaemon: "running",
        daemonVersion: "0.21.4",
        listen: "127.0.0.1:6768,/tmp/p.sock",
      }),
    );
    const { code, calls, stdout } = await run("status");
    expect(code).toBe(0);
    expect(stdout.split("\n")).toEqual([
      "LaunchAgent: loaded, running (pid 4242)",
      "server: up at http://127.0.0.1:5173",
      "ren server: running 0.21.4 on 127.0.0.1:6768",
      `plist: ${plist}`,
      `ren server state: ${path.join(state, "daemon")}`,
      `log: ${path.join(state, "ren-app.log")}`,
      "",
    ]);
    expect(calls[0]).toBe(`launchctl print gui/${uid}/${LABEL}`);
  });

  it("reports ren's daemon build beside its base version", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(
      path.join(stub, "daemon.json"),
      JSON.stringify({
        localDaemon: "running",
        daemonVersion: "0.22.1",
        renBuild: "edc3c2275470",
        listen: "127.0.0.1:6768",
      }),
    );
    const { stdout } = await run("status");
    expect(stdout.split("\n")).toContain(
      "ren server: running 0.22.1 (build edc3c2275470) on 127.0.0.1:6768",
    );
  });

  it("reports a loaded LaunchAgent whose server stopped", async () => {
    await deployed();
    await run("install");
    await fsp.writeFile(
      path.join(stub, "print"),
      `gui/${uid}/${LABEL} = {\n\tstate = not running\n}\n`,
    );
    const { stdout } = await run("status");
    expect(stdout.split("\n")[0]).toBe("LaunchAgent: loaded, stopped");
  });

  it("prints usage for an unknown or missing subcommand", async () => {
    for (const command of ["start", ""]) {
      const { code, stderr, calls } = await run(command);
      expect(code).not.toBe(0);
      expect(stderr).toContain("usage: ren service install|uninstall|restart|status");
      expect(calls).toEqual([]);
    }
  });

  it("explains how to keep ren running on Linux, without touching launchctl", async () => {
    const { code, calls, stderr } = await run("install", {}, "linux");
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(stderr).toBe(
      "service: ren service is macOS-only. On Linux, keep pnpm run up running in tmux or a systemd user unit, and check it with node server/cli.ts daemon status.\n",
    );
    const packaged = await run("install", {}, "linux", "package");
    expect(packaged.stderr).toBe(
      "service: ren service is macOS-only. On Linux, keep ren up running in tmux or a systemd user unit, and check it with ren daemon status.\n",
    );
    await expect(fsp.stat(plist)).rejects.toThrow(/ENOENT/);
  });

  it("restarts LaunchAgent + daemon keeping terminals via ren restart when installed, and daemon-only otherwise", async () => {
    await fsp.writeFile(path.join(stub, "daemon.json"), JSON.stringify({ localDaemon: "running" }));
    const noPlist = await runRestartCmd([], {}, "darwin", "package");
    expect(noPlist.code).toBe(0);
    expect(noPlist.calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon stop --keep-terminals --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon start --home ${path.join(state, "daemon")}`,
    ]);
    expect(noPlist.stdout).toContain("if ren up is running in a terminal");

    await fsp.writeFile(path.join(stub, "daemon.json"), JSON.stringify({ localDaemon: "stopped" }));
    const competing = await runRestartCmd([], {}, "linux", "checkout");
    expect(competing.code).toBe(1);
    expect(competing.stderr).toContain("belongs to npm");
    expect(competing.calls).toEqual([]);
    await fsp.rm(path.join(state, "owner.json"));
    const freshHome = await runRestartCmd([], {}, "linux", "checkout");
    expect(freshHome.code).toBe(0);
    expect(freshHome.calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon config set daemon.listen 127.0.0.1:6768 --string --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon start --home ${path.join(state, "daemon")}`,
    ]);
    expect(freshHome.stdout).toContain("if pnpm run up is running in a terminal");

    const existingConfig = await runRestartCmd([], {}, "linux", "checkout");
    expect(existingConfig.code).toBe(0);
    expect(existingConfig.calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon start --home ${path.join(state, "daemon")}`,
    ]);

    await fsp.writeFile(
      path.join(stub, "daemon.json"),
      JSON.stringify({ localDaemon: "not_ready" }),
    );
    const unready = await runRestartCmd([], {}, "linux", "checkout");
    expect(unready.code).toBe(1);
    expect(unready.stderr).toContain("still not ready");
    expect(unready.calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
    ]);

    await deployed();
    await run("install");
    await fsp.writeFile(path.join(stub, "fetch-ok"), "");
    await fsp.writeFile(path.join(stub, "daemon.json"), JSON.stringify({ localDaemon: "running" }));
    const withPlist = await runRestartCmd([], {}, "darwin", "checkout");
    expect(withPlist.code).toBe(0);
    expect(withPlist.calls).toEqual([
      `ren-daemon daemon status --json --home ${path.join(state, "daemon")}`,
      `launchctl kickstart -k gui/${uid}/${LABEL}`,
      "fetch http://127.0.0.1:5173/api/daemon",
      "fetch http://127.0.0.1:5173/",
      `ren-daemon daemon stop --keep-terminals --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon start --home ${path.join(state, "daemon")}`,
    ]);
  });

  it("refuses detached restart on Linux or when the LaunchAgent isn't installed without touching the daemon", async () => {
    const onLinux = await runRestartCmd(["--detached"], {}, "linux");
    expect(onLinux.code).toBe(1);
    expect(onLinux.stderr).toContain("macOS-only");
    expect(onLinux.calls).toEqual([]);

    const missingPlist = await runRestartCmd(["--detached"], {}, "darwin");
    expect(missingPlist.code).toBe(1);
    expect(missingPlist.stderr).toContain(`${LABEL} isn't installed`);
    expect(missingPlist.calls).toEqual([]);
  });

  it("runs detached restart in-process on darwin once installed and logs step failures", async () => {
    await fsp.mkdir(agents, { recursive: true });
    await fsp.writeFile(plist, "<plist/>");
    const ok = await runRestartCmd(["--detached"], {}, "darwin");
    expect(ok.code).toBe(0);
    expect(ok.calls).toEqual([
      `ren-daemon daemon stop --keep-terminals --home ${path.join(state, "daemon")}`,
      `ren-daemon daemon start --home ${path.join(state, "daemon")}`,
      `launchctl kickstart -k gui/${uid}/${LABEL}`,
    ]);

    await fsp.writeFile(path.join(stub, "stop-fails"), "");
    const failed = await runRestartCmd(["--detached"], {}, "darwin");
    expect(failed.code).toBe(1);
    expect(failed.calls).toEqual([
      `ren-daemon daemon stop --keep-terminals --home ${path.join(state, "daemon")}`,
    ]);
    expect(await fsp.readFile(path.join(state, "ren-app.log"), "utf8")).toContain(
      "api/restart: daemon stop --keep-terminals failed: daemon stop failed",
    );
  });

  it.runIf(process.platform === "darwin")(
    "spawns a detached service restart that keeps terminals before kickstarting launchd",
    async () => {
      await fsp.mkdir(agents, { recursive: true });
      await fsp.writeFile(plist, "<plist/>");
      const env = {
        ...process.env,
        HOME: home,
        REN_STATE_DIR: state,
        REN_LAUNCH_AGENTS_DIR: agents,
        LAUNCHCTL_BIN: path.join(bin, "launchctl"),
        REN_DAEMON_BIN: path.join(bin, "ren-daemon"),
        STUB_DIR: stub,
      };
      spawnDetachedServiceRestart({
        env,
        uid,
        execPath: process.execPath,
      });
      const logFile = path.join(stub, "calls.log");
      const deadline = Date.now() + 5000;
      let calls: string[] = [];
      while (Date.now() < deadline) {
        const content = await fsp.readFile(logFile, "utf8").catch(() => "");
        calls = content.split("\n").filter(Boolean);
        if (calls.length >= 3) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(calls).toEqual([
        `ren-daemon daemon stop --keep-terminals --home ${path.join(state, "daemon")}`,
        `ren-daemon daemon start --home ${path.join(state, "daemon")}`,
        `launchctl kickstart -k gui/${uid}/${LABEL}`,
      ]);

      await fsp.rm(logFile, { force: true });
      await fsp.writeFile(path.join(stub, "stop-fails"), "");
      spawnDetachedServiceRestart({
        env,
        uid,
        execPath: process.execPath,
      });
      const appLog = path.join(state, "ren-app.log");
      const failDeadline = Date.now() + 5000;
      let logged = "";
      while (Date.now() < failDeadline) {
        logged = await fsp.readFile(appLog, "utf8").catch(() => "");
        if (logged.includes("api/restart:")) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(logged).toContain(
        "api/restart: daemon stop --keep-terminals failed: daemon stop failed",
      );
      const failedCalls = (await fsp.readFile(logFile, "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean);
      expect(failedCalls).toEqual([
        `ren-daemon daemon stop --keep-terminals --home ${path.join(state, "daemon")}`,
      ]);
    },
  );
});

describe("stableNode", () => {
  it("prefers the PATH node that resolves to the running binary, and falls back to the binary itself", async () => {
    const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "ren-node-")));
    const linked = path.join(root, "linked");
    const other = path.join(root, "other");
    await fsp.mkdir(linked);
    await fsp.mkdir(other);
    await fsp.symlink(process.execPath, path.join(linked, "node"));
    await fsp.writeFile(path.join(other, "node"), "#!/bin/sh\n", { mode: 0o755 });
    expect(stableNode(`${path.join(root, "missing")}:${linked}:${other}`, process.execPath)).toBe(
      path.join(linked, "node"),
    );
    expect(stableNode(`${other}:${linked}`, process.execPath)).toBe(process.execPath);
    expect(stableNode("", process.execPath)).toBe(process.execPath);
    await fsp.rm(root, { recursive: true, force: true });
  });
});
