import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { field, parseJson } from "./json.ts";
import { CliError, parsePort, type CliContext, type Env, type Layout } from "./layout.ts";
import { run, sleep } from "./process.ts";

type DaemonState = "running" | "stopped" | "not_ready" | "unreachable";

const SCOPED_DAEMON_ENV_KEYS = [
  "REN_DAEMON_AGENT_ID",
  "REN_DAEMON_AGENT_CWD",
  "REN_DAEMON_WORKSPACE_ID",
  "REN_DAEMON_TERMINAL_ID",
  "REN_DAEMON_ZSH_ZDOTDIR",
  "REN_DAEMON_ZSH_INTEGRATION_LOADED",
  "REN_DAEMON_ZSH_COMMAND_ACTIVE",
  "REN_DAEMON_WORKTREE_PATH",
  "REN_DAEMON_BRANCH_NAME",
  "REN_DAEMON_WORKTREE_PORT",
  "REN_DAEMON_SOURCE_CHECKOUT_PATH",
  "REN_DAEMON_ROOT_PATH",
] as const;

export function scrubScopedDaemonEnv(env: Env): Env {
  const next: Record<string, string | undefined> = { ...env };
  for (const key of SCOPED_DAEMON_ENV_KEYS) {
    delete next[key];
  }
  return next;
}

export interface DaemonStatus {
  state: DaemonState;
  version: string;
  build: string;
  listen: string;
  stderr: string;
}

function parseDaemonState(raw: string): DaemonState {
  if (raw === "running" || raw === "stopped" || raw === "not_ready") return raw;
  return "unreachable";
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
  const parsed = parseJson(result.stdout);
  return {
    state: parseDaemonState(field(parsed, "localDaemon")),
    version: field(parsed, "daemonVersion"),
    build: field(parsed, "renBuild"),
    listen: field(parsed, "listen"),
    stderr: result.stderr,
  };
}

export function isDaemonOutdated(
  status: Pick<DaemonStatus, "version" | "build">,
  want: { version: string; build: string },
): boolean {
  return status.version !== want.version || (want.build !== "" && status.build !== want.build);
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
  const cleanEnv = scrubScopedDaemonEnv(env);
  for (const step of steps) {
    const result = await run([...ctx.layout.daemon, "daemon", ...step, "--home", daemonHome], {
      env: cleanEnv,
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
