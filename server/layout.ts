import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { field, readJsonFileSync } from "./json.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export const PACKAGE_NAME = "renhq";
export const SERVICE_LABEL = "dev.renhq.server";
export const DEFAULT_SERVICE_URL = "http://127.0.0.1:5173";
export const EX_TEMPFAIL = 75;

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
  const owner = readJsonFileSync(file);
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
  const resolved = path.resolve(file);
  let current = resolved;
  while (true) {
    const real = tryRealpath(current);
    if (real) return path.join(real, path.relative(current, resolved));
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    current = parent;
  }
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

export function readVersion(manifest: string): string {
  return field(readJsonFileSync(manifest), "version");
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
    return field(readJsonFileSync(path.join(root, "package.json")), "name") === PACKAGE_NAME;
  } catch {
    return false;
  }
}

export function resolveLayout(entry: string, env: Env): Layout {
  const root = packageRoot(path.dirname(entry));
  const manifest = readJsonFileSync(path.join(root, "package.json"));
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
