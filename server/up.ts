import { existsSync, unwatchFile, watchFile } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ServerMode } from "../src/lib/platform/devServer.ts";
import { parseDaemonTarget, resolveServerMode } from "./httpUtils.ts";
import { copyAtomic, isInsideDir, writeAtomic } from "./fsAtomic.ts";
import { HOST_UPDATE_FENCE } from "../packages/daemon/packages/protocol/src/ren/host-update.ts";
import { recordActivationFailure, type HostUpdate } from "./hostUpdate.ts";
import { createRenServer } from "./index.ts";
import { bin, run, seconds } from "./process.ts";
import {
  CliError,
  daemonRelease,
  formatHost,
  parsePort,
  reachableHost,
  readVersion,
  release,
  stateDirOf,
  type Env,
  type Io,
  type CliContext,
} from "./layout.ts";
import { field, readJsonFileSync } from "./json.ts";
import { bundleId } from "./probe.ts";
import { inspectTailscale } from "./remoteAccess.ts";
import {
  ensureDaemonHomeConfig,
  isDaemonOutdated,
  parseDaemonPort,
  scrubScopedDaemonEnv,
  settleDaemonStatus,
  type DaemonStatus,
} from "./daemonControl.ts";
import { guardInstallation, installHint, upHint } from "./installation.ts";

const ASSET_GRACE_MS = 24 * 60 * 60 * 1000;
const CURRENT_ASSETS = ".deploy-current-assets";

interface ServeOptions {
  hostUpdate?: HostUpdate;
  managed: boolean;
  env?: Env;
  daemonUrl: string;
  port: number;
  host: string;
  appDir: string;
  stateDir: string;
  serverMode: Exclude<ServerMode, "dev">;
}

interface UpContext extends Omit<CliContext, "uid" | "execPath"> {
  serve: (options: ServeOptions) => Promise<() => Promise<void>>;
}

const fail = (message: string): never => {
  throw new CliError(`up: ${message}`);
};

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

async function listFiles(dir: string, options?: { allowMissing?: boolean }): Promise<string[]> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { recursive: true, withFileTypes: true });
  } catch (err) {
    if (options?.allowMissing && isEnoent(err)) return [];
    throw err;
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

export async function syncApp(
  source: string,
  app: string,
  stateDir: string,
  now = Date.now(),
): Promise<boolean> {
  const incomingId = bundleId(source);
  if (!incomingId) fail(`${source} has no manifest.json; reinstall renhq`);
  if (existsSync(path.join(app, "index.html")) && bundleId(app) === incomingId) return false;

  const assets = path.join(app, "assets");
  const resolvedAssets = path.resolve(assets);
  const currentFile = path.join(stateDir, CURRENT_ASSETS);
  const recorded = await fsp.readFile(currentFile, "utf8").then(
    (text) =>
      text
        .split(/\r?\n/)
        .filter(
          (rel) => Boolean(rel) && isInsideDir(path.resolve(resolvedAssets, rel), resolvedAssets),
        ),
    () => null,
  );
  const outgoing = new Set(recorded ?? (await listFiles(assets, { allowMissing: true })));
  const incoming = new Set(await listFiles(path.join(source, "assets"), { allowMissing: true }));

  const last = ["index.html", "manifest.json"];
  const first = (await listFiles(source)).filter((rel) => !last.includes(rel));
  for (const rel of [...first, ...last]) {
    await copyAtomic(path.join(source, rel), path.join(app, rel));
  }

  const stamp = new Date(now);
  for (const rel of outgoing) {
    if (!incoming.has(rel) && existsSync(path.join(assets, rel)))
      await fsp.utimes(path.join(assets, rel), stamp, stamp);
  }
  for (const rel of await listFiles(assets, { allowMissing: true })) {
    if (incoming.has(rel)) continue;
    const file = path.join(assets, rel);
    const stat = await fsp.stat(file);
    if (now - stat.mtimeMs > ASSET_GRACE_MS) await fsp.rm(file, { force: true });
  }
  const assetDirs = await fsp
    .readdir(assets, { recursive: true, withFileTypes: true })
    .catch((err: unknown) => {
      if (isEnoent(err)) return [];
      throw err;
    });
  const dirs = assetDirs
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort((a, b) => b.length - a.length);
  for (const dir of dirs) await fsp.rmdir(dir).catch(() => {});

  await writeAtomic(currentFile, [...incoming].map((rel) => `${rel}\n`).join(""));
  return true;
}

function describe(status: DaemonStatus): string {
  switch (status.state) {
    case "running":
      return "running but never reported its version";
    case "not_ready":
      return "still not ready";
    case "stopped":
      return "stopped";
    case "unreachable":
      return "unreachable";
  }
}

const firstAddress = (listen: string) => listen.split(",", 1)[0]?.trim() ?? "";

function publishedDaemonUrl(addresses: string, home: string, wantedPort: number | null): string {
  const listen = firstAddress(addresses);
  const server = `ren server in ${home}`;
  if (!listen) fail(`${server} publishes no listen address`);
  const invalid = () => fail(`${server} listens on ${listen}, and ren needs host:port`);
  const colon = listen.lastIndexOf(":");
  if (colon <= 0 || listen.startsWith("/") || listen.startsWith("unix:")) return invalid();
  const port = parsePort(listen.slice(colon + 1)) ?? invalid();
  if (wantedPort !== null && port !== wantedPort) {
    fail(
      `${server} still listens on ${listen}, not port ${wantedPort}; stop it with ren daemon stop, then run up again`,
    );
  }
  if (port === 6767) {
    fail(
      `${server} listens on 6767, which is reserved; set daemon.listen in ${path.join(home, "config.json")} to another port`,
    );
  }
  const host = listen.slice(0, colon);
  const local = host === "0.0.0.0" ? "127.0.0.1" : host === "[::]" ? "[::1]" : host;
  const url = `ws://${local}:${port}`;
  try {
    parseDaemonTarget(url);
    return url;
  } catch {
    return invalid();
  }
}

export async function runUp(ctx: UpContext): Promise<(() => Promise<void>) | null> {
  const { env, out } = ctx;
  const rawPort = env.PORT?.trim() || "5173";
  const port =
    parsePort(rawPort, { allowLeadingZeros: true }) ??
    fail(`PORT must be a port number, not ${rawPort}`);
  const host = env.HOST?.trim() || "127.0.0.1";
  const local = `http://${reachableHost(host)}:${port}`;
  const serverMode = resolveServerMode(env);
  if (!(await guardInstallation(ctx, local))) {
    if (serverMode === "service") fail(`port ${port} is already in use by ren at ${local}`);
    out(`up: ren is already running at ${local}`);
    return null;
  }
  const stateDir = stateDirOf(env);
  try {
    return await startOwnedHost(ctx, { stateDir, host, port, serverMode });
  } catch (error) {
    if (serverMode === "service" && ctx.layout.mode === "package")
      await recordActivationFailure(stateDir, error);
    throw error;
  }
}

async function startOwnedHost(
  ctx: UpContext,
  {
    stateDir,
    host,
    port,
    serverMode,
  }: Pick<ServeOptions, "stateDir" | "host" | "port" | "serverMode">,
): Promise<() => Promise<void>> {
  const { layout, out } = ctx;
  const env: Env = { ...scrubScopedDaemonEnv(ctx.env), REN_STATE_DIR: stateDir };
  const daemonHome = path.join(stateDir, "daemon");
  const app = path.join(stateDir, "app");
  const local = `http://${reachableHost(host)}:${port}`;
  const readySeconds = seconds(env, "UP_READY_SECONDS", 30);
  const pnpm = bin(env, "PNPM_BIN", "pnpm");
  const daemon = (...args: string[]) =>
    run([...layout.daemon, "daemon", ...args, "--home", daemonHome], { env, inherit: true });

  const build = async (task: "build" | "build:daemon") => {
    const result = await run([pnpm, "run", task], { env, cwd: layout.root, inherit: true });
    if (result.code !== 0) fail(`pnpm run ${task} failed`);
  };

  if (layout.mode === "checkout") {
    if (!existsSync(layout.daemon[0])) fail("run pnpm install first");
    await build("build:daemon");
  }

  const wantedRaw = env.REN_DAEMON_PORT?.trim();
  const wantedPort = wantedRaw ? parseDaemonPort(wantedRaw, "up") : null;
  const configFile = path.join(daemonHome, "config.json");
  const created = await ensureDaemonHomeConfig(ctx, env, daemonHome, "up", wantedPort);
  const config = readJsonFileSync(configFile);
  if (!created && wantedPort !== null) {
    const configured = field(config, "daemon.listen");
    const first = firstAddress(configured);
    if (first.slice(first.lastIndexOf(":") + 1) !== String(wantedPort)) {
      fail(
        `ren server in ${daemonHome} listens on ${configured || "the default address"}, not port ${wantedPort}; unset REN_DAEMON_PORT, or set REN_STATE_DIR to a new directory`,
      );
    }
  }
  if (config === null) fail(`couldn't read ${configFile}`);

  const want = daemonRelease(layout);
  const requireRunning = (status: DaemonStatus) => {
    if (status.state === "running" && status.version) return;
    if (status.stderr.trim()) ctx.err(status.stderr.trimEnd());
    fail(`ren server in ${daemonHome} is ${describe(status)}; see ${daemonHome}/daemon.log`);
  };
  const settle = () =>
    settleDaemonStatus(layout, env, daemonHome, readySeconds, { requireVersion: true });

  const before = await settle();
  if (before.state !== "stopped") {
    requireRunning(before);
    if (
      isDaemonOutdated(before, want) ||
      (layout.mode === "managed" && env.REN_HOST_TRIAL === "1")
    ) {
      out(
        `up: upgrading ren server from ${release(before.version, before.build)} to ${release(want.version, want.build)}`,
      );
      const stopped = await daemon("stop", "--keep-terminals");
      if (stopped.code !== 0 && layout.mode === "managed")
        fail("could not stop the previous managed daemon");
      if (stopped.code === 0 && layout.mode !== "managed")
        await fsp.rm(path.join(daemonHome, HOST_UPDATE_FENCE), { force: true });
    }
  }
  await daemon("start");

  const status = await settle();
  requireRunning(status);
  if (isDaemonOutdated(status, want)) {
    fail(
      `ren server in ${daemonHome} runs ${release(status.version, status.build)}, but ren needs ${release(want.version, want.build)}`,
    );
  }

  const daemonUrl = publishedDaemonUrl(status.listen, daemonHome, wantedPort);

  if (layout.appSource) {
    if (await syncApp(layout.appSource, app, stateDir))
      out(`up: published renhq ${layout.version} into ${app}`);
  } else if (!existsSync(path.join(app, "index.html"))) {
    out(`up: building ren into ${app}`);
    await build("build");
    await syncApp(path.join(layout.root, "dist"), app, stateDir);
  }

  const tailscale = await inspectTailscale(env, port, ctx.platform);
  const access = tailscale?.access;
  const tailnet = access?.state === "active" ? access.url : null;
  const darwin = ctx.platform === "darwin";
  let stop: () => Promise<void>;
  try {
    stop = await ctx.serve({
      daemonUrl,
      port,
      host,
      appDir: app,
      managed: layout.mode === "managed",
      ...(layout.mode === "managed" && { env }),
      stateDir,
      serverMode,
    });
  } catch (error) {
    if (field(error, "code") !== "EADDRINUSE") throw error;
    const retry = `PORT=${port < 65535 ? port + 1 : port - 1}`;
    const up = `${retry} ${upHint(layout)}`;
    return fail(
      darwin
        ? `port ${port} is already in use; stop the other program, or try ${up} or ${retry} ${installHint(layout)} (ren.app uses the LaunchAgent's configured port, default 5173)`
        : `port ${port} is already in use; stop the other program or try ${up}`,
    );
  }

  const tailscaleCli = tailscale?.cli?.shown ?? "tailscale";
  out("");
  out(`ren: ${local}`);
  if (tailnet) {
    out(`ren: ${tailnet}`);
  } else if (access?.state === "conflict") {
    const detail =
      access.exposure !== "none"
        ? `Tailscale already has a serve entry on port ${access.servePort} pointing to port ${port}`
        : `Tailscale already serves ${access.conflict ?? "another page"} on port ${access.servePort}`;
    out(`${detail}; inspect it with: ${tailscaleCli} serve status`);
  } else {
    out(
      `To reach ren from other devices, run: ${tailscaleCli} serve --bg --https=${port} http://127.0.0.1:${port}`,
    );
  }
  out("");
  out("Install ren as an app:");
  if (darwin)
    out("  macOS: in Chrome, choose Install ren…, or in Safari, choose File > Add to Dock…");
  out(
    "  iOS and iPadOS: open the Tailscale HTTPS URL in Safari, then choose Share > Add to Home Screen",
  );
  out("");
  return stop;
}

export async function serve(options: ServeOptions, io: Io): Promise<() => Promise<void>> {
  const { server, close } = createRenServer({
    ...(options.hostUpdate && { hostUpdate: options.hostUpdate }),
    ...(options.env && { env: options.env }),
    managed: options.managed,
    appDir: options.appDir,
    stateDir: options.stateDir,
    daemonUrl: options.daemonUrl,
    serverMode: options.serverMode,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port, options.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await close();
    throw error;
  }
  const address = server.address();
  const shownPort = typeof address === "object" && address ? address.port : options.port;
  io.out(
    `ren server listening on http://${formatHost(options.host)}:${shownPort} (${options.daemonUrl})`,
  );
  return close;
}

export function watchForUpgrade(
  manifest: string,
  running: string,
  onUpgrade: (version: string) => void,
  interval = 2000,
): () => void {
  const listener = () => {
    const next = readVersion(manifest);
    if (!next || next === running) return;
    unwatchFile(manifest, listener);
    onUpgrade(next);
  };
  watchFile(manifest, { interval }, listener);
  return () => unwatchFile(manifest, listener);
}
