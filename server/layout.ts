import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Env = Readonly<Record<string, string | undefined>>;

export const PACKAGE_NAME = "renhq";
export const SERVICE_LABEL = "dev.renhq.server";
export const DEFAULT_SERVICE_URL = "http://127.0.0.1:5173";
export const EX_TEMPFAIL = 75;
export const TIMED_OUT = 124;

const SELF = fileURLToPath(import.meta.url);
export const CLI_ENTRY =
  path.basename(SELF) === "layout.ts" ? path.join(path.dirname(SELF), "cli.ts") : SELF;

export interface Layout {
  mode: "package" | "checkout" | "managed";
  root: string;
  entry: string;
  version: string;
  daemon: readonly [string, ...string[]];
  daemonManifest: string;
  daemonStamp: string;
  appSource: string | null;
}

export function runtimeDirectory(env: Env, platform: NodeJS.Platform = process.platform): string {
  const home = env.HOME?.trim() || os.homedir();
  const data =
    platform === "darwin"
      ? path.join(home, "Library/Application Support/dev.renhq.ren")
      : path.join(env.XDG_DATA_HOME?.trim() || path.join(home, ".local/share"), "ren");
  const root = path.resolve(data, "runtimes");
  const state = path.resolve(stateDirOf(env));
  if (root === state || root.startsWith(state + path.sep))
    throw new CliError("Managed runtimes must be outside REN_STATE_DIR.");
  return root;
}

export function ownerOf(layout: Layout) {
  return {
    kind: layout.mode === "package" ? "npm" : layout.mode,
    root: canonicalPath(layout.mode === "managed" ? path.dirname(layout.root) : layout.root),
  };
}

export function checkOwner(stateDir: string, layout: Layout): boolean {
  const file = path.join(stateDir, "owner.json");
  if (!existsSync(file)) return false;
  const owner = readJsonFile(file);
  const kind = field(owner, "kind");
  const root = field(owner, "root");
  const expected = ownerOf(layout);
  if (kind !== expected.kind || root !== expected.root) {
    throw new CliError(
      `${stateDir} belongs to ${kind || "an unknown installation"} at ${root || file}. Use that install or set REN_STATE_DIR to a new directory. To switch, stop the old service and daemon, then move ${file} aside.`,
    );
  }
  return true;
}

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface CliContext extends Io {
  layout: Layout;
  env: Env;
  platform: NodeJS.Platform;
  uid: number;
  execPath: string;
  fetch?: typeof fetch;
}

export class CliError extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

export function tryRealpath(file: string): string | null {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

export function canonicalPath(file: string): string {
  return tryRealpath(file) ?? path.resolve(file);
}

export function formatHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

export function reachableHost(host: string): string {
  return host === "0.0.0.0" || host === "::" ? "127.0.0.1" : formatHost(host);
}

export function parsePort(
  raw: string | undefined,
  options: { allowZero?: boolean; allowLeadingZeros?: boolean } = {},
): number | null {
  if (typeof raw !== "string") return null;
  const pattern = options.allowLeadingZeros
    ? /^\d+$/
    : options.allowZero
      ? /^(?:0|[1-9]\d*)$/
      : /^[1-9]\d*$/;
  if (!pattern.test(raw)) return null;
  const port = Number(raw);
  const min = options.allowZero ? 0 : 1;
  return Number.isInteger(port) && port >= min && port <= 65535 ? port : null;
}

export function resolveStateDir(env: Env, home: string): string {
  const explicit = env.REN_STATE_DIR?.trim();
  if (explicit) return explicit;
  const xdg = env.XDG_STATE_HOME?.trim();
  return xdg ? `${xdg.replace(/\/+$/, "")}/ren` : `${home}/.local/state/ren`;
}

export function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function hasField(value: unknown, key: string): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, key)
  );
}

export function field(value: unknown, key: string): string {
  let current = value;
  for (const part of key.split(".")) {
    if (!hasField(current, part)) return "";
    current = current[part];
  }
  if (typeof current === "string") return current;
  return typeof current === "number" || typeof current === "boolean" ? String(current) : "";
}

export function readVersion(manifest: string): string {
  return field(readJsonFile(manifest), "version");
}

function readBuild(stamp: string): string {
  try {
    return (readFileSync(stamp, "utf8").split("\n", 1)[0] ?? "").trim();
  } catch {
    return "";
  }
}

export function release(version: string, build: string): string {
  return build ? `${version}+${build}` : version;
}

export function daemonRelease(layout: Layout): { version: string; build: string } {
  return { version: readVersion(layout.daemonManifest), build: readBuild(layout.daemonStamp) };
}

export function isDaemonOutdated(
  status: Pick<DaemonStatus, "version" | "build">,
  want: { version: string; build: string },
): boolean {
  return status.version !== want.version || (want.build !== "" && status.build !== want.build);
}

function packageRoot(dir: string): string {
  let current = dir;
  while (!existsSync(path.join(current, "package.json"))) {
    const parent = path.dirname(current);
    if (parent === current) throw new CliError(`ren: no package.json above ${dir}`);
    current = parent;
  }
  return current;
}

export function isPackageInstall(entry: string): boolean {
  try {
    const root = packageRoot(path.dirname(entry));
    return field(readJsonFile(path.join(root, "package.json")), "name") === PACKAGE_NAME;
  } catch {
    return false;
  }
}

export function resolveLayout(entry: string, env: Env): Layout {
  const root = packageRoot(path.dirname(entry));
  const manifest = readJsonFile(path.join(root, "package.json"));
  const version = field(manifest, "version");
  const override = env.REN_DAEMON_BIN?.trim();
  if (field(manifest, "name") === PACKAGE_NAME) {
    const daemonRoot = path.dirname(
      createRequire(path.join(root, "package.json")).resolve("@renhq/daemon/package.json"),
    );
    const internal = path.join(daemonRoot, "node_modules/@ren");
    const managed = field(manifest, "hostPlatform");
    if (managed && managed !== `${process.platform}-${process.arch}`)
      throw new CliError("Wrong host runtime platform.");
    return {
      mode: managed ? "managed" : "package",
      root,
      entry,
      version,
      daemon:
        override && !managed
          ? [override]
          : [
              managed ? path.join(root, "libexec/node") : process.execPath,
              "--disable-warning=DEP0040",
              path.join(daemonRoot, "bin/ren-daemon.mjs"),
            ],
      daemonManifest: path.join(internal, "cli/package.json"),
      daemonStamp: path.join(internal, "server/dist/.ren-build"),
      appSource: path.join(root, "dist"),
    };
  }
  const packages = path.join(root, "packages/daemon/packages");
  return {
    mode: "checkout",
    root,
    entry,
    version,
    daemon: [override || path.join(root, "node_modules/.bin/ren-daemon")],
    daemonManifest: path.join(packages, "cli/package.json"),
    daemonStamp: path.join(packages, "server/dist/.ren-build"),
    appSource: null,
  };
}

export function stateDirOf(env: Env): string {
  return resolveStateDir(env, env.HOME?.trim() || os.homedir());
}

export function bin(env: Env, name: string, fallback: string): string {
  return env[name]?.trim() || fallback;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(
  command: readonly string[],
  options: {
    env?: Env;
    cwd?: string;
    inherit?: boolean;
    echoStderr?: boolean;
    timeoutMs?: number;
    stopWhen?: (output: string) => boolean;
  } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const [file, ...args] = command;
    if (!file) {
      resolve({ code: 127, stdout: "", stderr: "missing command" });
      return;
    }
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        code: 127,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    let phase: "running" | "stopping" | "done" = "running";
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (code: number) => {
      if (phase === "done") return;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ code: phase === "stopping" ? TIMED_OUT : code, stdout, stderr });
      phase = "done";
    };
    const stop = () => {
      if (phase !== "running") return;
      phase = "stopping";
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (child.kill()) killTimer = setTimeout(() => child.kill("SIGKILL"), 250);
    };
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(stop, options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (options.stopWhen?.(stdout)) stop();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (options.echoStderr) process.stderr.write(chunk);
      if (options.stopWhen?.(stderr)) stop();
    });
    child.once("error", (error) => {
      stderr ||= error.message;
      finish(127);
    });
    child.once("close", (code, signal) => finish(code ?? (signal ? 128 : 1)));
  });
}

export interface DaemonStatus {
  state: string;
  version: string;
  build: string;
  listen: string;
  stderr: string;
}

export async function daemonStatus(
  layout: Layout,
  env: Env,
  home: string,
  timeoutMs?: number,
): Promise<DaemonStatus> {
  const result = await run([...layout.daemon, "daemon", "status", "--json", "--home", home], {
    env,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = {};
  }
  return {
    state: field(parsed, "localDaemon"),
    version: field(parsed, "daemonVersion"),
    build: field(parsed, "renBuild"),
    listen: field(parsed, "listen"),
    stderr: result.stderr,
  };
}

export function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function seconds(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  const value = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

interface ProbeResult {
  status: number;
  contentType: string;
  body: string;
}

function isBadPortError(err: unknown): boolean {
  return err instanceof Error && err.cause instanceof Error && err.cause.message === "bad port";
}

function httpProbe(url: string, accept: string, readBody: boolean): Promise<ProbeResult | null> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      resolve(null);
      return;
    }
    const transport =
      parsed.protocol === "https:" ? https : parsed.protocol === "http:" ? http : null;
    if (!transport) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (result: ProbeResult | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = transport.request(
      parsed,
      { method: "GET", headers: { Accept: accept }, signal: AbortSignal.timeout(2000) },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = res.headers["content-type"] ?? "";
        if (!readBody) {
          res.resume();
          finish({ status, contentType, body: "" });
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          finish({ status, contentType, body: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", () => finish(null));
      },
    );
    req.on("error", () => finish(null));
    req.end();
  });
}

export async function probe(
  url: string,
  accept: string,
  options: { readBody?: boolean; fetcher?: typeof fetch | undefined } = {},
): Promise<ProbeResult | null> {
  const fetcher = options.fetcher ?? fetch;
  const readBody = options.readBody ?? true;
  try {
    const res = await fetcher(url, {
      headers: { Accept: accept },
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    const contentType = res.headers.get("content-type") ?? "";
    if (!readBody) {
      await res.body?.cancel();
      return { status: res.status, contentType, body: "" };
    }
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return { status: res.status, contentType, body: await res.text() };
  } catch (err) {
    if (options.fetcher === undefined && isBadPortError(err)) {
      return httpProbe(url, accept, readBody);
    }
    return null;
  }
}
