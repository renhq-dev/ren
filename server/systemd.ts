import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { daemonStatus, restartDaemonKeepingTerminals } from "./daemonControl.ts";
import { writeAtomic } from "./fsAtomic.ts";
import { bootstrapRuntime, managedEnvironment } from "./hostRuntime.ts";
import {
  failService as fail,
  guardInstallation,
  KEPT_ENV,
  type ServiceCommand,
} from "./installation.ts";
import { field, readJsonFileSync } from "./json.ts";
import {
  checkOwner,
  EX_TEMPFAIL,
  resolveLayout,
  runtimeDirectory,
  stateDirOf,
  tryRealpath,
  type CliContext,
} from "./layout.ts";
import { serverUp } from "./probe.ts";
import { bin, run, seconds, waitFor } from "./process.ts";

function unitString(value: string) {
  return JSON.stringify(value.replaceAll("%", "%%"));
}

export async function runSystemdService(command: ServiceCommand, ctx: CliContext) {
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
        env.REN_SERVICE_URL ||
        field(readJsonFileSync(path.join(state, "owner.json")), "serviceUrl");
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
