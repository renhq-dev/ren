import { existsSync, unwatchFile, watchFile } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ServerMode } from "../src/lib/platform/devServer.ts";
import { parseDaemonTarget, resolveServerMode } from "./devServer.ts";
import { copyAtomic, writeAtomic } from "./fsAtomic.ts";
import { createRenServer } from "./index.ts";
import { isInsideDir } from "./localMediaRoutes.ts";
import {
  bin,
  CliError,
  daemonRelease,
  field,
  formatHost,
  isDaemonOutdated,
  parsePort,
  reachableHost,
  readJsonFile,
  readVersion,
  release,
  run,
  seconds,
  stateDirOf,
  type DaemonStatus,
  type Env,
  type Io,
  type Layout,
} from "./layout.ts";
import { inspectTailscale } from "./remoteAccess.ts";
import {
  ensureDaemonHomeConfig,
  installHint,
  parseDaemonPort,
  serverUp,
  settleDaemonStatus,
  upHint,
} from "./service.ts";

const ASSET_GRACE_MS = 24 * 60 * 60 * 1000;
const CURRENT_ASSETS = ".deploy-current-assets";

interface ServeOptions {
  daemonUrl: string;
  port: number;
  host: string;
  appDir: string;
  stateDir: string;
  serverMode: Exclude<ServerMode, "dev">;
}

interface UpContext extends Io {
  layout: Layout;
  env: Env;
  platform: NodeJS.Platform;
  serve: (options: ServeOptions) => Promise<() => Promise<void>>;
  fetch?: typeof fetch;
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
  const bundleId = (dir: string) =>
    field(readJsonFile(path.join(dir, "manifest.json")), "bundleId");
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
    .catch((err) => {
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
    case "":
      return "unreachable";
    default:
      return status.state;
  }
}

export async function runUp(ctx: UpContext): Promise<(() => Promise<void>) | null> {
  const { layout, out } = ctx;
  const stateDir = stateDirOf(ctx.env);
  const env: Env = { ...ctx.env, REN_STATE_DIR: stateDir };
  const daemonHome = path.join(stateDir, "daemon");
  const app = path.join(stateDir, "app");
  const rawPort = env.PORT?.trim() ?? "";
  const parsedPort = rawPort ? parsePort(rawPort, { allowLeadingZeros: true }) : 5173;
  if (parsedPort === null) return fail(`PORT must be a port number, not ${rawPort}`);
  const port = parsedPort;
  const host = env.HOST?.trim() || "127.0.0.1";
  const readySeconds = seconds(env, "UP_READY_SECONDS", 30);
  const pnpm = bin(env, "PNPM_BIN", "pnpm");
  const daemon = (...args: string[]) =>
    run([...layout.daemon, "daemon", ...args, "--home", daemonHome], { env, inherit: true });

  if (layout.mode === "checkout") {
    if (!existsSync(layout.daemon[0])) fail("run pnpm install first");
    if (
      (await run([pnpm, "run", "build:daemon"], { env, cwd: layout.root, inherit: true })).code !==
      0
    ) {
      fail("pnpm run build:daemon failed");
    }
  }

  const wantedRaw = env.REN_DAEMON_PORT?.trim() ?? "";
  const wantedPort = wantedRaw ? parseDaemonPort(wantedRaw, "up") : null;
  const configFile = path.join(daemonHome, "config.json");
  const created = await ensureDaemonHomeConfig(ctx, env, daemonHome, "up", wantedPort);
  if (!created && wantedPort !== null) {
    const configured = field(readJsonFile(configFile), "daemon.listen");
    const first = (configured.split(",")[0] ?? "").trim();
    if (first.slice(first.lastIndexOf(":") + 1) !== String(wantedPort)) {
      fail(
        `ren server in ${daemonHome} listens on ${configured || "the default address"}, not port ${wantedPort}; unset REN_DAEMON_PORT, or set REN_STATE_DIR to a new directory`,
      );
    }
  }
  if (readJsonFile(configFile) === null) fail(`couldn't read ${configFile}`);

  const want = daemonRelease(layout);
  const unready = (status: DaemonStatus): never => {
    if (status.stderr.trim()) ctx.err(status.stderr.trimEnd());
    return fail(`ren server in ${daemonHome} is ${describe(status)}; see ${daemonHome}/daemon.log`);
  };
  const settle = () =>
    settleDaemonStatus(layout, env, daemonHome, readySeconds, { requireVersion: true });

  let status = await settle();
  if (status.state !== "stopped" && (status.state !== "running" || !status.version))
    unready(status);
  if (status.state === "running" && isDaemonOutdated(status, want)) {
    out(
      `up: upgrading ren server from ${release(status.version, status.build)} to ${release(want.version, want.build)}`,
    );
    await daemon("stop", "--keep-terminals");
  }
  await daemon("start");

  status = await settle();
  if (status.state !== "running" || !status.version) unready(status);
  if (isDaemonOutdated(status, want)) {
    fail(
      `ren server in ${daemonHome} runs ${release(status.version, status.build)}, but ren needs ${release(want.version, want.build)}`,
    );
  }

  const listen = (status.listen.split(",")[0] ?? "").trim();
  if (!listen) fail(`ren server in ${daemonHome} publishes no listen address`);
  const needsHostPort = (): never =>
    fail(`ren server in ${daemonHome} listens on ${listen}, and ren needs host:port`);
  if (listen.startsWith("/") || listen.startsWith("unix:") || listen.endsWith(".sock"))
    needsHostPort();
  const colon = listen.lastIndexOf(":");
  let daemonHost = colon > 0 ? listen.slice(0, colon) : "";
  const parsedDaemonPort = colon > 0 ? parsePort(listen.slice(colon + 1)) : null;
  if (!daemonHost || parsedDaemonPort === null) return needsHostPort();
  const daemonPort = parsedDaemonPort;
  if (wantedPort !== null && daemonPort !== wantedPort) {
    fail(
      `ren server in ${daemonHome} still listens on ${listen}, not port ${wantedPort}; stop it with ren daemon stop, then run up again`,
    );
  }
  if (daemonPort === 6767) {
    fail(
      `ren server in ${daemonHome} listens on 6767, which is reserved; set daemon.listen in ${configFile} to another port`,
    );
  }
  if (daemonHost === "0.0.0.0") daemonHost = "127.0.0.1";
  if (daemonHost === "[::]") daemonHost = "[::1]";
  try {
    parseDaemonTarget(`ws://${daemonHost}:${daemonPort}`);
  } catch {
    needsHostPort();
  }

  if (layout.appSource) {
    if (await syncApp(layout.appSource, app, stateDir))
      out(`up: published renhq ${layout.version} into ${app}`);
  } else if (!existsSync(path.join(app, "index.html"))) {
    out(`up: building ren into ${app}`);
    if ((await run([pnpm, "run", "build"], { env, cwd: layout.root, inherit: true })).code !== 0)
      fail("pnpm run build failed");
    await syncApp(path.join(layout.root, "dist"), app, stateDir);
  }

  const tailscale = await inspectTailscale(env, port, ctx.platform);
  const access = tailscale?.access;
  const tailnet = access?.state === "active" ? (access.url ?? "") : "";
  const local = `http://${reachableHost(host)}:${port}`;
  const serverMode = resolveServerMode(env);
  if (serverMode !== "service" && (await serverUp(local, ctx.fetch))) {
    out(`up: ren is already running at ${local}${tailnet ? ` and ${tailnet}` : ""}`);
    return null;
  }

  const darwin = ctx.platform === "darwin";
  let stop: () => Promise<void>;
  try {
    stop = await ctx.serve({
      daemonUrl: `ws://${daemonHost}:${daemonPort}`,
      port,
      host,
      appDir: app,
      stateDir,
      serverMode,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    const retry = `PORT=${port < 65535 ? port + 1 : port - 1}`;
    const up = `${retry} ${upHint(layout)}`;
    return fail(
      darwin
        ? `port ${port} is already in use; stop the other program, or try ${up} or ${retry} ${installHint(layout)} (ren.app only connects to port 5173)`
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
