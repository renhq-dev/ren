import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  describeTailscale,
  disableArgs,
  enableArgs,
  findAdminUrl,
  hasCompleteAdminUrl,
  type RemoteAccessAction,
  type RemoteAccessResult,
  type RemoteAccessStatus,
  type TailscaleAccess,
} from "../src/lib/platform/remoteAccess.ts";
import type { ServerMode } from "../src/lib/platform/devServer.ts";
import {
  bin,
  CliError,
  DEFAULT_SERVICE_URL,
  resolveLayout,
  run,
  seconds,
  TIMED_OUT,
  type Env,
  type Layout,
} from "./layout.ts";
import { installHint, runService, servicePaths } from "./service.ts";

const MAC_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const MAX_ERROR_CHARS = 400;
const DEFAULT_PORT = Number(new URL(DEFAULT_SERVICE_URL).port);

const stillServed = (port: number) =>
  `Tailscale's settings for port ${port} still point to ren's port.`;

const SELF = fileURLToPath(import.meta.url);
const CLI_ENTRY =
  path.basename(SELF) === "remoteAccess.ts" ? path.join(path.dirname(SELF), "cli.ts") : SELF;

interface RemoteAccessOptions {
  env: Env;
  serverMode: ServerMode | null;
  platform?: NodeJS.Platform;
}

interface Cli {
  file: string;
  shown: string;
  env: Env;
}

export function createRemoteAccess(options: RemoteAccessOptions) {
  const { env, serverMode } = options;
  const platform = options.platform ?? process.platform;
  const timeoutMs = seconds(env, "TAILSCALE_SECONDS", 10) * 1000;
  let layout: Layout | undefined;

  const readLayout = () => (layout ??= resolveLayout(CLI_ENTRY, env));
  const serviceInstalled = () => platform === "darwin" && existsSync(servicePaths(env).plist);
  const canInstallService = () =>
    serverMode === "terminal" && platform === "darwin" && !serviceInstalled();

  const serviceCommand = (port: number) =>
    `${port === DEFAULT_PORT ? "" : `PORT=${port} `}${installHint(readLayout())}`;

  const clis = (): Cli[] => {
    const configured = env.TAILSCALE_BIN?.trim();
    const cli = { file: bin(env, "TAILSCALE_BIN", "tailscale"), shown: "tailscale", env };
    if (configured || platform !== "darwin") return [cli];
    return [cli, { file: MAC_APP_CLI, shown: MAC_APP_CLI, env: { ...env, TAILSCALE_BE_CLI: "1" } }];
  };

  const inspect = async (port: number): Promise<{ access: TailscaleAccess; cli: Cli | null }> => {
    for (const cli of clis()) {
      const query = (...args: string[]) => run([cli.file, ...args], { env: cli.env, timeoutMs });
      const status = await query("status", "--json", "--peers=false");
      if (status.code === 127) continue;
      const serve = await query("serve", "status", "--json");
      const access =
        status.code === TIMED_OUT
          ? null
          : describeTailscale({
              status: status.code === 0 ? status.stdout : "",
              serve: serve.code === 0 ? serve.stdout : "",
              port,
            });
      if (!access)
        throw new CliError("Couldn't read Tailscale's settings on this host. Try again.");
      return { access, cli };
    }
    return {
      access: {
        state: "missing",
        signedOut: false,
        dnsName: null,
        url: null,
        servePort: port,
        conflict: null,
        exposure: "none",
      },
      cli: null,
    };
  };

  const describe = (
    { access, cli }: Awaited<ReturnType<typeof inspect>>,
    port: number,
    canManage: boolean,
  ): RemoteAccessStatus => {
    const args =
      access.state === "ready" || access.state === "no_https"
        ? enableArgs(port)
        : access.state === "active"
          ? disableArgs(access.servePort)
          : access.state === "conflict"
            ? ["serve", "status"]
            : null;
    return {
      ...access,
      port,
      command: cli && args ? [cli.shown, ...args].join(" ") : null,
      canManage,
      serverMode,
      serviceInstalled: serviceInstalled(),
      serviceCommand: canInstallService() ? serviceCommand(port) : null,
    };
  };

  const status = async (port: number, canManage: boolean): Promise<RemoteAccessStatus> =>
    describe(await inspect(port), port, canManage);

  const setServing = async (port: number, on: boolean): Promise<RemoteAccessResult> => {
    const before = await inspect(port);
    const settled = (error: string | null = null) => ({
      status: describe(before, port, true),
      error,
      adminUrl: null,
    });
    const { access, cli } = before;
    if (!cli) return settled("Tailscale isn't installed on this host.");
    if (access.state === "stopped") return settled("Tailscale isn't connected on this host.");
    if (access.state === "conflict") {
      return settled(
        access.exposure === "none"
          ? `Tailscale already serves ${access.conflict} on port ${access.servePort}.`
          : stillServed(access.servePort),
      );
    }
    if (on === (access.state === "active")) return settled();

    const result = await run(
      [cli.file, ...(on ? enableArgs(port) : disableArgs(access.servePort))],
      {
        env: cli.env,
        timeoutMs,
        stopWhen: hasCompleteAdminUrl,
      },
    );
    const after = await status(port, true);
    const isOff =
      after.exposure === "none" && after.state !== "stopped" && after.state !== "missing";
    if (on ? after.state === "active" : isOff)
      return { status: after, error: null, adminUrl: null };
    if (!on && result.code === 0 && after.exposure !== "none") {
      return { status: after, error: stillServed(after.servePort), adminUrl: null };
    }
    const adminUrl = findAdminUrl(result.stdout) ?? findAdminUrl(result.stderr);
    const reason = result.stderr.trim().slice(0, MAX_ERROR_CHARS);
    const error = adminUrl
      ? "HTTPS is still off. Turn it on from Tailscale's admin page, then try again."
      : result.code === TIMED_OUT
        ? "Tailscale took too long to answer. Try again."
        : `Couldn't turn remote access ${on ? "on" : "off"}. ${reason || "Tailscale didn't say why."}`;
    return { status: after, error, adminUrl };
  };

  const installService = async (port: number): Promise<RemoteAccessResult> => {
    let error: string | null = null;
    if (canInstallService()) {
      try {
        await runService("install", {
          layout: readLayout(),
          env: { ...env, PORT: String(port) },
          platform,
          uid: process.getuid?.() ?? 0,
          execPath: process.execPath,
          out: () => {},
          err: () => {},
        });
      } catch (err) {
        if (!(err instanceof CliError)) throw err;
        error = `Couldn't install the background service. ${err.message.replace(/^service: /, "")}`;
      }
    } else if (!serviceInstalled()) {
      error = "The background service can't be installed from here.";
    }
    return { status: await status(port, true), error, adminUrl: null };
  };

  return {
    status,
    act: (action: RemoteAccessAction, port: number): Promise<RemoteAccessResult> =>
      action === "install-service" ? installService(port) : setServing(port, action === "enable"),
  };
}
