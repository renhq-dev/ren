import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  bin,
  CliError,
  DEFAULT_SERVICE_URL,
  daemonStatus,
  probe,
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
    const address = (JSON.parse(daemon) as { address?: unknown })?.address;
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
    out(`daemon: ${await daemonState()}`);
    out(`plist: ${paths.plist}`);
    out(`daemon home: ${paths.daemonHome}`);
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

  if (command === "status") return status();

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
    return status();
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
  const wasRunning = (await daemonStatus(layout, env, paths.daemonHome)).state === "running";
  if ((await run([launchctl, "kickstart", "-k", target], { env })).code !== 0) {
    fail(`launchctl couldn't restart ${SERVICE_LABEL}; run ${installHint(layout)} again`);
  }
  out(`service: restarted ${SERVICE_LABEL}`);
  if (!(await waitUp())) {
    fail(
      `server isn't answering at ${paths.server}; ${wasRunning ? "skipped daemon restart; " : ""}check ${paths.log}`,
    );
  }
  if (wasRunning) {
    const restarted = await run(
      [...layout.daemon, "daemon", "restart", "--home", paths.daemonHome],
      { env },
    );
    if (restarted.code !== 0) {
      if (restarted.stderr.trim()) ctx.err(restarted.stderr.trimEnd());
      fail(`couldn't restart the daemon in ${paths.daemonHome}`);
    }
    out(`service: restarted daemon in ${paths.daemonHome}`);
  }
}
