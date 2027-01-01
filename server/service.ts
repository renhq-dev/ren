import { existsSync } from "node:fs";
import {
  ensureDaemonHomeConfig,
  restartDaemonKeepingTerminals,
  settleDaemonStatus,
} from "./daemonControl.ts";
import {
  checkInstalledService,
  guardInstallation,
  installHint,
  SERVICE_COMMANDS,
  servicePaths,
  upHint,
} from "./installation.ts";
import {
  restartInstalledService,
  runDetachedServiceRestart,
  runLaunchdService,
} from "./launchd.ts";
import { CliError, SERVICE_LABEL, type CliContext, type Env } from "./layout.ts";
import { seconds } from "./process.ts";
import { runSystemdService } from "./systemd.ts";

export async function runRestart(args: readonly string[], ctx: CliContext): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    ctx.out("usage: ren restart\n\nRestart ren on this host while keeping running terminals open.");
    return;
  }
  if (ctx.layout.mode === "managed" && ctx.platform === "linux" && !args.length) {
    await runSystemdService("restart", ctx);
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

export async function runService(input: string | undefined, ctx: CliContext): Promise<void> {
  const command = SERVICE_COMMANDS.find((value) => value === input);
  if (!command) {
    throw new CliError(`usage: ren service ${SERVICE_COMMANDS.join("|")}`, 2);
  }
  if (ctx.layout.mode === "managed" && ctx.platform === "linux")
    return runSystemdService(command, ctx);
  return runLaunchdService(command, ctx);
}
