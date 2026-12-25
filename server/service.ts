import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readRecord } from "../src/lib/records.ts";
import {
  bin,
  CliError,
  DEFAULT_SERVICE_URL,
  daemonStatus,
  probe,
  resolveLayout,
  run,
  seconds,
  SERVICE_LABEL,
  sleep,
  stateDirOf,
  xmlEscape,
  type Env,
  type Io,
  type Layout,
} from "./layout.ts";

interface ServiceContext extends Io {
  layout: Layout;
  env: Env;
  platform: NodeJS.Platform;
  uid: number;
  execPath: string;
}

const KEPT_ENV = ["PORT", "HOST", "REN_ALLOWED_HOSTS", "REN_NO_UPDATE_CHECK"] as const;
const SERVICE_COMMANDS = ["install", "uninstall", "restart", "status"] as const;
const SELF = fileURLToPath(import.meta.url);
const CLI_ENTRY =
  path.basename(SELF) === "service.ts" ? path.join(path.dirname(SELF), "cli.ts") : SELF;
const DETACHED_RESTART_SCRIPT = [
  'const { spawnSync } = require("node:child_process");',
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  "const { daemon, daemonHome, launchctl, target, log } = JSON.parse(process.argv[1]);",
  "const [file, ...base] = daemon;",
  "const note = (step, res) => {",
  "  try {",
  "    fs.mkdirSync(path.dirname(log), { recursive: true });",
  '    const detail = (res.error && res.error.message) || (res.stderr || "").trim() || `exit ${res.status ?? res.signal ?? "unknown"}`;',
  "    fs.appendFileSync(log, `[${new Date().toISOString()}] api/restart: ${step} failed: ${detail}\\n`);",
  "  } catch {}",
  "};",
  "const runStep = (step, cmd, args) => {",
  '  const res = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });',
  "  if (res.error || res.status !== 0) {",
  "    note(step, res);",
  "    process.exit(1);",
  "  }",
  "};",
  'runStep("daemon stop --keep-terminals", file, [...base, "daemon", "stop", "--keep-terminals", "--home", daemonHome]);',
  'runStep("daemon start", file, [...base, "daemon", "start", "--home", daemonHome]);',
  'runStep("launchctl kickstart", launchctl, ["kickstart", "-k", target]);',
].join("\n");

const fail = (message: string): never => {
  throw new CliError(`service: ${message}`);
};

export function stableNode(pathEnv: string, execPath: string): string {
  const real = (file: string) => {
    try {
      return realpathSync(file);
    } catch {
      return null;
    }
  };
  const target = real(execPath);
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "node");
    try {
      accessSync(candidate, constants.X_OK);
    } catch {
      continue;
    }
    return target !== null && real(candidate) === target ? candidate : execPath;
  }
  return execPath;
}

function installedUrl(plist: string): string {
  let xml: string;
  try {
    xml = readFileSync(plist, "utf8");
  } catch {
    return DEFAULT_SERVICE_URL;
  }
  const value = (key: string) =>
    xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
  const host = value("HOST") ?? "127.0.0.1";
  const reachable =
    host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  return `http://${reachable}:${value("PORT") ?? "5173"}`;
}

export function servicePaths(env: Env) {
  const stateDir = stateDirOf(env);
  const agents =
    env.REN_LAUNCH_AGENTS_DIR?.trim() || path.join(env.HOME?.trim() || "", "Library/LaunchAgents");
  const plist = path.join(agents, `${SERVICE_LABEL}.plist`);
  return {
    stateDir,
    plist,
    agents,
    log: path.join(stateDir, "ren-app.log"),
    daemonHome: path.join(stateDir, "daemon"),
    get server() {
      return env.REN_SERVICE_URL?.trim() || installedUrl(plist);
    },
  };
}

function plistArguments(ctx: Pick<ServiceContext, "layout" | "env" | "execPath">): string[] {
  return [stableNode(ctx.env.PATH ?? "", ctx.execPath), ctx.layout.entry, "up"];
}

function renderPlist(input: {
  args: readonly string[];
  root: string;
  env: Record<string, string>;
  log: string;
}): string {
  const entry = (key: string, value: string) =>
    `    <key>${key}</key>\n    <string>${xmlEscape(value)}</string>\n`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n',
    '<plist version="1.0">\n<dict>\n',
    `  <key>Label</key>\n  <string>${SERVICE_LABEL}</string>\n`,
    `  <key>ProgramArguments</key>\n  <array>\n${input.args.map((arg) => `    <string>${xmlEscape(arg)}</string>\n`).join("")}  </array>\n`,
    `  <key>WorkingDirectory</key>\n  <string>${xmlEscape(input.root)}</string>\n`,
    "  <key>RunAtLoad</key>\n  <true/>\n",
    "  <key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>\n",
    "  <key>EnvironmentVariables</key>\n  <dict>\n",
    ...Object.entries(input.env).map(([key, value]) => entry(key, value)),
    "  </dict>\n",
    `  <key>StandardOutPath</key>\n  <string>${xmlEscape(input.log)}</string>\n`,
    `  <key>StandardErrorPath</key>\n  <string>${xmlEscape(input.log)}</string>\n`,
    "</dict>\n</plist>\n",
  ].join("");
}

export async function serverUp(env: Env, server: string): Promise<boolean> {
  const daemon = await probe(env, `${server}/api/daemon`, "application/json");
  if (daemon === null) return false;
  try {
    const parsed: unknown = JSON.parse(daemon);
    const address = readRecord(parsed)?.address;
    if (typeof address !== "string" || address.length === 0) return false;
  } catch {
    return false;
  }
  const page = await probe(env, `${server}/`, "text/html", "%{http_code} %{content_type}");
  return page !== null && /^2[0-9][0-9] text\/html/.test(page.toLowerCase());
}

export async function waitFor(
  check: () => Promise<boolean>,
  timeoutSeconds: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (!(await check())) {
    if (Date.now() >= deadline) return false;
    await sleep(1000);
  }
  return true;
}

export function upHint(layout: Layout): string {
  return layout.mode === "package" ? "ren up" : "pnpm run up";
}

export function installHint(layout: Layout): string {
  return layout.mode === "package" ? "ren service install" : "pnpm run service:install";
}

function parseDaemonPort(raw: string, prefix: string): number {
  const trimmed = raw.trim();
  if (!/^[1-9][0-9]*$/.test(trimmed) || Number(trimmed) > 65535) {
    throw new CliError(`${prefix}: REN_DAEMON_PORT must be a port number, not ${trimmed}`);
  }
  if (trimmed === "6767") {
    throw new CliError(`${prefix}: REN_DAEMON_PORT can't be 6767, which is reserved`);
  }
  return Number(trimmed);
}

async function ensureDaemonHomeConfig(
  ctx: Pick<ServiceContext, "layout" | "out">,
  env: Env,
  daemonHome: string,
  prefix: string,
): Promise<void> {
  const configFile = path.join(daemonHome, "config.json");
  if (existsSync(configFile)) return;
  const wantedRaw = env.REN_DAEMON_PORT?.trim() ?? "";
  const port = wantedRaw ? parseDaemonPort(wantedRaw, prefix) : 6768;
  const listen = `127.0.0.1:${port}`;
  await fsp.mkdir(daemonHome, { recursive: true });
  const created = await run(
    [
      ...ctx.layout.daemon,
      "daemon",
      "config",
      "set",
      "daemon.listen",
      listen,
      "--string",
      "--home",
      daemonHome,
    ],
    { env },
  );
  if (created.code !== 0) {
    throw new CliError(
      `${prefix}: couldn't initialize ren server state in ${daemonHome}: ${created.stderr.trim()}`,
    );
  }
  ctx.out(`${prefix}: initialized ren server state in ${daemonHome} listening on ${listen}`);
}

async function settleDaemonStatus(
  layout: Layout,
  env: Env,
  daemonHome: string,
  readySeconds: number,
) {
  const deadline = Date.now() + readySeconds * 1000;
  let status = await daemonStatus(layout, env, daemonHome);
  while (status.state === "not_ready") {
    if (Date.now() >= deadline) break;
    await sleep(1000);
    status = await daemonStatus(layout, env, daemonHome);
  }
  return status;
}

async function restartDaemonKeepingTerminals(
  ctx: Pick<ServiceContext, "layout" | "err">,
  env: Env,
  daemonHome: string,
  prefix: string,
  wasRunning: boolean,
): Promise<void> {
  const steps: readonly (readonly string[])[] = wasRunning
    ? [["stop", "--keep-terminals"], ["start"]]
    : [["start"]];
  for (const step of steps) {
    const result = await run([...ctx.layout.daemon, "daemon", ...step, "--home", daemonHome], {
      env,
    });
    if (result.code !== 0) {
      if (result.stderr.trim()) ctx.err(result.stderr.trimEnd());
      throw new CliError(
        `${prefix}: couldn't ${wasRunning ? "restart" : "start"} ren in ${daemonHome}`,
      );
    }
  }
}

async function restartInstalledService(ctx: ServiceContext, prefix: string): Promise<void> {
  const { layout, out } = ctx;
  const paths = servicePaths(ctx.env);
  const env: Env = { ...ctx.env, REN_STATE_DIR: paths.stateDir };
  const launchctl = bin(env, "LAUNCHCTL_BIN", "launchctl");
  const target = `gui/${ctx.uid}/${SERVICE_LABEL}`;
  const waitUp = () =>
    waitFor(() => serverUp(env, paths.server), seconds(env, "SERVICE_READY_SECONDS", 30));

  const wasRunning = (await daemonStatus(layout, env, paths.daemonHome)).state === "running";
  if ((await run([launchctl, "kickstart", "-k", target], { env })).code !== 0) {
    throw new CliError(
      `${prefix}: launchctl couldn't restart ${SERVICE_LABEL}; run ${installHint(layout)} again`,
    );
  }
  out(`${prefix}: restarted ${SERVICE_LABEL}`);
  if (!(await waitUp())) {
    throw new CliError(
      `${prefix}: ren server isn't answering at ${paths.server}; ${wasRunning ? "skipped ren server restart; " : ""}check ${paths.log}`,
    );
  }
  if (wasRunning) {
    await restartDaemonKeepingTerminals(ctx, env, paths.daemonHome, prefix, true);
    out(`${prefix}: restarted ren in ${paths.daemonHome}`);
  }
}

export async function runRestart(args: readonly string[], ctx: ServiceContext): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    ctx.out("usage: ren restart\n\nRestart ren on this host while keeping running terminals open.");
    return;
  }
  if (args.length > 0) throw new CliError("usage: ren restart", 2);
  const paths = servicePaths(ctx.env);
  if (ctx.platform === "darwin" && existsSync(paths.plist)) {
    await restartInstalledService(ctx, "restart");
    return;
  }
  const env: Env = { ...ctx.env, REN_STATE_DIR: paths.stateDir };
  const status = await settleDaemonStatus(
    ctx.layout,
    env,
    paths.daemonHome,
    seconds(env, "SERVICE_READY_SECONDS", 10),
  );
  if (status.state !== "running" && status.state !== "stopped") {
    if (status.stderr.trim()) ctx.err(status.stderr.trimEnd());
    const state = status.state === "not_ready" ? "still not ready" : status.state || "unreachable";
    throw new CliError(
      `restart: ren in ${paths.daemonHome} is ${state} and can't be restarted safely; see ${paths.daemonHome}/daemon.log`,
    );
  }
  const wasRunning = status.state === "running";
  if (!wasRunning) {
    await ensureDaemonHomeConfig(ctx, env, paths.daemonHome, "restart");
  }
  await restartDaemonKeepingTerminals(ctx, env, paths.daemonHome, "restart", wasRunning);
  ctx.out(
    wasRunning
      ? `restart: restarted ren in ${paths.daemonHome}`
      : `restart: started ren in ${paths.daemonHome}`,
  );
  ctx.out(
    `restart: if ${upHint(ctx.layout)} is running in a terminal, restart it to reload the host`,
  );
}

export function spawnDetachedServiceRestart(options: {
  env: Env;
  uid: number;
  execPath: string;
  entry?: string;
}): void {
  const paths = servicePaths(options.env);
  const env: Env = { ...options.env, REN_STATE_DIR: paths.stateDir };
  const layout = resolveLayout(options.entry ?? CLI_ENTRY, env);
  const launchctl = bin(env, "LAUNCHCTL_BIN", "launchctl");
  const target = `gui/${options.uid}/${SERVICE_LABEL}`;
  const payload = JSON.stringify({
    daemon: layout.daemon,
    daemonHome: paths.daemonHome,
    launchctl,
    target,
    log: paths.log,
  });
  const child = spawn(options.execPath, ["-e", DETACHED_RESTART_SCRIPT, payload], {
    env,
    detached: true,
    stdio: "ignore",
  });
  child.on("error", () => {});
  child.unref();
}

export async function runService(command: string | undefined, ctx: ServiceContext): Promise<void> {
  if (!SERVICE_COMMANDS.includes(command as (typeof SERVICE_COMMANDS)[number])) {
    throw new CliError(`usage: ren service ${SERVICE_COMMANDS.join("|")}`, 2);
  }
  if (ctx.platform !== "darwin") {
    const statusHint =
      ctx.layout.mode === "package" ? "ren daemon status" : "node server/cli.ts daemon status";
    fail(
      `ren service is macOS-only. On Linux, keep ${upHint(ctx.layout)} running in tmux or a systemd user unit, and check it with ${statusHint}.`,
    );
  }
  const { layout, out } = ctx;
  const paths = servicePaths(ctx.env);
  const env: Env = { ...ctx.env, REN_STATE_DIR: paths.stateDir };
  const launchctl = bin(env, "LAUNCHCTL_BIN", "launchctl");
  const domain = `gui/${ctx.uid}`;
  const target = `${domain}/${SERVICE_LABEL}`;
  const waitUp = () =>
    waitFor(() => serverUp(env, paths.server), seconds(env, "SERVICE_READY_SECONDS", 30));

  const agentState = async () => {
    if (!existsSync(paths.plist)) return "not installed";
    const info = await run([launchctl, "print", target], { env });
    if (info.code !== 0) return "installed, not loaded";
    const state = info.stdout.match(/^\tstate = (.*)$/m)?.[1];
    const pid = info.stdout.match(/^\tpid = (.*)$/m)?.[1];
    return state === "running" ? `loaded, running${pid ? ` (pid ${pid})` : ""}` : "loaded, stopped";
  };

  const daemonState = async () => {
    const status = await daemonStatus(layout, env, paths.daemonHome);
    if (status.state === "running") {
      const listen = status.listen.split(",")[0];
      return `running${status.version ? ` ${status.version}` : ""}${status.build ? ` (build ${status.build})` : ""}${listen ? ` on ${listen}` : ""}`;
    }
    return status.state || "unreachable";
  };

  const status = async () => {
    out(`LaunchAgent: ${await agentState()}`);
    out(
      (await serverUp(env, paths.server))
        ? `server: up at ${paths.server}`
        : `server: not answering at ${paths.server}`,
    );
    out(`ren server: ${await daemonState()}`);
    out(`plist: ${paths.plist}`);
    out(`ren server state: ${paths.daemonHome}`);
    out(`log: ${paths.log}`);
  };

  const writePlist = async () => {
    await fsp.mkdir(paths.agents, { recursive: true });
    await fsp.mkdir(paths.stateDir, { recursive: true });
    const keptEnv = Object.fromEntries(
      KEPT_ENV.flatMap((key) => {
        const value = env[key]?.trim();
        return value ? [[key, value]] : [];
      }),
    );
    const xml = renderPlist({
      args: plistArguments(ctx),
      root: layout.root,
      env: {
        PATH: env.PATH ?? "",
        HOME: env.HOME ?? "",
        REN_STATE_DIR: paths.stateDir,
        REN_SERVER_MODE: "service",
        ...keptEnv,
      },
      log: paths.log,
    });
    const temp = path.join(paths.agents, `.${SERVICE_LABEL}.${process.pid}`);
    try {
      await fsp.writeFile(temp, xml, { mode: 0o644 });
      await fsp.chmod(temp, 0o644);
      await fsp.rename(temp, paths.plist);
    } catch {
      await fsp.rm(temp, { force: true });
      fail(`couldn't write ${paths.plist}`);
    }
  };

  if (command === "status") {
    await status();
    return;
  }

  if (command === "install") {
    if (layout.mode === "checkout" && !existsSync(path.join(paths.stateDir, "app/index.html"))) {
      out(`service: deploying ren into ${path.join(paths.stateDir, "app")}`);
      await run([bin(env, "PNPM_BIN", "pnpm"), "run", "deploy"], {
        env,
        cwd: layout.root,
        inherit: true,
      });
      if (!existsSync(path.join(paths.stateDir, "app/index.html"))) {
        fail(`pnpm run deploy didn't publish ${path.join(paths.stateDir, "app/index.html")}`);
      }
    }
    const alreadyInstalled = existsSync(paths.plist);
    await writePlist();
    await run([launchctl, "bootout", domain, paths.plist], { env });
    if ((await run([launchctl, "bootstrap", domain, paths.plist], { env })).code !== 0) {
      if (!alreadyInstalled) await fsp.rm(paths.plist, { force: true });
      fail(`launchctl couldn't load ${paths.plist}`);
    }
    out(`service: installed ${paths.plist}`);
    if (!(await waitUp()))
      fail(`installed, but nothing answers at ${paths.server} yet; check ${paths.log}`);
    await status();
    return;
  }

  if (command === "uninstall") {
    if ((await run([launchctl, "bootout", domain, paths.plist], { env })).code !== 0) {
      if ((await run([launchctl, "print", target], { env })).code === 0) {
        fail(`launchctl couldn't unload ${SERVICE_LABEL}; ${paths.plist} stays in place`);
      }
    }
    await fsp.rm(paths.plist, { force: true });
    out(`service: uninstalled ${SERVICE_LABEL}; ${paths.stateDir} stays as it is`);
    return;
  }

  if (!existsSync(paths.plist))
    fail(`${SERVICE_LABEL} isn't installed; run ${installHint(layout)} first`);
  await restartInstalledService(ctx, "service");
}
