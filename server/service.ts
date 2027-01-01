import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { EDGE_ROUTES } from "../src/lib/platform/edgeContract.ts";
import { asRecord } from "../packages/daemon/packages/protocol/src/ren/records.ts";
import { bootstrapRuntime, managedEnvironment } from "./hostRuntime.ts";
import { writeAtomic } from "./fsAtomic.ts";
import {
  bin,
  CLI_ENTRY,
  EX_TEMPFAIL,
  runtimeDirectory,
  checkOwner,
  ownerOf,
  CliError,
  DEFAULT_SERVICE_URL,
  daemonStatus,
  field,
  parsePort,
  probe,
  reachableHost,
  readVersion,
  readJsonFile,
  resolveLayout,
  run,
  seconds,
  SERVICE_LABEL,
  sleep,
  stateDirOf,
  tryRealpath,
  xmlEscape,
  type Env,
  type CliContext,
  type Layout,
} from "./layout.ts";

const KEPT_ENV = ["PORT", "HOST", "REN_ALLOWED_HOSTS", "REN_NO_UPDATE_CHECK"] as const;
const SERVICE_COMMANDS = ["install", "uninstall", "restart", "status"] as const;

const fail = (message: string): never => {
  throw new CliError(`service: ${message}`);
};

export function stableNode(pathEnv: string, execPath: string): string {
  const target = tryRealpath(execPath);
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "node");
    try {
      accessSync(candidate, constants.X_OK);
    } catch {
      continue;
    }
    return target !== null && tryRealpath(candidate) === target ? candidate : execPath;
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
    agents,
    log: path.join(stateDir, "ren-app.log"),
    daemonHome: path.join(stateDir, "daemon"),
    get server() {
      return env.REN_SERVICE_URL?.trim() || installedUrl(plist);
    },
  };
}

function plistArguments(ctx: Pick<CliContext, "layout" | "env" | "execPath">): string[] {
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

export async function serverUp(server: string, fetcher?: typeof fetch): Promise<boolean> {
  const daemon = await probe(`${server}${EDGE_ROUTES.daemon.path}`, "application/json", {
    fetcher,
  });
  if (daemon === null) return false;
  try {
    const parsed: unknown = JSON.parse(daemon.body);
    const address = asRecord(parsed)?.address;
    if (typeof address !== "string" || address.length === 0) return false;
  } catch {
    return false;
  }
  const page = await probe(`${server}/`, "text/html", { readBody: false, fetcher });
  return (
    page !== null &&
    page.status >= 200 &&
    page.status < 300 &&
    /^text\/html/i.test(page.contentType)
  );
}

export async function claimOwner(
  stateDir: string,
  layout: Layout,
  serviceUrl?: string,
): Promise<void> {
  const file = path.join(stateDir, "owner.json");
  const record =
    JSON.stringify({
      ...ownerOf(layout),
      ...(serviceUrl && { serviceUrl }),
      version: layout.version,
      updatedAt: new Date().toISOString(),
    }) + "\n";
  await fsp.mkdir(stateDir, { recursive: true, mode: 0o700 });
  try {
    await fsp.writeFile(file, record, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (field(error, "code") !== "EEXIST" || !checkOwner(stateDir, layout)) throw error;
    if (
      readVersion(file) !== layout.version ||
      (serviceUrl && field(readJsonFile(file), "serviceUrl") !== serviceUrl)
    )
      await writeAtomic(file, record, 0o600);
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

function checkInstalledService(ctx: Pick<CliContext, "env" | "layout">) {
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
  return layout.mode !== "checkout" ? "ren up" : "pnpm run up";
}

export function installHint(layout: Layout): string {
  return layout.mode !== "checkout" ? "ren service install" : "pnpm run service:install";
}

export function parseDaemonPort(raw: string, prefix: string): number {
  const trimmed = raw.trim();
  const port = parsePort(trimmed);
  if (port === null) {
    throw new CliError(`${prefix}: REN_DAEMON_PORT must be a port number, not ${trimmed}`);
  }
  if (port === 6767) {
    throw new CliError(`${prefix}: REN_DAEMON_PORT can't be 6767, which is reserved`);
  }
  return port;
}

export async function ensureDaemonHomeConfig(
  ctx: Pick<CliContext, "layout" | "out">,
  env: Env,
  daemonHome: string,
  prefix: string,
  wantedPort?: number | null,
): Promise<boolean> {
  const configFile = path.join(daemonHome, "config.json");
  if (existsSync(configFile)) return false;
  const port =
    wantedPort !== undefined
      ? (wantedPort ?? 6768)
      : env.REN_DAEMON_PORT?.trim()
        ? parseDaemonPort(env.REN_DAEMON_PORT, prefix)
        : 6768;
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
  return true;
}

export async function settleDaemonStatus(
  layout: Layout,
  env: Env,
  daemonHome: string,
  readySeconds: number,
  options: { requireVersion?: boolean } = {},
) {
  const deadline = Date.now() + readySeconds * 1000;
  let status = await daemonStatus(layout, env, daemonHome);
  const waiting = () =>
    status.state === "not_ready" ||
    (options.requireVersion === true && status.state === "running" && !status.version);
  while (waiting()) {
    if (Date.now() >= deadline) break;
    await sleep(1000);
    status = await daemonStatus(layout, env, daemonHome);
  }
  return status;
}

export async function restartDaemonKeepingTerminals(
  ctx: Pick<CliContext, "layout" | "err">,
  env: Env,
  daemonHome: string,
  prefix: string,
  options: { wasRunning?: boolean; inherit?: boolean } = {},
): Promise<void> {
  const wasRunning = options.wasRunning ?? true;
  const steps: readonly (readonly string[])[] = wasRunning
    ? [["stop", "--keep-terminals"], ["start"]]
    : [["start"]];
  for (const step of steps) {
    const result = await run([...ctx.layout.daemon, "daemon", ...step, "--home", daemonHome], {
      env,
      ...(options.inherit ? { inherit: true } : {}),
    });
    if (result.code !== 0) {
      if (options.inherit) {
        throw new CliError(`${prefix}: ren server ${step[0]} failed; see ${daemonHome}/daemon.log`);
      }
      if (result.stderr.trim()) ctx.err(result.stderr.trimEnd());
      throw new CliError(
        `${prefix}: couldn't ${wasRunning ? "restart" : "start"} ren in ${daemonHome}`,
      );
    }
  }
}

export async function kickstartService(
  ctx: Pick<CliContext, "layout" | "uid">,
  env: Env,
  prefix: string,
): Promise<void> {
  const launchctl = bin(env, "LAUNCHCTL_BIN", "launchctl");
  const target = `gui/${ctx.uid}/${SERVICE_LABEL}`;
  if ((await run([launchctl, "kickstart", "-k", target], { env })).code !== 0) {
    throw new CliError(
      `${prefix}: launchctl couldn't restart ${SERVICE_LABEL}; run ${installHint(ctx.layout)} again`,
    );
  }
}

async function runDetachedServiceRestart(ctx: CliContext): Promise<void> {
  const paths = servicePaths(ctx.env);
  const env: Env = { ...ctx.env, REN_STATE_DIR: paths.stateDir };
  const launchctl = bin(env, "LAUNCHCTL_BIN", "launchctl");
  const target = `gui/${ctx.uid}/${SERVICE_LABEL}`;
  const steps: readonly [string, readonly string[]][] = [
    [
      "daemon stop --keep-terminals",
      [...ctx.layout.daemon, "daemon", "stop", "--keep-terminals", "--home", paths.daemonHome],
    ],
    ["daemon start", [...ctx.layout.daemon, "daemon", "start", "--home", paths.daemonHome]],
    ["launchctl kickstart", [launchctl, "kickstart", "-k", target]],
  ];
  for (const [step, cmd] of steps) {
    const res = await run(cmd, { env });
    if (res.code !== 0) {
      const detail = res.stderr.trim() || `exit ${res.code}`;
      await fsp
        .mkdir(path.dirname(paths.log), { recursive: true })
        .then(() =>
          fsp.appendFile(
            paths.log,
            `[${new Date().toISOString()}] api/restart: ${step} failed: ${detail}\n`,
          ),
        )
        .catch(() => {});
      throw new CliError("", 1);
    }
  }
}

async function restartInstalledService(ctx: CliContext, prefix: string): Promise<void> {
  const { layout, out } = ctx;
  const paths = servicePaths(ctx.env);
  const env: Env = { ...ctx.env, REN_STATE_DIR: paths.stateDir };
  const waitUp = () =>
    waitFor(() => serverUp(paths.server, ctx.fetch), seconds(env, "SERVICE_READY_SECONDS", 30));

  const wasRunning = (await daemonStatus(layout, env, paths.daemonHome)).state === "running";
  await kickstartService(ctx, env, prefix);
  out(`${prefix}: restarted ${SERVICE_LABEL}`);
  if (!(await waitUp())) {
    throw new CliError(
      `${prefix}: ren server isn't answering at ${paths.server}; ${wasRunning ? "skipped ren server restart; " : ""}check ${paths.log}`,
    );
  }
  if (wasRunning) {
    await restartDaemonKeepingTerminals(ctx, env, paths.daemonHome, prefix);
    out(`${prefix}: restarted ren in ${paths.daemonHome}`);
  }
}

export async function runRestart(args: readonly string[], ctx: CliContext): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    ctx.out("usage: ren restart\n\nRestart ren on this host while keeping running terminals open.");
    return;
  }
  if (ctx.layout.mode === "managed" && ctx.platform === "linux" && !args.length) {
    await linuxService("restart", ctx);
    return;
  }
  if (args[0] === "--detached" && args.length <= 2) {
    const rawUid = args.at(1);
    if (rawUid !== undefined && (!/^\d+$/.test(rawUid) || !Number.isSafeInteger(Number(rawUid)))) {
      throw new CliError("usage: ren restart", 2);
    }
    const paths = servicePaths(ctx.env);
    if (ctx.platform !== "darwin") {
      throw new CliError("restart: detached background service restart is macOS-only");
    }
    if (!existsSync(paths.plist)) {
      throw new CliError(
        `restart: ${SERVICE_LABEL} isn't installed; run ${installHint(ctx.layout)} first`,
      );
    }
    checkInstalledService(ctx);
    await guardInstallation(ctx);
    const uid = rawUid !== undefined ? Number(rawUid) : ctx.uid;
    await runDetachedServiceRestart({ ...ctx, uid });
    return;
  }
  if (args.length > 0) throw new CliError("usage: ren restart", 2);
  const paths = servicePaths(ctx.env);
  if (ctx.platform === "darwin") checkInstalledService(ctx);
  await guardInstallation(ctx);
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
  await restartDaemonKeepingTerminals(ctx, env, paths.daemonHome, "restart", { wasRunning });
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
  const child = spawn(
    options.execPath,
    [options.entry ?? CLI_ENTRY, "restart", "--detached", String(options.uid)],
    {
      env,
      detached: true,
      stdio: "ignore",
    },
  );
  child.on("error", () => {});
  child.unref();
}

function unitString(value: string) {
  return JSON.stringify(value.replaceAll("%", "%%"));
}

async function linuxService(command: (typeof SERVICE_COMMANDS)[number], ctx: CliContext) {
  const { env, layout, out } = ctx;
  const home = env.HOME || fail("HOME is required");
  const name = "ren-host.service";
  const unit = path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "systemd/user", name);
  const dir = runtimeDirectory(env, "linux");
  const state = stateDirOf(env);
  const start = `ExecStart=${unitString(path.join(dir, "current/ren"))} up`;
  const stateLine = `Environment=${unitString("REN_STATE_DIR=" + state)}`;
  const systemctl = async (...args: string[]) => {
    const result = await run([bin(env, "SYSTEMCTL_BIN", "systemctl"), "--user", ...args], {
      env,
      timeoutMs: 60000,
    });
    if (result.code) fail(result.stderr.trim() || `systemctl --user ${args.join(" ")} failed`);
    return result.stdout.trim();
  };
  const installed = existsSync(unit);
  if (installed) {
    const lines = (await fsp.readFile(unit, "utf8")).split("\n");
    if (!lines.includes(start) || !lines.includes(stateLine))
      fail(`${unit} belongs to another installation.`);
  }
  if (command === "status") {
    out(
      installed
        ? await systemctl("show", name, "--property=ActiveState,SubState,MainPID,UnitFileState")
        : "ren host is not installed",
    );
    return;
  }
  if (command !== "install") {
    if (!installed) fail("Run ren service install first.");
    const active = tryRealpath(path.join(dir, "current")) ?? fail("Missing managed runtime.");
    if (!checkOwner(state, { ...layout, root: active })) fail("Missing managed runtime.");
    if (command === "uninstall") {
      await systemctl("disable", "--now", name);
      await fsp.unlink(unit);
      await systemctl("daemon-reload");
      out(`service: uninstalled ${name}; kept ${state} and ${dir}`);
      return;
    }
    const current = resolveLayout(path.join(active, "bin/ren.mjs"), env);
    if (current.mode !== "managed") fail("Missing managed runtime.");
    const serviceEnv = await managedEnvironment({
      layout: current,
      platform: ctx.platform,
      env: { ...env, REN_STATE_DIR: state, REN_SERVER_MODE: "service" },
    });
    const daemonHome = path.join(state, "daemon");
    const wasRunning = (await daemonStatus(current, serviceEnv, daemonHome)).state === "running";
    await systemctl("restart", name);
    if (wasRunning) {
      const url =
        env.REN_SERVICE_URL || field(readJsonFile(path.join(state, "owner.json")), "serviceUrl");
      if (
        url &&
        !(await waitFor(() => serverUp(url, ctx.fetch), seconds(env, "SERVICE_READY_SECONDS", 30)))
      )
        fail(`ren server isn't answering at ${url}; skipped daemon restart`);
      await restartDaemonKeepingTerminals(
        { layout: current, err: ctx.err },
        serviceEnv,
        daemonHome,
        "service",
      );
    }
    out(`service: restarted ${name}`);
    return;
  }
  const prepared = await bootstrapRuntime(layout, dir, state);
  await guardInstallation({ ...ctx, layout: prepared });
  const settings = [...KEPT_ENV, "REN_DAEMON_PORT", "SHELL", "XDG_DATA_HOME"].flatMap((key) => {
    const value = env[key]?.trim();
    return value ? [`Environment=${unitString(key + "=" + value)}`] : [];
  });
  const content = [
    "[Unit]",
    "Description=ren host",
    "",
    "[Service]",
    "Type=exec",
    start,
    stateLine,
    "Environment=REN_SERVER_MODE=service",
    ...settings,
    "KillMode=process",
    `RestartForceExitStatus=${EX_TEMPFAIL}`,
    "RestartSec=1",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
  await writeAtomic(unit, content, 0o600);
  await systemctl("daemon-reload");
  await systemctl("enable", "--now", name);
  out(`service: installed ${unit} (CLI: ${path.join(dir, "current/ren")})`);
}

export async function runService(input: string | undefined, ctx: CliContext): Promise<void> {
  const command = SERVICE_COMMANDS.find((value) => value === input);
  if (!command) {
    throw new CliError(`usage: ren service ${SERVICE_COMMANDS.join("|")}`, 2);
  }
  if (ctx.layout.mode === "managed") {
    if (ctx.platform === "linux") {
      await linuxService(command, ctx);
      return;
    }
    fail("Manage this Mac’s background service in ren.app.");
  }
  if (ctx.platform !== "darwin") {
    const statusHint =
      ctx.layout.mode !== "checkout" ? "ren daemon status" : "node server/cli.ts daemon status";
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
    waitFor(() => serverUp(paths.server, ctx.fetch), seconds(env, "SERVICE_READY_SECONDS", 30));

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
      (await serverUp(paths.server, ctx.fetch))
        ? `server: up at ${paths.server}`
        : `server: not answering at ${paths.server}`,
    );
    out(`ren server: ${await daemonState()}`);
    out(`plist: ${paths.plist}`);
    out(`ren server state: ${paths.daemonHome}`);
    out(`log: ${paths.log}`);
  };

  const writePlist = async () => {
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
    try {
      await writeAtomic(paths.plist, xml, 0o644);
    } catch {
      fail(`couldn't write ${paths.plist}`);
    }
  };

  if (command === "status") {
    await status();
    return;
  }

  checkInstalledService(ctx);
  if (command !== "uninstall" && (command === "install" || existsSync(paths.plist)))
    await guardInstallation(ctx);

  if (command === "install") {
    if (layout.mode === "checkout" && !existsSync(path.join(paths.stateDir, "app/index.html"))) {
      out(`service: deploying ren into ${path.join(paths.stateDir, "app")}`);
      const deployed = await run([bin(env, "PNPM_BIN", "pnpm"), "run", "deploy"], {
        env,
        cwd: layout.root,
        inherit: true,
      });
      if (deployed.code !== 0) fail("pnpm run deploy failed");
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
