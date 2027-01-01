import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CliError,
  field,
  probe,
  reachableHost,
  readJsonFile,
  daemonRelease,
  EX_TEMPFAIL,
  PACKAGE_NAME,
  release,
  resolveLayout,
  run,
  stateDirOf,
  type CliContext,
  type Env,
  type Io,
  type Layout,
} from "./layout.ts";
import { runRestart, runService } from "./service.ts";
import { runUp, serve, watchForUpgrade } from "./up.ts";
import { parseBundleManifest } from "../src/lib/platform/bundleManifest.ts";
import { EDGE_ROUTES } from "../src/lib/platform/edgeContract.ts";
import {
  createHostUpdate,
  daemonWork,
  recordActivationFailure,
  type HostUpdate,
} from "./hostUpdate.ts";
import {
  activateRuntime,
  managedEnvironment,
  RecoveryRequired,
  runtimeHealthy,
  stageRuntime,
} from "./hostRuntime.ts";
import { createReleaseChecker, isReleaseCheckDisabled } from "./releaseCheck.ts";
import { installPackage, runUpdate } from "./update.ts";

export const FORWARDED_DAEMON_COMMANDS: ReadonlySet<string> = new Set([
  "access",
  "agent",
  "archive",
  "auth",
  "delete",
  "host",
  "inspect",
  "logs",
  "ls",
  "plugin",
  "project",
  "provider",
  "run",
  "send",
  "stop",
  "wait",
  "workspace",
]);

export const USAGE = `usage: ren <command>

  up                         run ren server in this terminal
  restart                    restart ren server on this host
  service install|uninstall|restart|status
                             manage the background service (macOS or managed Linux)
  update [--check] [--force] update ren server to its latest release
  update --when-idle|--cancel|--status
                             schedule, cancel or inspect a local service update
  daemon <command> [args]    run low-level ren server commands against this host's state
  ls|run|logs|stop|delete|send|inspect|wait|archive|agent
                             manage agents on this host's ren server
  access|auth                manage daemon access and plugin sign-in
  host|plugin|project|provider|workspace
                             manage hosts, plugins, projects, providers, and workspaces
  --version                  print ren server versions`;

interface CliOptions extends Partial<Pick<CliContext, "env" | "platform" | "uid" | "execPath">> {
  entry?: string;
  io?: Io;
  onUp?: (stop: () => Promise<void>, layout: Layout, io: Io) => Promise<number>;
}

const defaultIo: Io = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

function versionLine(layout: Layout): string {
  const daemon = daemonRelease(layout);
  return `${PACKAGE_NAME} ${layout.version} (ren server ${release(daemon.version || "unknown", daemon.build)})`;
}

export function forwardedDaemonEnv(env: Env, stateDir: string): Env {
  if (env.REN_DAEMON_HOME?.trim() || env.REN_DAEMON_HOST) {
    return { ...env, REN_STATE_DIR: stateDir };
  }
  return { ...env, REN_STATE_DIR: stateDir, REN_DAEMON_HOME: path.join(stateDir, "daemon") };
}

function daemonSubcommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args.at(i);
    if (arg === undefined) continue;
    if (arg === "--") return args[i + 1];
    if (arg === "--format" || arg === "--home" || arg === "--host" || /^-[a-zA-Z]*o$/.test(arg)) {
      i++;
      continue;
    }
    if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

export function daemonArgs(args: readonly string[], home: string): string[] {
  const targeted = args.some((arg) => /^--(home|host)(=|$)/.test(arg));
  const help = args.some((arg) => arg === "--help" || arg === "-h");
  const command = args.some((arg) => arg === "--" || !arg.startsWith("-"));
  if (targeted || help || !command) return ["daemon", ...args];
  const split = args.indexOf("--");
  const head = split === -1 ? [...args] : args.slice(0, split);
  const tail = split === -1 ? [] : args.slice(split);
  return ["daemon", ...head, "--home", home, ...tail];
}

function holdUp(
  stop: () => Promise<void>,
  layout: Layout,
  io: Io,
  env: Env,
  updates?: HostUpdate,
): Promise<number> {
  return new Promise((resolve) => {
    let unwatch = () => {};
    const finish = (code: number) => {
      updates?.close();
      unwatch();
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      void stop()
        .catch(() => {})
        .finally(() => resolve(code));
    };
    const onSignal = (signal: NodeJS.Signals) => {
      if (signal === "SIGINT") {
        const stopDaemon =
          layout.mode !== "checkout" ? "ren daemon stop" : "node server/cli.ts daemon stop";
        io.out(`up: stopped serving ren; ren server is still running (${stopDaemon} stops it)`);
      }
      finish(0);
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    void updates?.start(() => finish(EX_TEMPFAIL)).catch((error) => io.err(String(error)));
    if (layout.mode === "package") {
      unwatch = watchForUpgrade(path.join(layout.root, "package.json"), layout.version, (next) => {
        if (updates?.ownsUpgrade(next)) return;
        io.out(
          env.REN_SERVER_MODE?.trim() === "service"
            ? `up: ${PACKAGE_NAME} ${next} was installed; exiting so launchd relaunches it`
            : `up: ${PACKAGE_NAME} ${next} was installed; run ren up again to serve it`,
        );
        finish(EX_TEMPFAIL);
      });
    }
  });
}

export async function main(argv: readonly string[], options: CliOptions = {}): Promise<number> {
  const io = options.io ?? defaultIo;
  const env = options.env ?? process.env;
  const command = argv.at(0);
  const rest = argv.slice(1);
  try {
    if (command === undefined || command === "help" || command === "--help" || command === "-h") {
      io.out(USAGE);
      return 0;
    }
    const layout = resolveLayout(options.entry ?? fileURLToPath(import.meta.url), env);
    const managed = layout.mode === "managed";
    const shared = {
      layout,
      env,
      out: io.out,
      err: io.err,
      uid: options.uid ?? process.getuid?.() ?? 0,
      execPath: options.execPath ?? process.execPath,
      platform: options.platform ?? process.platform,
    };
    switch (command) {
      case "--version":
      case "-v":
      case "version":
        io.out(versionLine(layout));
        return 0;
      case "up": {
        let updates: HostUpdate | undefined;
        let activate: (() => Promise<void>) | undefined;
        if (managed) shared.env = await managedEnvironment(shared);
        const stop = await runUp({
          ...shared,
          serve: (options) => {
            if (
              options.serverMode !== "service" ||
              (managed
                ? env.REN_HOST_TRIAL === "1"
                : layout.mode !== "package" || shared.platform !== "darwin") ||
              isReleaseCheckDisabled(env)
            )
              return serve(options, io);
            const { stateDir, daemonUrl, port, host } = options;
            const daemonHome = path.join(stateDir, "daemon");
            const local = `http://${reachableHost(host)}:${port}`;
            updates = createHostUpdate({
              stateDir,
              version: layout.version,
              work: (target) => daemonWork(daemonHome, daemonUrl, target),
              release: createReleaseChecker({
                cacheFile: path.join(stateDir, "release-check.json"),
                managed,
                disabled: false,
              }),
              ...(managed && {
                stage: (target: string) => stageRuntime(layout, shared.env, target),
              }),
              install: async (target) => {
                if (managed) {
                  activate = () => activateRuntime(layout, target, shared.env, local);
                  return;
                }
                await installPackage(shared, target);
                const bundle = parseBundleManifest(
                  readJsonFile(path.join(layout.root, "dist/manifest.json")),
                );
                if (bundle?.appVersion !== target)
                  throw new CliError(`Installed app does not match renhq ${target}.`);
              },
              ready: async () => {
                if (managed) return runtimeHealthy(layout, shared.env, local);
                const manifest = await probe(
                  local + EDGE_ROUTES.bundleManifest.path,
                  "application/json",
                );
                const bundle = field(
                  readJsonFile(path.join(layout.root, "dist/manifest.json")),
                  "bundleId",
                );
                if (!manifest || !bundle || field(JSON.parse(manifest.body), "bundleId") !== bundle)
                  return false;
                await daemonWork(daemonHome, daemonUrl);
                return true;
              },
            });
            return serve({ ...options, hostUpdate: updates }, io);
          },
        });
        if (!stop) return 0;
        const code = await (options.onUp ?? ((s, l, i) => holdUp(s, l, i, env, updates)))(
          stop,
          layout,
          io,
        );
        if (code === EX_TEMPFAIL && activate) {
          try {
            await activate();
          } catch (error) {
            io.err(String(error));
            await recordActivationFailure(stateDirOf(env), error);
            return error instanceof RecoveryRequired ? 0 : EX_TEMPFAIL;
          }
        }
        return code;
      }
      case "restart":
        await runRestart(rest, shared);
        return 0;
      case "service":
        if (rest.length !== 1)
          throw new CliError("usage: ren service install|uninstall|restart|status", 2);
        await runService(rest[0], shared);
        return 0;
      case "update":
        await runUpdate(rest, shared);
        return 0;
      case "daemon": {
        const stateDir = stateDirOf(env);
        const args =
          env.REN_DAEMON_HOST && daemonSubcommand(rest) === "status"
            ? ["daemon", ...rest]
            : daemonArgs(rest, path.join(stateDir, "daemon"));
        const result = await run([...layout.daemon, ...args], {
          env: { ...env, REN_STATE_DIR: stateDir },
          inherit: true,
        });
        return result.code;
      }
      default: {
        if (FORWARDED_DAEMON_COMMANDS.has(command)) {
          const stateDir = stateDirOf(env);
          const result = await run([...layout.daemon, command, ...rest], {
            env: forwardedDaemonEnv(env, stateDir),
            inherit: true,
          });
          return result.code;
        }
        io.err(USAGE);
        return 2;
      }
    }
  } catch (error) {
    if (error instanceof CliError) {
      if (error.message) io.err(error.message);
      return error.code;
    }
    io.err(`ren: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
