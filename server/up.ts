import { existsSync, unwatchFile, watchFile } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { resolveServerMode, type ServerMode } from "../src/lib/platform/devServer.ts";
import { createRenServer } from "./index.ts";
import {
  bin,
  CliError,
  daemonRelease,
  daemonStatus,
  field,
  readJsonFile,
  readVersion,
  release,
  run,
  seconds,
  sleep,
  stateDirOf,
  type DaemonStatus,
  type Env,
  type Io,
  type Layout,
} from "./layout.ts";
import { installHint, serverUp, upHint } from "./service.ts";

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

async function copyAtomic(from: string, to: string): Promise<void> {
  const temp = `${to}.${process.pid}.tmp`;
  await fsp.copyFile(from, temp);
  await fsp.rename(temp, to);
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
  const currentFile = path.join(stateDir, CURRENT_ASSETS);
  const recorded = await fsp.readFile(currentFile, "utf8").then(
    (text) => text.split("\n").filter(Boolean),
    () => null,
  );
  const outgoing = new Set(recorded ?? (await listFiles(assets, { allowMissing: true })));
  const incoming = new Set(await listFiles(path.join(source, "assets"), { allowMissing: true }));

  const last = ["index.html", "manifest.json"];
  const first = (await listFiles(source)).filter((rel) => !last.includes(rel));
  for (const rel of [...first, ...last]) {
    await fsp.mkdir(path.dirname(path.join(app, rel)), { recursive: true });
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

  await fsp.mkdir(stateDir, { recursive: true });
  const temp = `${currentFile}.${process.pid}.tmp`;
  await fsp.writeFile(temp, [...incoming].map((rel) => `${rel}\n`).join(""));
  await fsp.rename(temp, currentFile);
  return true;
}

function parsePort(raw: string): number {
  const trimmed = raw.trim();
  if (!/^[1-9][0-9]*$/.test(trimmed) || Number(trimmed) > 65535) {
    fail(`REN_DAEMON_PORT must be a port number, not ${trimmed}`);
  }
  if (trimmed === "6767") fail("REN_DAEMON_PORT can't be 6767, which is reserved");
  return Number(trimmed);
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
  const port = Number.parseInt(env.PORT?.trim() || "5173", 10);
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
  const wantedPort = wantedRaw ? parsePort(wantedRaw) : null;
  const configFile = path.join(daemonHome, "config.json");
  if (!existsSync(configFile)) {
    const listen = `127.0.0.1:${wantedPort ?? 6768}`;
    await fsp.mkdir(daemonHome, { recursive: true });
    const created = await run(
      [
        ...layout.daemon,
        "daemon",
        "config",
        "set",
        "daemon.listen",
        listen,
        "--string",
        "--home",
        daemonHome,
      ],
      {
        env,
      },
    );
    if (created.code !== 0)
      fail(`couldn't initialize ren server state in ${daemonHome}: ${created.stderr.trim()}`);
    out(`up: initialized ren server state in ${daemonHome} listening on ${listen}`);
  } else if (wantedPort !== null) {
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
  const outdated = (status: DaemonStatus) =>
    status.version !== want.version || (want.build !== "" && status.build !== want.build);
  const unready = (status: DaemonStatus): never => {
    if (status.stderr.trim()) ctx.err(status.stderr.trimEnd());
    return fail(`ren server in ${daemonHome} is ${describe(status)}; see ${daemonHome}/daemon.log`);
  };
  const settle = async () => {
    const deadline = Date.now() + readySeconds * 1000;
    let status = await daemonStatus(layout, env, daemonHome);
    while (status.state === "not_ready" || (status.state === "running" && !status.version)) {
      if (Date.now() >= deadline) break;
      await sleep(1000);
      status = await daemonStatus(layout, env, daemonHome);
    }
    return status;
  };

  let status = await settle();
  if (status.state !== "stopped" && (status.state !== "running" || !status.version))
    unready(status);
  if (status.state === "running" && outdated(status)) {
    out(
      `up: upgrading ren server from ${release(status.version, status.build)} to ${release(want.version, want.build)}`,
    );
    await daemon("stop", "--keep-terminals");
  }
  await daemon("start");

  status = await settle();
  if (status.state !== "running" || !status.version) unready(status);
  if (outdated(status)) {
    fail(
      `ren server in ${daemonHome} runs ${release(status.version, status.build)}, but ren needs ${release(want.version, want.build)}`,
    );
  }

  const listen = (status.listen.split(",")[0] ?? "").trim();
  if (!listen) fail(`ren server in ${daemonHome} publishes no listen address`);
  const needsHostPort = () =>
    fail(`ren server in ${daemonHome} listens on ${listen}, and ren needs host:port`);
  if (listen.startsWith("/") || listen.startsWith("unix:") || listen.endsWith(".sock"))
    needsHostPort();
  const colon = listen.lastIndexOf(":");
  let daemonHost = colon > 0 ? listen.slice(0, colon) : "";
  const daemonPortText = colon > 0 ? listen.slice(colon + 1) : "";
  if (!daemonHost || !/^[0-9]+$/.test(daemonPortText)) needsHostPort();
  const daemonPort = Number(daemonPortText);
  if (daemonPort < 1 || daemonPort > 65535) needsHostPort();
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

  if (layout.appSource) {
    if (await syncApp(layout.appSource, app, stateDir))
      out(`up: published renhq ${layout.version} into ${app}`);
  } else if (!existsSync(path.join(app, "index.html"))) {
    out(`up: building ren into ${app}`);
    if ((await run([pnpm, "run", "build"], { env, cwd: layout.root, inherit: true })).code !== 0)
      fail("pnpm run build failed");
    await syncApp(path.join(layout.root, "dist"), app, stateDir);
  }

  const shownHost =
    host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  const tailscale = await run([bin(env, "TAILSCALE_BIN", "tailscale"), "serve", "status"], { env });
  let tailnet = "";
  let url = "";
  for (const line of tailscale.code === 0 ? tailscale.stdout.split("\n") : []) {
    if (line.startsWith("https://")) url = line.split(/\s+/)[0] ?? "";
    if (line.trimEnd().endsWith(`proxy http://127.0.0.1:${port}`)) {
      tailnet = url;
      break;
    }
  }
  const local = `http://${shownHost}:${port}`;
  const serverMode = resolveServerMode(env);
  if (serverMode !== "service" && (await serverUp(env, local))) {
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

  out("");
  out(`ren: ${local}`);
  out(
    tailnet
      ? `ren: ${tailnet}`
      : `To reach ren from other devices, run: tailscale serve --bg --https=${port} http://127.0.0.1:${port}`,
  );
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
  const shownHost = options.host.includes(":") ? `[${options.host}]` : options.host;
  io.out(`ren server listening on http://${shownHost}:${shownPort} (${options.daemonUrl})`);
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
