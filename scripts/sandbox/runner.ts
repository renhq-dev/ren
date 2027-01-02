import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRenApi } from "@ren/client";
import { DaemonClient } from "@ren/client/internal/daemon-client";
import { isRecord } from "@ren/protocol/ren/records";
import { reapTerminalWorkers } from "@ren/server/sandbox";
import { seedHostStubs, writeHostStubs } from "./host-stubs.ts";
import { buildPresetHostPlans } from "./presets.ts";
import type {
  HostSeedConfig,
  RunningSandbox,
  SandboxHostInfo,
  SandboxManifest,
  SandboxServerMode,
  StartSandboxOptions,
} from "./types.ts";

const SANDBOX_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SANDBOX_DIR, "../..");
const DAEMON_HOST_SCRIPT = path.join(SANDBOX_DIR, "daemon-host.ts");
const GUARDIAN_SCRIPT = path.join(SANDBOX_DIR, "guardian.ts");
const UNREACHABLE_DAEMON_URL = "ws://127.0.0.1:1";
const RESERVED_PORTS = new Set([5173, 6767, 6768]);
const DETACH_PROCESS_GROUP = process.platform !== "win32";
export const DEFAULT_SANDBOX_MAX_LIFETIME_MS = 10 * 60_000;
const SHADOWED_HARNESS_BINS = [
  "claude",
  "codex",
  "opencode",
  "copilot",
  "pi",
  "omp",
  "agy",
  "antigravity",
] as const;

interface SpawnedDaemonHost {
  child: ChildProcess;
  port: number;
  serverId: string;
  daemonUrl: string;
  stateDir: string;
  homeDir: string;
  xdgStateHome: string;
  threads: Record<string, string>;
  workspaces: Record<string, string>;
}

export function assertAllowedSandboxPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`qa-sandbox: port must be between 1 and 65535, got "${port}"`);
  }
  if (RESERVED_PORTS.has(port)) {
    throw new Error(`qa-sandbox: port ${port} is reserved`);
  }
}

export function resolveSandboxMaxLifetimeMs(
  optionValue?: number | null,
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  if (optionValue === null || optionValue === 0 || optionValue === Number.POSITIVE_INFINITY) {
    return null;
  }
  if (typeof optionValue === "number") {
    if (!Number.isFinite(optionValue) || optionValue < 0) {
      throw new Error(
        `qa-sandbox: maxLifetimeMs must be a non-negative finite number, got "${optionValue}"`,
      );
    }
    return Math.floor(optionValue);
  }
  const raw = env.REN_SANDBOX_MAX_LIFETIME_MS?.trim();
  if (!raw) return DEFAULT_SANDBOX_MAX_LIFETIME_MS;
  const lowered = raw.toLowerCase();
  if (lowered === "0" || lowered === "off" || lowered === "none") return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(
      `qa-sandbox: REN_SANDBOX_MAX_LIFETIME_MS must be a non-negative number, got "${raw}"`,
    );
  }
  return Math.floor(parsed);
}

export function buildIsolatedEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (key.startsWith("REN_")) {
      delete env[key];
    }
  }
  return { ...env, REN_NO_UPDATE_CHECK: "1", ...overrides };
}

function assertPortFree(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", () => {
      reject(new Error(`qa-sandbox: port ${port} on ${host} is already in use`));
    });
    srv.listen(port, host, () => {
      srv.close(() => resolve());
    });
  });
}

interface ReservedPort {
  port: number;
  release: () => Promise<void>;
}

function reserveFreePort(host = "127.0.0.1"): Promise<ReservedPort> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, host, () => {
      const address = srv.address();
      if (!address || typeof address === "string") {
        srv.close(() => reject(new Error("Could not resolve ephemeral port")));
        return;
      }
      const { port } = address;
      let released = false;
      const release = () => {
        if (released) return Promise.resolve();
        released = true;
        return new Promise<void>((done) => srv.close(() => done()));
      };
      resolve({ port, release });
    });
  });
}

async function waitSandboxWebReady(
  url: string,
  child: ChildProcess,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Sandbox web server exited early (code=${child.exitCode}, signal=${child.signalCode})`,
      );
    }
    try {
      const res = await fetch(`${url}/api/daemon`);
      if (res.status === 200) {
        const body: unknown = await res.json();
        if (
          typeof body === "object" &&
          body !== null &&
          "address" in body &&
          typeof body.address === "string" &&
          body.address.length > 0
        )
          return;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 150));
      continue;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for sandbox web server at ${url}`);
}

interface ActiveSandboxEntry {
  cleanup: () => Promise<void>;
  releaseToGuardian: () => void;
}

const activeSandboxes = new Map<symbol, ActiveSandboxEntry>();
let exitHookInstalled = false;
let sigintHookInstalled = false;
let sigtermHookInstalled = false;
let signalTeardownStarted = false;

const onProcessExit = () => {
  for (const entry of activeSandboxes.values()) {
    entry.releaseToGuardian();
  }
};

const handleProcessSignal = (sig: "SIGINT" | "SIGTERM") => {
  if (signalTeardownStarted) return;
  signalTeardownStarted = true;
  const entries = [...activeSandboxes.values()];
  void Promise.allSettled(entries.map((entry) => entry.cleanup())).finally(() => {
    process.exit(sig === "SIGINT" ? 130 : 143);
  });
};

const onProcessSigint = () => handleProcessSignal("SIGINT");
const onProcessSigterm = () => handleProcessSignal("SIGTERM");

function registerActiveSandbox(entry: ActiveSandboxEntry): () => void {
  const token = Symbol("sandbox");
  activeSandboxes.set(token, entry);
  if (!exitHookInstalled) {
    process.on("exit", onProcessExit);
    exitHookInstalled = true;
  }
  if (!sigintHookInstalled && process.listenerCount("SIGINT") === 0) {
    process.on("SIGINT", onProcessSigint);
    sigintHookInstalled = true;
  }
  if (!sigtermHookInstalled && process.listenerCount("SIGTERM") === 0) {
    process.on("SIGTERM", onProcessSigterm);
    sigtermHookInstalled = true;
  }
  return () => {
    activeSandboxes.delete(token);
    if (activeSandboxes.size > 0) return;
    if (exitHookInstalled) {
      process.off("exit", onProcessExit);
      exitHookInstalled = false;
    }
    if (sigintHookInstalled) {
      process.off("SIGINT", onProcessSigint);
      sigintHookInstalled = false;
    }
    if (sigtermHookInstalled) {
      process.off("SIGTERM", onProcessSigterm);
      sigtermHookInstalled = false;
    }
    signalTeardownStarted = false;
  };
}

interface SandboxGuardian {
  send(message: Record<string, unknown>): void;
  disarm(): void;
  release(): void;
}

function spawnSandboxGuardian(rootDir: string): SandboxGuardian {
  const child = spawn(process.execPath, [GUARDIAN_SCRIPT], {
    cwd: REPO_ROOT,
    env: buildIsolatedEnv(process.env, {}),
    detached: DETACH_PROCESS_GROUP,
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.unref();
  child.stdin.on("error", () => undefined);
  let closed = false;
  const writeMessage = (message: Record<string, unknown>) => {
    if (closed || child.stdin.destroyed || child.stdin.writableEnded) return;
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      closed = true;
    }
  };
  writeMessage({ type: "root", rootDir });
  return {
    send: writeMessage,
    disarm() {
      if (closed) return;
      writeMessage({ type: "disarm" });
      closed = true;
      try {
        child.stdin.end();
      } catch {
        return;
      }
    },
    release() {
      if (closed) return;
      closed = true;
      try {
        child.stdin.end();
      } catch {
        return;
      }
    },
  };
}

function signalChildTree(child: ChildProcess | null | undefined, signal: NodeJS.Signals): boolean {
  if (child?.exitCode !== null || child.signalCode !== null) return false;
  if (DETACH_PROCESS_GROUP && typeof child.pid === "number" && child.pid > 0) {
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch {
      return killDirectChild(child, signal);
    }
  }
  return killDirectChild(child, signal);
}

function killDirectChild(child: ChildProcess, signal: NodeJS.Signals): boolean {
  try {
    child.kill(signal);
    return true;
  } catch {
    return false;
  }
}

function closeChildStdin(child: ChildProcess): void {
  try {
    child.stdin?.destroy();
  } catch {
    return;
  }
}

async function stopChild(child: ChildProcess | null | undefined): Promise<void> {
  if (child?.exitCode !== null || child.signalCode !== null) return;
  closeChildStdin(child);
  if (!signalChildTree(child, "SIGTERM")) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signalChildTree(child, "SIGKILL");
      resolve();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function resolveGitBin(): string | null {
  try {
    const resolved = execFileSync("/usr/bin/which", ["git"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return resolved || null;
  } catch {
    return fsSync.existsSync("/usr/bin/git") ? "/usr/bin/git" : null;
  }
}

async function writeSandboxBinStubs(binDir: string): Promise<void> {
  await fsp.mkdir(binDir, { recursive: true });
  const graphqlPayload = JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          number: 142,
          title: "Stream coalescer buckets",
          url: "https://github.com/acme/horizon/pull/142",
          state: "OPEN",
          isDraft: false,
          totalCommentsCount: 2,
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          reviewDecision: "APPROVED",
          isInMergeQueue: false,
          autoMergeRequest: null,
          headRefOid: "c32eb84",
          headRefName: "feat/stream-cache",
          baseRefName: "main",
          author: { login: "alex" },
          mergeCommit: null,
          commits: {
            nodes: [
              {
                commit: {
                  oid: "c32eb84",
                  statusCheckRollup: {
                    state: "SUCCESS",
                    contexts: {
                      totalCount: 6,
                      nodes: [
                        "typecheck",
                        "lint",
                        "unit-tests",
                        "a11y",
                        "build",
                        "bundle-budget",
                      ].map((name, idx) => ({
                        __typename: "CheckRun",
                        databaseId: 1000 + idx,
                        name,
                        status: "COMPLETED",
                        conclusion: "SUCCESS",
                        detailsUrl: `https://github.com/acme/horizon/actions/runs/${1000 + idx}`,
                        title: name,
                        checkSuite: null,
                      })),
                    },
                  },
                },
              },
            ],
          },
          reviews: { nodes: [] },
          comments: { nodes: [] },
          reviewThreads: { nodes: [] },
        },
      },
    },
  });
  const ghPath = path.join(binDir, "gh");
  const ghScript = [
    "#!/bin/sh",
    'case "$*" in',
    '  --version) echo "gh version 2.80.0" ;;',
    '  *" user") echo "{}" ;;',
    `  *graphql*) printf '%s\\n' '${graphqlPayload}' ;;`,
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n");
  await fsp.writeFile(ghPath, ghScript, { mode: 0o755 });

  for (const binName of SHADOWED_HARNESS_BINS) {
    await fsp.writeFile(path.join(binDir, binName), "#!/bin/sh\nexit 127\n", { mode: 0o755 });
  }

  await fsp.symlink(process.execPath, path.join(binDir, "node"));

  const gitBin = resolveGitBin();
  if (gitBin && path.dirname(gitBin) !== "/usr/bin" && path.dirname(gitBin) !== "/bin") {
    await fsp.symlink(gitBin, path.join(binDir, "git")).catch(() => undefined);
  }
}

function buildSandboxPath(binDir: string): string {
  return [binDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter);
}

async function spawnDaemonHost(
  rootDir: string,
  hostEnv: Record<string, string>,
  config: HostSeedConfig,
  registerRenHome: (renHome: string) => void,
  registerChild: (child: ChildProcess, kind: "daemon" | "web") => void,
  maxLifetimeMs: number | null,
  signal?: AbortSignal,
): Promise<SpawnedDaemonHost> {
  signal?.throwIfAborted();
  const hostRoot = path.join(rootDir, `host-${config.name}`);
  const stateDir = path.join(hostRoot, "state");
  const renHome = path.join(stateDir, "daemon");
  const homeDir = path.join(hostRoot, "home");
  const xdgStateHome = path.join(hostRoot, "xdg-state");
  registerRenHome(renHome);
  await fsp.mkdir(hostRoot, { recursive: true });
  await fsp.mkdir(homeDir, { recursive: true });
  await fsp.mkdir(xdgStateHome, { recursive: true });
  signal?.throwIfAborted();

  const specPath = path.join(hostRoot, "seed-spec.json");
  await fsp.writeFile(
    specPath,
    JSON.stringify({ hostRoot, stateDir, renHome, homeDir, config }),
    "utf8",
  );
  signal?.throwIfAborted();

  const env = buildIsolatedEnv(process.env, {
    HOME: homeDir,
    XDG_STATE_HOME: xdgStateHome,
    REN_STATE_DIR: stateDir,
    REN_DAEMON_HOME: renHome,
    ...(maxLifetimeMs !== null ? { REN_SANDBOX_MAX_LIFETIME_MS: String(maxLifetimeMs) } : {}),
    ...hostEnv,
  });

  const child = spawn(process.execPath, [DAEMON_HOST_SCRIPT, specPath], {
    cwd: REPO_ROOT,
    env,
    detached: DETACH_PROCESS_GROUP,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.on("error", () => undefined);
  registerChild(child, "daemon");

  let stdoutBuf = "";
  let stderrBuf = "";

  const ready = await new Promise<Omit<SpawnedDaemonHost, "child" | "homeDir" | "xdgStateHome">>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out starting sandbox daemon "${config.name}":\n${stderrBuf}`));
      }, 25_000);

      const onAbort = () => {
        cleanupListeners();
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new Error(`Aborted starting sandbox daemon "${config.name}"`),
        );
      };

      const cleanupListeners = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        child.stdout.off("data", onStdout);
        child.stderr.off("data", onStderr);
        child.off("exit", onExit);
        child.off("error", onError);
      };

      const onStderr = (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
      };

      const parseStringMap = (value: unknown): Record<string, string> | null => {
        if (!isRecord(value)) return null;
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(value)) {
          if (typeof v !== "string") return null;
          out[k] = v;
        }
        return out;
      };

      const onStdout = (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        const nl = stdoutBuf.indexOf("\n");
        if (nl === -1) return;
        const line = stdoutBuf.slice(0, nl).trim();
        if (!line) return;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed) && parsed.type === "ready") {
            const threads = parseStringMap(parsed.threads);
            const workspaces = parseStringMap(parsed.workspaces);
            if (
              typeof parsed.port !== "number" ||
              typeof parsed.serverId !== "string" ||
              typeof parsed.daemonUrl !== "string" ||
              typeof parsed.stateDir !== "string" ||
              !threads ||
              !workspaces
            ) {
              throw new Error("missing required ready payload fields");
            }
            cleanupListeners();
            resolve({
              port: parsed.port,
              serverId: parsed.serverId,
              daemonUrl: parsed.daemonUrl,
              stateDir: parsed.stateDir,
              threads,
              workspaces,
            });
          }
        } catch (error) {
          cleanupListeners();
          reject(
            new Error(`Invalid ready payload from "${config.name}": ${line} (${String(error)})`),
          );
        }
      };

      const onExit = (code: number | null, signalCode: NodeJS.Signals | null) => {
        cleanupListeners();
        reject(
          new Error(
            `Sandbox daemon "${config.name}" exited early (code=${code}, signal=${signalCode}):\n${stderrBuf}`,
          ),
        );
      };

      const onError = (error: Error) => {
        cleanupListeners();
        reject(error);
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", onStdout);
      child.stderr.on("data", onStderr);
      child.on("exit", onExit);
      child.on("error", onError);
    },
  ).catch(async (error: unknown) => {
    await stopChild(child);
    throw error;
  });

  return { child, homeDir, xdgStateHome, ...ready };
}

async function linkPeers(
  primaryDaemonUrl: string,
  peers: ReadonlyArray<{ label: string; connection: string; expectOnline: boolean }>,
): Promise<void> {
  if (!peers.length) return;
  const client = new DaemonClient({
    url: `${primaryDaemonUrl}/ws`,
    clientId: "sandbox-host-linker",
    reconnect: { enabled: false },
  });
  await client.connect();
  const ren = createRenApi(client);
  try {
    for (const peer of peers) {
      await ren.hosts.add({ connection: peer.connection, label: peer.label });
    }
    const onlineLabels = new Set(peers.filter((p) => p.expectOnline).map((p) => p.label));
    if (onlineLabels.size > 0) {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const dir = await ren.hosts.list();
        const ready = [...onlineLabels].every((label) =>
          dir.hosts.some((h) => h.label === label && h.status === "online"),
        );
        if (ready) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(
        `Timed out waiting for peer hosts (${[...onlineLabels].join(", ")}) to come online`,
      );
    }
  } finally {
    await ren.dispose();
    await client.close();
  }
}

async function startWebServer(options: {
  built: boolean;
  host: string;
  port: number;
  stateDir: string;
  homeDir: string;
  xdgStateHome: string;
  daemonUrl: string;
  hostEnv: Record<string, string>;
  serverMode?: SandboxServerMode;
  releaseReservation?: () => Promise<void>;
  registerChild: (child: ChildProcess, kind: "daemon" | "web") => void;
  signal?: AbortSignal;
}): Promise<{ child: ChildProcess; url: string }> {
  const {
    built,
    host,
    port,
    stateDir,
    homeDir,
    xdgStateHome,
    daemonUrl,
    hostEnv,
    serverMode,
    releaseReservation,
    registerChild,
    signal,
  } = options;
  signal?.throwIfAborted();
  if (releaseReservation) {
    await releaseReservation();
  } else {
    await assertPortFree(host, port);
  }
  signal?.throwIfAborted();

  const env = buildIsolatedEnv(process.env, {
    HOME: homeDir,
    XDG_STATE_HOME: xdgStateHome,
    REN_STATE_DIR: stateDir,
    REN_DAEMON_URL: daemonUrl,
    REN_SANDBOX_VITE_CACHE: path.join(stateDir, "vite"),
    ...(serverMode && { REN_SERVER_MODE: serverMode, REN_DEV_SERVER_MODE: serverMode }),
    ...hostEnv,
  });

  let child: ChildProcess;
  if (built) {
    const distDir = path.join(REPO_ROOT, "dist");
    if (!fsSync.existsSync(path.join(distDir, "index.html"))) {
      throw new Error("qa-sandbox --built requires dist/index.html; run `pnpm run build` first");
    }
    child = spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, "server/index.ts"),
        "--host",
        host,
        "--port",
        String(port),
        "--appDir",
        distDir,
      ],
      { cwd: REPO_ROOT, env, detached: DETACH_PROCESS_GROUP, stdio: ["ignore", "pipe", "pipe"] },
    );
  } else {
    const viteBin = path.join(REPO_ROOT, "node_modules/.bin/vite");
    child = spawn(viteBin, ["--host", host, "--port", String(port), "--strictPort"], {
      cwd: REPO_ROOT,
      env,
      detached: DETACH_PROCESS_GROUP,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  registerChild(child, "web");

  let stderrBuf = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });

  const url = `http://${host}:${port}`;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      waitSandboxWebReady(url, child, 25_000),
      new Promise<never>((_, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signalCode) => {
          reject(
            new Error(
              `Sandbox web server exited early (code=${code}, signal=${signalCode}):\n${stderrBuf}`,
            ),
          );
        });
        if (signal) {
          onAbort = () => {
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new Error("Aborted starting sandbox web server"),
            );
          };
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener("abort", onAbort, { once: true });
          }
        }
      }),
    ]);
  } catch (error) {
    await stopChild(child);
    throw error;
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }

  return { child, url };
}

export async function startSandbox(
  options: StartSandboxOptions,
  signal?: AbortSignal,
): Promise<RunningSandbox> {
  const host = options.host ?? "127.0.0.1";
  const built = options.built ?? false;
  const withWebServer = options.webServer ?? true;
  const maxLifetimeMs = resolveSandboxMaxLifetimeMs(options.maxLifetimeMs);
  const exitOnMaxLifetime = options.exitOnMaxLifetime ?? !process.env.VITEST;
  const { state, serverMode, tailscale = "missing" } = options;
  if (state && options.preset !== "empty") {
    throw new Error("qa-sandbox: --state requires --preset empty");
  }
  if (withWebServer && options.port !== undefined) {
    assertAllowedSandboxPort(options.port);
    await assertPortFree(host, options.port);
  }
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), `ren-qa-sandbox-${options.preset}-`));
  const binDir = path.join(rootDir, "bin");
  const guardian = spawnSandboxGuardian(rootDir);
  const children = new Set<ChildProcess>();
  const daemonChildren = new Set<ChildProcess>();
  const renHomes = new Set<string>();
  const pendingStarts = new Set<Promise<unknown>>();
  const startupController = new AbortController();
  const combinedSignal = signal
    ? AbortSignal.any([signal, startupController.signal])
    : startupController.signal;
  let webPortReservation: ReservedPort | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let cleanupPromise: Promise<void> | null = null;
  let shuttingDown = false;
  let startupSettled = false;

  const registerRenHome = (renHome: string) => {
    renHomes.add(renHome);
    guardian.send({ type: "renHome", renHome });
  };

  const registerChild = (child: ChildProcess, kind: "daemon" | "web") => {
    if (shuttingDown) {
      void stopChild(child);
      throw new Error("qa-sandbox: sandbox is shutting down");
    }
    children.add(child);
    if (kind === "daemon") daemonChildren.add(child);
    if (typeof child.pid === "number" && child.pid > 0) {
      guardian.send({
        type: "child",
        pid: child.pid,
        detached: DETACH_PROCESS_GROUP,
        kind,
      });
    }
  };

  const trackStart = <T>(promise: Promise<T>): Promise<T> => {
    pendingStarts.add(promise);
    return promise.finally(() => {
      pendingStarts.delete(promise);
    });
  };

  const releaseToGuardian = () => {
    for (const daemonChild of daemonChildren) {
      closeChildStdin(daemonChild);
    }
    guardian.release();
  };

  let unregisterActive = () => {};
  const cleanup = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    shuttingDown = true;
    if (!startupSettled && !startupController.signal.aborted) {
      startupController.abort(new Error("qa-sandbox: teardown requested"));
    }
    cleanupPromise = (async () => {
      if (watchdogTimer) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
      await webPortReservation?.release();
      await Promise.allSettled(pendingStarts);
      const toStop = [...children].reverse();
      children.clear();
      daemonChildren.clear();
      for (const child of toStop) {
        await stopChild(child);
      }
      for (const renHome of renHomes) {
        await reapTerminalWorkers({ renHome, gracefulMs: 500, confirmMs: 1500 }).catch(
          () => undefined,
        );
      }
      await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
      guardian.disarm();
      unregisterActive();
    })();
    return cleanupPromise;
  };
  unregisterActive = registerActiveSandbox({ cleanup, releaseToGuardian });

  if (maxLifetimeMs !== null) {
    watchdogTimer = setTimeout(
      () => {
        process.stderr.write(
          `qa-sandbox: max lifetime (${maxLifetimeMs}ms) exceeded; tearing down sandbox\n`,
        );
        const runExpiry = async () => {
          if (options.onMaxLifetime) {
            await Promise.resolve(options.onMaxLifetime()).catch(() => undefined);
          }
          await cleanup();
        };
        const done = runExpiry();
        if (exitOnMaxLifetime) {
          const forceExit = setTimeout(() => {
            process.exit(124);
          }, 10_000);
          forceExit.unref();
          void done.finally(() => {
            clearTimeout(forceExit);
            process.exit(124);
          });
        } else {
          void done;
        }
      },
      Math.min(maxLifetimeMs, 2_147_483_647),
    );
    watchdogTimer.unref();
  }

  try {
    await writeSandboxBinStubs(binDir);
    combinedSignal.throwIfAborted();
    let webPort: number | null = null;
    if (withWebServer) {
      if (options.port !== undefined) {
        webPort = options.port;
      } else {
        webPortReservation = await reserveFreePort(host);
        webPort = webPortReservation.port;
      }
    }
    const hostEnv = {
      PATH: buildSandboxPath(binDir),
      REN_SERVICE_URL: `http://${host}:${webPort ?? 1}`,
      ...(await writeHostStubs(binDir, tailscale)),
    };
    combinedSignal.throwIfAborted();
    const initialPlans = buildPresetHostPlans(options.preset, state !== undefined ? { state } : {});

    const peerPlan = initialPlans.peer;
    let peerDaemon: SpawnedDaemonHost | null = null;
    if (peerPlan) {
      peerDaemon = await trackStart(
        spawnDaemonHost(
          rootDir,
          hostEnv,
          peerPlan,
          registerRenHome,
          registerChild,
          maxLifetimeMs,
          combinedSignal,
        ),
      );
      combinedSignal.throwIfAborted();
    }

    const finalPlans = peerDaemon
      ? buildPresetHostPlans(options.preset, { peerServerId: peerDaemon.serverId })
      : initialPlans;

    const primaryDaemon = await trackStart(
      spawnDaemonHost(
        rootDir,
        hostEnv,
        finalPlans.primary,
        registerRenHome,
        registerChild,
        maxLifetimeMs,
        combinedSignal,
      ),
    );
    combinedSignal.throwIfAborted();

    const peerLinks: Array<{ label: string; connection: string; expectOnline: boolean }> = [];
    if (peerDaemon && peerPlan) {
      peerLinks.push({
        label: peerPlan.name,
        connection: `tcp://127.0.0.1:${peerDaemon.port}`,
        expectOnline: true,
      });
    }
    for (const offline of finalPlans.offlinePeers ?? []) {
      peerLinks.push({
        label: offline.label,
        connection: offline.connection,
        expectOnline: false,
      });
    }
    await linkPeers(primaryDaemon.daemonUrl, peerLinks);
    combinedSignal.throwIfAborted();

    const daemonDown = state === "daemon-down";
    if (daemonDown) await stopChild(primaryDaemon.child);
    const daemonUrl = daemonDown ? UNREACHABLE_DAEMON_URL : primaryDaemon.daemonUrl;

    let webUrl = "";
    if (webPort !== null) {
      const appDir = path.join(primaryDaemon.stateDir, "app");
      await fsp.mkdir(appDir, { recursive: true });
      await fsp.writeFile(path.join(appDir, "index.html"), "<!doctype html>");
      await seedHostStubs({
        binDir,
        homeDir: primaryDaemon.homeDir,
        port: webPort,
        tailscale,
        ...(serverMode !== undefined ? { serverMode } : {}),
      });
      combinedSignal.throwIfAborted();
      const web = await trackStart(
        startWebServer({
          built,
          host,
          port: webPort,
          stateDir: primaryDaemon.stateDir,
          homeDir: primaryDaemon.homeDir,
          xdgStateHome: primaryDaemon.xdgStateHome,
          daemonUrl,
          hostEnv,
          ...(serverMode !== undefined ? { serverMode } : {}),
          ...(webPortReservation ? { releaseReservation: webPortReservation.release } : {}),
          registerChild,
          signal: combinedSignal,
        }),
      );
      webUrl = web.url;
    }

    const threads: Record<string, string> = { ...primaryDaemon.threads };
    const workspaces: Record<string, string> = { ...primaryDaemon.workspaces };
    const hosts: Record<string, SandboxHostInfo> = {
      primary: {
        daemonUrl,
        serverId: primaryDaemon.serverId,
        label: "primary",
        status: daemonDown ? "offline" : "primary",
      },
    };

    if (peerDaemon && peerPlan) {
      for (const [alias, id] of Object.entries(peerDaemon.threads)) {
        threads[alias] = `${peerDaemon.serverId}:${id}`;
      }
      for (const [key, id] of Object.entries(peerDaemon.workspaces)) {
        workspaces[`${peerPlan.name}:${key}`] = `${peerDaemon.serverId}:${id}`;
      }
      hosts[peerPlan.name] = {
        daemonUrl: peerDaemon.daemonUrl,
        serverId: peerDaemon.serverId,
        label: peerPlan.name,
        status: "online",
      };
    }

    for (const offline of finalPlans.offlinePeers ?? []) {
      hosts[offline.alias] = {
        daemonUrl: offline.connection,
        serverId: null,
        label: offline.label,
        status: "offline",
      };
    }

    const manifest: SandboxManifest = {
      preset: options.preset,
      state: state ?? null,
      tailscale,
      serverMode: serverMode ?? (built ? "terminal" : "dev"),
      url: webUrl,
      daemonUrl,
      stateDir: primaryDaemon.stateDir,
      rootDir,
      threads,
      workspaces,
      hosts,
    };

    if (combinedSignal.aborted) {
      await cleanup();
      throw combinedSignal.reason instanceof Error
        ? combinedSignal.reason
        : new Error("qa-sandbox: aborted during startup");
    }
    startupSettled = true;
    return { manifest, close: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
