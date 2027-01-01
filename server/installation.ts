import { existsSync, readFileSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { writeJsonAtomic } from "./fsAtomic.ts";
import { field, readJsonFileSync } from "./json.ts";
import {
  checkOwner,
  ownerOf,
  CliError,
  DEFAULT_SERVICE_URL,
  parsePort,
  reachableHost,
  SERVICE_LABEL,
  stateDirOf,
  type Env,
  type CliContext,
  type Layout,
} from "./layout.ts";
import { serverUp } from "./probe.ts";

export const KEPT_ENV = ["PORT", "HOST", "REN_ALLOWED_HOSTS", "REN_NO_UPDATE_CHECK"] as const;
export const SERVICE_COMMANDS = ["install", "uninstall", "restart", "status"] as const;
export type ServiceCommand = (typeof SERVICE_COMMANDS)[number];

export const failService = (message: string): never => {
  throw new CliError(`service: ${message}`);
};

export function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function installedUrl(plist: string): string {
  let xml: string;
  try {
    xml = readFileSync(plist, "utf8");
  } catch {
    return DEFAULT_SERVICE_URL;
  }
  const value = (key: string) =>
    xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1]?.trim();
  const rawHost = value("HOST");
  const rawPort = value("PORT");
  const host = rawHost || "127.0.0.1";
  const portNum = parsePort(rawPort || "5173", { allowLeadingZeros: true });
  if (/[\s@/?#\\]/.test(host) || portNum === null) {
    return DEFAULT_SERVICE_URL;
  }
  const candidate = `http://${reachableHost(host)}:${portNum}`;
  try {
    const parsed = new URL(candidate);
    if (
      parsed.protocol !== "http:" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return DEFAULT_SERVICE_URL;
    }
    return candidate;
  } catch {
    return DEFAULT_SERVICE_URL;
  }
}

export function servicePaths(env: Env) {
  const stateDir = stateDirOf(env);
  const agents =
    env.REN_LAUNCH_AGENTS_DIR?.trim() || path.join(env.HOME?.trim() || "", "Library/LaunchAgents");
  const plist = path.join(agents, `${SERVICE_LABEL}.plist`);
  return {
    stateDir,
    plist,
    log: path.join(stateDir, "ren-app.log"),
    daemonHome: path.join(stateDir, "daemon"),
    get server() {
      return env.REN_SERVICE_URL?.trim() || installedUrl(plist);
    },
  };
}

export async function claimOwner(
  stateDir: string,
  layout: Layout,
  serviceUrl?: string,
): Promise<void> {
  const file = path.join(stateDir, "owner.json");
  const record = {
    ...ownerOf(layout),
    ...(serviceUrl && { serviceUrl }),
    version: layout.version,
    updatedAt: new Date().toISOString(),
  };
  await fsp.mkdir(stateDir, { recursive: true, mode: 0o700 });
  try {
    await fsp.writeFile(file, JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (field(error, "code") !== "EEXIST" || !checkOwner(stateDir, layout)) throw error;
    const owner = readJsonFileSync(file);
    if (
      field(owner, "version") !== layout.version ||
      (serviceUrl && field(owner, "serviceUrl") !== serviceUrl)
    )
      await writeJsonAtomic(file, record, 0o600);
  }
}

export function serviceRuns(paths: ReturnType<typeof servicePaths>, entry: string): boolean {
  if (!existsSync(paths.plist)) return false;
  const xml = readFileSync(paths.plist, "utf8");
  const state = xml.match(/<key>REN_STATE_DIR<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  return (
    (!state || state === xmlEscape(paths.stateDir)) &&
    xml.includes(`<string>${xmlEscape(entry)}</string>`)
  );
}

export function checkInstalledService(ctx: Pick<CliContext, "env" | "layout">) {
  const paths = servicePaths(ctx.env);
  checkOwner(paths.stateDir, ctx.layout);
  if (existsSync(paths.plist) && !serviceRuns(paths, ctx.layout.entry)) {
    const xml = readFileSync(paths.plist, "utf8");
    if (xml.includes("<key>ProgramArguments</key>"))
      throw new CliError(
        `${SERVICE_LABEL} runs another ren install (${paths.plist}); uninstall it from that install before switching.`,
      );
  }
}

export async function guardInstallation(
  ctx: Pick<CliContext, "layout" | "env" | "fetch">,
  local?: string,
): Promise<boolean> {
  const { layout, env } = ctx;
  const paths = servicePaths(env);
  const known = checkOwner(paths.stateDir, layout);
  const installed = serviceRuns(paths, layout.entry);
  if (!installed && existsSync(paths.plist)) {
    const xml = readFileSync(paths.plist, "utf8");
    if (xml.includes(`<string>${xmlEscape(paths.stateDir)}</string>`)) {
      const root = xml.match(/<key>WorkingDirectory<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
      throw new CliError(
        `${SERVICE_LABEL} runs another ren install (${root ?? paths.plist}); uninstall that service first or use another REN_STATE_DIR`,
      );
    }
  }
  if (local && (await serverUp(local, ctx.fetch))) return false;
  if (!local && !known && !installed && existsSync(paths.daemonHome)) {
    const port = parsePort(env.PORT?.trim(), { allowLeadingZeros: true });
    const server = port
      ? `http://${reachableHost(env.HOST?.trim() || "127.0.0.1")}:${port}`
      : paths.server;
    if (await serverUp(server, ctx.fetch)) {
      throw new CliError(
        `Another ren server is already running at ${server}. Stop it before claiming ${paths.stateDir} or set REN_STATE_DIR to a new directory.`,
      );
    }
  }
  await claimOwner(
    paths.stateDir,
    layout,
    layout.mode === "package" || (layout.mode === "managed" && env.REN_SERVER_MODE === "service")
      ? local
      : undefined,
  );
  return true;
}

export function upHint(layout: Layout): string {
  return layout.mode !== "checkout" ? "ren up" : "pnpm run up";
}

export function installHint(layout: Layout): string {
  return layout.mode !== "checkout" ? "ren service install" : "pnpm run service:install";
}
