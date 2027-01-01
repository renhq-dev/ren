import { spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { daemonStatus, restartDaemonKeepingTerminals } from "./daemonControl.ts";
import { writeAtomic } from "./fsAtomic.ts";
import {
  checkInstalledService,
  failService as fail,
  guardInstallation,
  installHint,
  KEPT_ENV,
  servicePaths,
  upHint,
  xmlEscape,
  type ServiceCommand,
} from "./installation.ts";
import {
  CLI_ENTRY,
  CliError,
  SERVICE_LABEL,
  tryRealpath,
  type CliContext,
  type Env,
} from "./layout.ts";
import { serverUp } from "./probe.ts";
import { bin, run, seconds, waitFor } from "./process.ts";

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

export async function runDetachedServiceRestart(ctx: CliContext): Promise<void> {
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

export async function restartInstalledService(ctx: CliContext, prefix: string): Promise<void> {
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

export async function runLaunchdService(command: ServiceCommand, ctx: CliContext): Promise<void> {
  if (ctx.layout.mode === "managed") fail("Manage this Mac’s background service in ren.app.");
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
