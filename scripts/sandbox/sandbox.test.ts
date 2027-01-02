import { spawn } from "node:child_process";
import { once } from "node:events";
import os from "node:os";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRenApi } from "@ren/client";
import { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  WORKFLOWS_PLUGIN_ID,
  WorkflowSnapshotSchema,
  type WorkflowRun,
} from "@ren/protocol/ren/workflows";
import { BUILTIN_PROVIDER_IDS } from "@ren/server/sandbox";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { daemonWork } from "../../server/hostUpdate.ts";
import { parseSandboxArgs } from "../qa-sandbox.ts";
import { createSandboxAgentClients, installedProvidersForMode } from "./fake-providers.ts";
import { generateLargeFixtureFile } from "./git-fixtures.ts";
import { boot } from "./multi-host-fixture.ts";
import { buildPresetHostPlans } from "./presets.ts";
import {
  buildIsolatedEnv,
  DEFAULT_SANDBOX_MAX_LIFETIME_MS,
  resolveSandboxMaxLifetimeMs,
  startSandbox,
} from "./runner.ts";
import { PRESET_NAMES } from "./types.ts";

describe("qa-sandbox parseSandboxArgs", () => {
  it("uses default preset and parses all options", () => {
    expect(parseSandboxArgs([])).toEqual({
      preset: "default",
      built: false,
      host: "127.0.0.1",
      json: false,
    });
    expect(
      parseSandboxArgs(["--", "--preset", "multi-host", "--built", "--port", "5188", "--json"]),
    ).toEqual({
      preset: "multi-host",
      built: true,
      host: "127.0.0.1",
      port: 5188,
      json: true,
    });
  });

  it("parses onboarding and host states and lists the choices for unknown ones", () => {
    expect(
      parseSandboxArgs([
        "--preset",
        "empty",
        "--state",
        "daemon-down",
        "--tailscale",
        "active",
        "--server-mode",
        "terminal",
      ]),
    ).toMatchObject({ state: "daemon-down", tailscale: "active", serverMode: "terminal" });
    expect(() => parseSandboxArgs(["--state", "bogus"])).toThrow(
      /unknown --state "bogus" \(expected: no-cli, cli-off/,
    );
    expect(() => parseSandboxArgs(["--tailscale", "bogus"])).toThrow(/unknown --tailscale/);
    expect(() => parseSandboxArgs(["--server-mode", "dev"])).toThrow(/unknown --server-mode/);
  });

  it("rejects invalid presets, reserved ports, and unknown flags", () => {
    expect(() => parseSandboxArgs(["--preset", "unknown"])).toThrow(/unknown --preset/);
    expect(() => parseSandboxArgs(["--port", "5173"])).toThrow(/5173 is reserved/);
    expect(() => parseSandboxArgs(["--port", "6767"])).toThrow(/6767 is reserved/);
    expect(() => parseSandboxArgs(["--port", "6768"])).toThrow(/6768 is reserved/);
    expect(() => parseSandboxArgs(["--port", "0"])).toThrow(/between 1 and 65535/);
    expect(() => parseSandboxArgs(["--bogus"])).toThrow(/Unknown option/);
  });

  it("strips all external REN_* environment variables from isolated envs", () => {
    const isolated = buildIsolatedEnv(
      {
        PATH: "/usr/bin",
        REN_PROMPT_PREDICTIONS_CONFIG_FILE: "/real/config.json",
        REN_DAEMON_URL: "ws://127.0.0.1:6768",
        REN_CUSTOM_OVERRIDE: "1",
      },
      { REN_STATE_DIR: "/tmp/sandbox/state" },
    );
    expect(isolated.REN_STATE_DIR).toBe("/tmp/sandbox/state");
    expect(isolated.REN_PROMPT_PREDICTIONS_CONFIG_FILE).toBeUndefined();
    expect(isolated.REN_DAEMON_URL).toBeUndefined();
    expect(isolated.REN_CUSTOM_OVERRIDE).toBeUndefined();
  });

  it("turns npm release checks off in every isolated env", () => {
    expect(buildIsolatedEnv({ REN_NO_UPDATE_CHECK: "0" }, {}).REN_NO_UPDATE_CHECK).toBe("1");
  });

  it("resolves default and overridden maxLifetimeMs from options and env", () => {
    expect(resolveSandboxMaxLifetimeMs(undefined, {})).toBe(DEFAULT_SANDBOX_MAX_LIFETIME_MS);
    expect(resolveSandboxMaxLifetimeMs(15_000, {})).toBe(15_000);
    expect(resolveSandboxMaxLifetimeMs(null, { REN_SANDBOX_MAX_LIFETIME_MS: "5000" })).toBeNull();
    expect(resolveSandboxMaxLifetimeMs(0, {})).toBeNull();
    expect(resolveSandboxMaxLifetimeMs(undefined, { REN_SANDBOX_MAX_LIFETIME_MS: "0" })).toBeNull();
    expect(
      resolveSandboxMaxLifetimeMs(undefined, { REN_SANDBOX_MAX_LIFETIME_MS: "off" }),
    ).toBeNull();
    expect(resolveSandboxMaxLifetimeMs(undefined, { REN_SANDBOX_MAX_LIFETIME_MS: "45000" })).toBe(
      45_000,
    );
    expect(() => resolveSandboxMaxLifetimeMs(-1, {})).toThrow(/non-negative/);
    expect(() =>
      resolveSandboxMaxLifetimeMs(undefined, { REN_SANDBOX_MAX_LIFETIME_MS: "bogus" }),
    ).toThrow(/non-negative/);
  });
});

describe("sandbox provider isolation", () => {
  it("explicitly maps every built-in provider so host CLIs are never probed", async () => {
    for (const mode of ["empty", "disabled", "single", "standard"] as const) {
      const clients = createSandboxAgentClients(mode);
      const expected = new Set(installedProvidersForMode(mode));
      for (const providerId of BUILTIN_PROVIDER_IDS) {
        const client = clients[providerId];
        expect(client, `${mode}:${providerId}`).toBeDefined();
        expect(await client?.isAvailable()).toBe(expected.has(providerId));
      }
    }
  });
});

describe("sandbox presets", () => {
  it("builds valid plans across all presets with stress scale invariants", () => {
    for (const preset of PRESET_NAMES) {
      const plan = buildPresetHostPlans(preset, { peerServerId: "srv_peer_test" });
      expect(plan.primary.name).toBe("primary");
    }

    const def = buildPresetHostPlans("default");
    const findingsRun = def.primary.workflows?.find((w) => w.title === "glass glide review");
    expect(findingsRun?.display?.verdict).toEqual({ label: "2 findings", tone: "warn" });
    expect(findingsRun?.display?.items).toHaveLength(2);
    expect(
      findingsRun?.display?.items?.every((item) => item.titleMono && item.tag?.label === "P2"),
    ).toBe(true);
    expect(findingsRun?.calls[0]?.summaryBadge).toEqual({ label: "2 findings", tone: "warn" });

    const live = buildPresetHostPlans("live");
    const liveWorkflowThread = live.primary.threads.find((t) => t.alias === "workflow");
    expect(liveWorkflowThread?.liveScenario).toBe("workflow");
    expect(liveWorkflowThread?.liveWakeMessageId).toMatch(/^workflow:.+:terminal$/);
    expect(live.primary.workflows?.some((w) => w.originAgentId === liveWorkflowThread?.id)).toBe(
      true,
    );

    const stress = buildPresetHostPlans("stress");
    expect(stress.primary.threads.length).toBeGreaterThanOrEqual(60);
    const heavy = stress.primary.threads.find((t) => t.alias === "heavy");
    expect(heavy?.timeline?.length ?? 0).toBeGreaterThanOrEqual(200);

    const largeFile = generateLargeFixtureFile(2800, "after");
    expect(largeFile.split("\n").length).toBeGreaterThan(2500);

    const multi = buildPresetHostPlans("multi-host", { peerServerId: "srv_peer_test" });
    expect(multi.peer?.threads.length).toBe(3);
    expect(multi.offlinePeers?.length).toBe(1);
    const cross = multi.primary.threads.find((t) => t.alias === "cross-host-child");
    expect(cross?.labels?.["ren.parent-server-id"]).toBe("srv_peer_test");
  });
});

async function listProviders(daemonUrl: string) {
  const client = new DaemonClient({ url: `${daemonUrl}/ws`, clientId: "test-onboarding" });
  await client.connect();
  try {
    const deadline = Date.now() + 8000;
    for (;;) {
      const { entries } = await client.getProvidersSnapshot({});
      if (entries.every((entry) => entry.status !== "loading") || Date.now() > deadline) {
        const workspaces = await client.fetchWorkspaces({});
        const agents = await client.fetchAgents({ filter: { includeArchived: true } });
        return {
          off: entries.filter((entry) => !entry.enabled).map((entry) => entry.provider),
          ready: entries
            .filter((entry) => entry.enabled && entry.status === "ready")
            .map((entry) => entry.provider),
          workspaces: workspaces.entries.length,
          agents: agents.entries.length,
        };
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  } finally {
    await client.close();
  }
}

describe("sandbox onboarding states", () => {
  it.concurrent.each([
    { state: "no-cli" as const, off: false, ready: [], workspaces: 0 },
    { state: "cli-off" as const, off: true, ready: [], workspaces: 0 },
    { state: "no-project" as const, off: false, ready: ["claude"], workspaces: 0 },
    { state: "ready" as const, off: false, ready: ["claude"], workspaces: 1 },
  ])(
    "seeds $state",
    async ({ state, off, ready, workspaces }) => {
      const sandbox = await startSandbox({ preset: "empty", state, webServer: false });
      try {
        const seen = await listProviders(sandbox.manifest.daemonUrl);
        expect(seen).toMatchObject({ ready, workspaces, agents: 0 });
        expect(
          ["claude", "codex", "opencode"].every((provider) => seen.off.includes(provider)),
        ).toBe(off);
      } finally {
        await sandbox.close();
      }
    },
    40_000,
  );

  it("rejects a state on seeded presets", async () => {
    await expect(startSandbox({ preset: "default", state: "ready" })).rejects.toThrow(
      /--state requires --preset empty/,
    );
  });

  it("serves the web app in service mode with the daemon down", async () => {
    const sandbox = await startSandbox({
      preset: "empty",
      state: "daemon-down",
      serverMode: "service",
    });
    try {
      const { url, hosts } = sandbox.manifest;
      expect(await (await fetch(`${url}/api/daemon`)).json()).toEqual({
        address: "127.0.0.1:1",
        serverMode: "service",
      });
      expect(hosts.primary?.status).toBe("offline");
    } finally {
      await sandbox.close();
    }
  }, 40_000);
});

describe("sandbox daemon integration", () => {
  it.each([
    ["qa-sandbox.ts", "SIGTERM", 143],
    ["qa-webkit.mjs", "SIGINT", 130],
  ] as const)("cleans up %s when interrupted during startup", async (script, signal, code) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-interrupt-"));
    const child = spawn(
      process.execPath,
      [path.resolve(import.meta.dirname, "..", script), "--preset", "empty", "--built"],
      {
        env: { ...process.env, TMPDIR: tmp },
        stdio: "ignore",
        timeout: 20_000,
        killSignal: "SIGKILL",
      },
    );
    const exited = once(child, "exit");
    try {
      await expect
        .poll(
          () =>
            fs
              .readdirSync(tmp)
              .some((dir) => fs.existsSync(path.join(tmp, dir, "host-primary", "seed-spec.json"))),
          { interval: 10, timeout: 10_000 },
        )
        .toBe(true);
      child.kill(signal);
      expect(await exited).toEqual([code, null]);
      expect(fs.readdirSync(tmp).filter((dir) => dir.startsWith("ren-"))).toEqual([]);
    } finally {
      child.kill("SIGKILL");
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects starting on an already-occupied port", async () => {
    const blocker = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end("unrelated");
    });
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const addr = blocker.address();
    const occupiedPort = typeof addr === "object" && addr ? addr.port : 0;
    try {
      await expect(startSandbox({ preset: "empty", port: occupiedPort })).rejects.toThrow(
        /already in use/,
      );
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("boots empty preset hermetically and cleans up temp root", async () => {
    let sandbox: Awaited<ReturnType<typeof startSandbox>> | null = null;
    try {
      sandbox = await startSandbox({ preset: "empty" });
      const { rootDir, daemonUrl, url } = sandbox.manifest;
      expect(fs.existsSync(rootDir)).toBe(true);
      const res = await fetch(`${url}/api/daemon`);
      expect(res.ok).toBe(true);
      const info = (await res.json()) as { address: string };
      expect(info.address).toMatch(/^127\.0\.0\.1:\d+$/);

      const client = new DaemonClient({ url: `${daemonUrl}/ws`, clientId: "test-empty" });
      await client.connect();
      try {
        const agents = await client.fetchAgents({ filter: { includeArchived: true } });
        expect(agents.entries).toHaveLength(0);
        const workspaces = await client.fetchWorkspaces({});
        expect(workspaces.entries).toHaveLength(0);

        const envFile = path.join(rootDir, "terminal-env");
        const script = `printf '%s\\n' "$REN_SERVICE_URL" "$TAILSCALE_BIN" "$LAUNCHCTL_BIN" > "${envFile}"`;
        await client.createTerminal(rootDir, "env", undefined, {
          command: "/bin/sh",
          args: ["-c", script],
        });
        await vi.waitFor(
          () =>
            expect(fs.readFileSync(envFile, "utf8").trim().split("\n")).toEqual([
              url,
              path.join(rootDir, "bin/tailscale"),
              path.join(rootDir, "bin/launchctl"),
            ]),
          { timeout: 8000, interval: 80 },
        );
      } finally {
        await client.close();
      }
    } finally {
      const rootDir = sandbox?.manifest.rootDir;
      if (sandbox) await sandbox.close();
      expect(Boolean(rootDir && fs.existsSync(rootDir))).toBe(false);
    }
  }, 40_000);

  it("reaps spawned terminal workers and tears down automatically when maxLifetimeMs expires", async () => {
    const sandbox = await startSandbox({
      preset: "empty",
      webServer: false,
      maxLifetimeMs: 8_000,
    });
    const { rootDir, daemonUrl, stateDir } = sandbox.manifest;
    const workerDir = path.join(stateDir, "daemon", "terminal-worker");
    let workerPid: number | null = null;
    const client = new DaemonClient({ url: `${daemonUrl}/ws`, clientId: "test-watchdog" });
    try {
      await client.connect();
      await client.createTerminal(rootDir, "watchdog", undefined, {
        command: "/bin/sh",
        args: ["-c", "sleep 60"],
      });
      await vi.waitFor(
        () => {
          const files = fs.existsSync(workerDir)
            ? fs.readdirSync(workerDir).filter((name) => /^\d+\.json$/.test(name))
            : [];
          const first = files[0] ?? "";
          expect(first).toBeTruthy();
          const pid = Number(first.replace(/\.json$/, ""));
          expect(Number.isInteger(pid) && pid > 0).toBe(true);
          workerPid = pid;
        },
        { timeout: 5_000, interval: 80 },
      );
    } finally {
      await client.close();
    }

    await vi.waitFor(
      () => {
        expect(fs.existsSync(rootDir)).toBe(false);
      },
      { timeout: 15_000, interval: 150 },
    );
    expect(workerPid).not.toBeNull();
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await vi.waitFor(() => expect(isAlive(workerPid!)).toBe(false), {
      timeout: 5_000,
      interval: 100,
    });
  }, 30_000);

  it("cleans up daemon children and rootDir when an ad-hoc caller receives SIGTERM", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-adhoc-sigterm-"));
    const script = [
      `import { startSandbox } from ${JSON.stringify(path.resolve(import.meta.dirname, "runner.ts"))};`,
      `const sb = await startSandbox({ preset: "empty", webServer: false });`,
      `console.log(JSON.stringify({ rootDir: sb.manifest.rootDir, daemonUrl: sb.manifest.daemonUrl }));`,
      `await new Promise(() => {});`,
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TMPDIR: tmp },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let rootDir = "";
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timed out waiting for ad-hoc sandbox")),
          20_000,
        );
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
          const nl = stdout.indexOf("\n");
          if (nl === -1) return;
          const parsed: unknown = JSON.parse(stdout.slice(0, nl));
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "rootDir" in parsed &&
            typeof parsed.rootDir === "string"
          ) {
            rootDir = parsed.rootDir;
          }
          clearTimeout(timer);
          resolve();
        });
        child.once("exit", (code, sig) => {
          clearTimeout(timer);
          reject(new Error(`Ad-hoc sandbox exited early (code=${code}, sig=${sig})`));
        });
      });
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      expect(await exited).toEqual([143, null]);
      expect(rootDir).toBeTruthy();
      expect(fs.existsSync(rootDir)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it("reaps live terminal workers and rootDir via guardian when a caller exits without close()", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-exit-no-close-"));
    const script = [
      `import fs from "node:fs";`,
      `import path from "node:path";`,
      `import { DaemonClient } from "@ren/client/internal/daemon-client";`,
      `import { startSandbox } from ${JSON.stringify(path.resolve(import.meta.dirname, "runner.ts"))};`,
      `const sb = await startSandbox({ preset: "empty", webServer: false });`,
      `const client = new DaemonClient({ url: sb.manifest.daemonUrl + "/ws", clientId: "exit-test", reconnect: { enabled: false } });`,
      `await client.connect();`,
      `await client.createTerminal(sb.manifest.rootDir, "long", undefined, { command: "/bin/sh", args: ["-c", "sleep 60"] });`,
      `const workerDir = path.join(sb.manifest.stateDir, "daemon", "terminal-worker");`,
      `let workerPid = 0;`,
      `for (let i = 0; i < 100; i += 1) {`,
      `  const files = fs.existsSync(workerDir) ? fs.readdirSync(workerDir).filter((n) => /^\\d+\\.json$/.test(n)) : [];`,
      `  if (files.length > 0) { workerPid = Number(files[0].replace(/\\.json$/, "")); break; }`,
      `  await new Promise((r) => setTimeout(r, 50));`,
      `}`,
      `console.log(JSON.stringify({ rootDir: sb.manifest.rootDir, workerPid }));`,
      `process.exit(0);`,
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TMPDIR: tmp },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let rootDir = "";
    let workerPid = 0;
    try {
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      const exited = await once(child, "exit");
      expect(exited).toEqual([0, null]);
      const line = stdout.trim().split("\n").pop() ?? "";
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "rootDir" in parsed &&
        typeof parsed.rootDir === "string" &&
        "workerPid" in parsed &&
        typeof parsed.workerPid === "number"
      ) {
        rootDir = parsed.rootDir;
        workerPid = parsed.workerPid;
      }
      expect(rootDir).toBeTruthy();
      expect(workerPid).toBeGreaterThan(0);
      const isAlive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      await vi.waitFor(
        () => {
          expect(isAlive(workerPid)).toBe(false);
          expect(fs.existsSync(rootDir)).toBe(false);
        },
        { timeout: 15_000, interval: 100 },
      );
    } finally {
      child.kill("SIGKILL");
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it("aborts pending startup cleanly when maxLifetimeMs expires during web readiness", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-startup-timeout-"));
    const prevTmp = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    try {
      await expect(
        startSandbox({ preset: "empty", webServer: true, maxLifetimeMs: 250 }),
      ).rejects.toThrow(/teardown|aborted|exited/i);
      await vi.waitFor(
        () => {
          expect(fs.readdirSync(tmp).filter((name) => name.startsWith("ren-qa-sandbox-"))).toEqual(
            [],
          );
        },
        { timeout: 10_000, interval: 100 },
      );
    } finally {
      if (prevTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmp;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 25_000);

  it("exits standalone callers with code 124 on maxLifetimeMs even with an open reconnecting DaemonClient", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-hung-client-"));
    const script = [
      `import { DaemonClient } from "@ren/client/internal/daemon-client";`,
      `import { startSandbox } from ${JSON.stringify(path.resolve(import.meta.dirname, "runner.ts"))};`,
      `const sb = await startSandbox({ preset: "empty", webServer: false, maxLifetimeMs: 3500 });`,
      `const client = new DaemonClient({ url: sb.manifest.daemonUrl + "/ws", clientId: "hung-client" });`,
      `await client.connect();`,
      `console.log(JSON.stringify({ rootDir: sb.manifest.rootDir }));`,
      `await new Promise(() => {});`,
    ].join("\n");
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp };
    delete env.VITEST;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let rootDir = "";
    try {
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      const exited = await once(child, "exit");
      expect(exited).toEqual([124, null]);
      const line = stdout.trim().split("\n").pop() ?? "";
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "rootDir" in parsed &&
        typeof parsed.rootDir === "string"
      ) {
        rootDir = parsed.rootDir;
      }
      expect(rootDir).toBeTruthy();
      expect(fs.existsSync(rootDir)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "routes maxLifetimeMs expiry through onMaxLifetime to abort and reap detached child groups before exiting 124",
    async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-on-max-lifetime-"));
      const script = [
        `import { spawn } from "node:child_process";`,
        `import { once } from "node:events";`,
        `import { startSandbox } from ${JSON.stringify(path.resolve(import.meta.dirname, "runner.ts"))};`,
        `const controller = new AbortController();`,
        `let detachedExit = null;`,
        `const sb = await startSandbox({`,
        `  preset: "empty",`,
        `  webServer: false,`,
        `  maxLifetimeMs: 2500,`,
        `  onMaxLifetime: async () => {`,
        `    controller.abort("TIMEOUT");`,
        `    if (detachedExit) await detachedExit;`,
        `  },`,
        `}, controller.signal);`,
        `const detached = spawn("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], {`,
        `  detached: true,`,
        `  stdio: ["ignore", "pipe", "ignore"],`,
        `});`,
        `let grandBuf = "";`,
        `const grandchildPid = await new Promise((resolve) => {`,
        `  detached.stdout.on("data", (chunk) => {`,
        `    grandBuf += chunk.toString("utf8");`,
        `    const nl = grandBuf.indexOf("\\n");`,
        `    if (nl !== -1) resolve(Number(grandBuf.slice(0, nl).trim()));`,
        `  });`,
        `});`,
        `controller.signal.addEventListener("abort", () => {`,
        `  try { process.kill(-detached.pid, "SIGTERM"); } catch {}`,
        `}, { once: true });`,
        `detachedExit = once(detached, "exit");`,
        `console.log(JSON.stringify({ rootDir: sb.manifest.rootDir, childPid: detached.pid, grandchildPid }));`,
        `await new Promise(() => {});`,
      ].join("\n");
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp };
      delete env.VITEST;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let rootDir = "";
      let childPid = 0;
      let grandchildPid = 0;
      try {
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        const exited = await once(child, "exit");
        expect(exited).toEqual([124, null]);
        const line = stdout.trim().split("\n").pop() ?? "";
        const parsed: unknown = JSON.parse(line);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "rootDir" in parsed &&
          typeof parsed.rootDir === "string" &&
          "childPid" in parsed &&
          typeof parsed.childPid === "number" &&
          "grandchildPid" in parsed &&
          typeof parsed.grandchildPid === "number"
        ) {
          rootDir = parsed.rootDir;
          childPid = parsed.childPid;
          grandchildPid = parsed.grandchildPid;
        }
        expect(rootDir).toBeTruthy();
        expect(childPid).toBeGreaterThan(0);
        expect(grandchildPid).toBeGreaterThan(0);
        expect(fs.existsSync(rootDir)).toBe(false);
        const isAlive = (pid: number) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        await vi.waitFor(
          () => {
            expect(isAlive(childPid)).toBe(false);
            expect(isAlive(grandchildPid)).toBe(false);
          },
          { timeout: 5_000, interval: 50 },
        );
      } finally {
        if (childPid > 0) {
          try {
            process.kill(-childPid, "SIGKILL");
          } catch {
            childPid = 0;
          }
        }
        child.kill("SIGKILL");
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it("reads work over the published owner socket on a password-protected daemon", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ren-owner-test-"));
    onTestFinished(() => {
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    vi.stubEnv("HOME", dir);
    const { port, ownerEndpoint } = await boot(dir);
    expect(ownerEndpoint).toBeTruthy();
    const daemonHome = path.join(dir, "daemon");
    const daemonUrl = `ws://127.0.0.1:${port}`;
    const client = new DaemonClient({ url: daemonUrl + "/ws", clientId: "sandbox-owner" });
    try {
      await client.connect();
      const result = await client.setDaemonPassword({ password: "sandbox-password" });
      expect(result.passwordConfigured).toBe(true);
    } finally {
      await client.close();
    }
    await expect(daemonWork(daemonHome, daemonUrl)).rejects.toThrow(/password/i);
    fs.writeFileSync(path.join(daemonHome, "ren.pid"), JSON.stringify({ ownerEndpoint }));
    expect(await daemonWork(daemonHome, daemonUrl)).toMatchObject({
      blocking: false,
      activeAgents: 0,
    });
  });

  it("boots live preset with active streaming, approvable permission, background work, workflow follow-up, and error", async () => {
    const sandbox = await startSandbox({ preset: "live", webServer: false });
    const { daemonUrl, threads } = sandbox.manifest;
    try {
      const client = new DaemonClient({ url: `${daemonUrl}/ws`, clientId: "test-live" });
      await client.connect();
      try {
        const streamingId = threads.streaming ?? "";
        const permissionId = threads.permission ?? "";
        const subagentId = threads.subagent ?? "";
        const queuedId = threads.queued ?? "";
        const errorId = threads.error ?? "";
        const workflowId = threads.workflow ?? "";
        const workflowWorkerId = threads["live-workflow-worker"] ?? "";
        expect(streamingId).toBeTruthy();
        expect(permissionId).toBeTruthy();
        expect(subagentId).toBeTruthy();
        expect(queuedId).toBeTruthy();
        expect(errorId).toBeTruthy();
        expect(workflowId).toBeTruthy();
        expect(workflowWorkerId).toBeTruthy();

        const streaming = await client.fetchAgent(streamingId);
        expect(streaming?.agent.status).toBe("running");

        const perm = await client.fetchAgent(permissionId);
        const firstPerm = perm?.agent.pendingPermissions[0];
        if (!firstPerm) throw new Error("Expected a pending permission");
        const blockers = await daemonWork(
          path.join(sandbox.manifest.stateDir, "daemon"),
          daemonUrl,
        );
        expect(blockers.blocking).toBe(true);
        expect(blockers.activeAgents).toBeGreaterThanOrEqual(2);
        await client.respondToPermission(permissionId, firstPerm.id, { behavior: "allow" });

        const deadline = Date.now() + 8000;
        let settled = false;
        while (Date.now() < deadline) {
          const after = await client.fetchAgent(permissionId);
          if (after?.agent.pendingPermissions.length === 0 && after.agent.status === "idle") {
            settled = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 80));
        }
        expect(settled).toBe(true);

        const subagent = await client.fetchAgent(subagentId);
        expect(subagent?.agent.backgroundWork?.count ?? 0).toBeGreaterThan(0);

        const queued = await client.fetchAgent(queuedId);
        expect(queued?.agent.status).toBe("running");

        const errored = await client.fetchAgent(errorId);
        expect(errored?.agent.lastError).toBeTruthy();

        const workflowAgent = await client.fetchAgent(workflowId);
        expect(workflowAgent?.agent.status).toBe("running");
        const timeline = await client.fetchAgentTimeline(workflowId, {
          direction: "tail",
          limit: 40,
        });
        const items = timeline.entries.map((entry) => entry.item);
        expect(
          items.some((item) => item.type === "tool_call" && item.name === "mcp__ren__run_workflow"),
        ).toBe(true);
        expect(
          items.some(
            (item) =>
              item.type === "user_message" && /^workflow:.+:terminal$/.test(item.messageId ?? ""),
          ),
        ).toBe(true);
        expect(items.some((item) => item.type === "reasoning")).toBe(true);
        const workflowRuns = await new Promise<WorkflowRun[]>((resolve, reject) => {
          const sub = client.observePluginRpc(WORKFLOWS_PLUGIN_ID, "state", {
            agentId: workflowId,
          });
          let finished = false;
          let stop = () => {};
          const done = (fn: () => void) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            stop();
            void sub.release().catch(() => undefined);
            fn();
          };
          const timer = setTimeout(() => {
            done(() => reject(new Error("Timed out waiting for ren-workflows snapshot")));
          }, 5000);
          const fail = (err: unknown) =>
            done(() => reject(err instanceof Error ? err : new Error(String(err))));
          stop = sub.subscribe({
            snapshot: () => undefined,
            update: (message) => {
              if (message.type !== "plugin.rpc.event") return;
              done(() => resolve(WorkflowSnapshotSchema.parse(message.payload.event).runs));
            },
            error: fail,
          });
          sub.ready.catch(fail);
        });
        expect(workflowRuns).toHaveLength(1);
        expect(workflowRuns[0]?.title).toBe("glass glide review");
        expect(workflowRuns[0]?.calls[0]?.childThreadId).toBe(workflowWorkerId);
      } finally {
        await client.close();
      }
    } finally {
      await sandbox.close();
    }
  }, 45_000);

  it("boots multi-host preset with an online loopback peer and an offline peer", async () => {
    const sandbox = await startSandbox({ preset: "multi-host", webServer: false });
    const { daemonUrl, hosts } = sandbox.manifest;
    try {
      expect(hosts.buildbox?.status).toBe("online");
      expect(hosts["staging-gpu"]?.status).toBe("offline");

      const client = new DaemonClient({ url: `${daemonUrl}/ws`, clientId: "test-multi" });
      await client.connect();
      const ren = createRenApi(client);
      try {
        const dir = await ren.hosts.list();
        const onlinePeer = dir.hosts.find((h) => h.label === "buildbox");
        const offlinePeer = dir.hosts.find((h) => h.label === "staging-gpu");
        expect(onlinePeer?.status).toBe("online");
        expect(offlinePeer).toBeDefined();
        expect(offlinePeer?.status).not.toBe("online");

        const peerClient = await ren.hosts.client(onlinePeer!.serverId!);
        try {
          const peerAgents = await peerClient.agents.list({});
          expect(peerAgents.entries.length).toBe(3);
        } finally {
          await peerClient.dispose();
        }
      } finally {
        await ren.dispose();
        await client.close();
      }
    } finally {
      await sandbox.close();
    }
  }, 45_000);
});
