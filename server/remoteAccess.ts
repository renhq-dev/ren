import { existsSync } from "node:fs";
import type { ServerMode } from "../src/lib/platform/devServer.ts";
import type {
  RemoteAccessAction,
  RemoteAccessResult,
  RemoteAccessStatus,
  TailscaleAccess,
} from "../src/lib/platform/remoteAccess.ts";
import { isRecord } from "../src/lib/records.ts";
import {
  bin,
  CLI_ENTRY,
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
const ADMIN_URL_CANDIDATE_RE =
  /(?:^|[\s"'(<[])(https:\/\/login\.tailscale\.com\/[^\s"'<>\\`]+)(?=\s)/g;
const DNS_NAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const MAX_SECTION_DEPTH = 16;

const stillServed = (port: number) =>
  `Tailscale's settings for port ${port} still point to ren's port.`;

function parseTcpPort(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

function isValidAdminUrl(candidate: string): boolean {
  if (hasControlOrBackslash(candidate)) return false;
  try {
    const parsed = new URL(candidate);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "login.tailscale.com" &&
      parsed.port === "" &&
      parsed.username === "" &&
      parsed.password === "" &&
      (parsed.pathname.length > 1 || parsed.search.length > 1)
    );
  } catch {
    return false;
  }
}

function extractAdminUrl(output: string): string | null {
  for (const match of output.matchAll(ADMIN_URL_CANDIDATE_RE)) {
    const candidate = match[1];
    if (candidate && isValidAdminUrl(candidate)) return candidate;
  }
  return null;
}

export function findAdminUrl(output: string): string | null {
  return extractAdminUrl(`${output}\n`);
}

export function hasCompleteAdminUrl(output: string): boolean {
  return extractAdminUrl(output) !== null;
}

function enableArgs(port: number): string[] {
  return ["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${port}`];
}

function disableArgs(servePort: number): string[] {
  return ["serve", `--https=${servePort}`, "off"];
}

const parseJson = (text: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

function splitHostPort(key: string): { host: string; port: number } | null {
  const colon = key.lastIndexOf(":");
  if (colon <= 0) return null;
  const port = parseTcpPort(key.slice(colon + 1));
  return port !== null ? { host: key.slice(0, colon), port } : null;
}

type SectionKind = "node" | "foreground" | "service";

interface Section {
  kind: SectionKind;
  config: Record<string, unknown>;
}

interface Endpoint {
  kind: SectionKind;
  host: string | null;
  port: number;
  secure: boolean;
  routes: { mount: string; target: string; proxied: boolean; plain: boolean }[];
}

const DEFAULT_PORTS: Partial<Record<string, number>> = {
  "http:": 80,
  "https:": 443,
  "https+insecure:": 443,
};

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

function readSections(
  config: Record<string, unknown>,
  kind: SectionKind = "node",
  depth = 0,
): Section[] {
  if (depth >= MAX_SECTION_DEPTH) return [{ kind, config }];
  const nested = (value: unknown, nestedKind: SectionKind) =>
    Object.values(record(value)).flatMap((section) =>
      readSections(record(section), nestedKind, depth + 1),
    );
  return [
    { kind, config },
    ...nested(config.Foreground, "foreground"),
    ...nested(config.Services, "service"),
  ];
}

function readEndpoints({ kind, config }: Section): Endpoint[] {
  const tcp = record(config.TCP);
  const sites = Object.entries(record(config.Web)).flatMap(([key, site]) => {
    const address = splitHostPort(key);
    if (!address) return [];
    const routes = Object.entries(record(record(site).Handlers)).map(([mount, handler]) => {
      const { Proxy: proxy, Path: path } = record(handler);
      const target = text(proxy) ?? text(path) ?? "another page";
      return {
        mount,
        target,
        proxied: text(proxy) !== null,
        plain: proxy === target && Object.keys(record(handler)).length === 1,
      };
    });
    const tcpEntry = Object.hasOwn(tcp, String(address.port)) ? tcp[address.port] : undefined;
    return [{ kind, ...address, secure: record(tcpEntry).HTTPS === true, routes }];
  });
  const forwards = Object.entries(tcp).flatMap(([rawPort, handler]) => {
    const port = parseTcpPort(rawPort);
    if (port === null) return [];
    const { HTTP: http, HTTPS: https, TCPForward: forward } = record(handler);
    if (http === true || https === true) return [];
    const target = text(forward);
    const routes = [
      { mount: "/", target: target ?? "another service", proxied: target !== null, plain: false },
    ];
    return [{ kind, host: null, port, secure: false, routes }];
  });
  return [...sites, ...forwards];
}

function mayReachPort(target: string, port: number): boolean {
  if (/^\d+$/.test(target)) return Number(target) === port;
  if (target.startsWith("unix:")) return false;
  const address = target.includes("://") ? target : `http://${target}`;
  if (!URL.canParse(address)) return true;
  const url = new URL(address);
  const targetPort = url.port !== "" ? Number(url.port) : DEFAULT_PORTS[url.protocol];
  return targetPort === undefined || targetPort === port;
}

function parseServeConfig(output: string): Record<string, unknown> | null {
  return output.trim() === "null" ? {} : parseJson(output);
}

export function describeTailscale(input: {
  status: string;
  serve: string;
  port: number;
}): TailscaleAccess | null {
  const { port } = input;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const base = {
    signedOut: false,
    dnsName: null,
    url: null,
    servePort: port,
    conflict: null,
    exposure: "none" as const,
  };
  const status = parseJson(input.status);
  if (status?.BackendState !== "Running") {
    return { ...base, state: "stopped", signedOut: status?.BackendState === "NeedsLogin" };
  }
  const serve = parseServeConfig(input.serve);
  if (!serve) return null;
  const dnsName = text(record(status.Self).DNSName)?.replace(/\.$/, "");
  if (!dnsName || dnsName.length > 253 || !DNS_NAME_RE.test(dnsName)) return null;
  const sections = readSections(serve);
  const funnelPorts = new Set(
    sections
      .flatMap(({ config }) => Object.entries(record(config.AllowFunnel)))
      .flatMap(([key, allowed]) => (allowed === true ? (splitHostPort(key)?.port ?? []) : [])),
  );
  const isPublic = (endpoint: Endpoint) => funnelPorts.has(endpoint.port);
  const endpoints = sections.flatMap(readEndpoints);
  const onHostPort = (listenPort: number) =>
    endpoints.filter((endpoint) => endpoint.kind !== "service" && endpoint.port === listenPort);
  const serving = endpoints.filter(({ routes }) =>
    routes.some((route) => route.proxied && mayReachPort(route.target, port)),
  );
  const publicly = serving.find(isPublic);
  const exposure = publicly ? "public" : serving.length > 0 ? "tailnet" : "none";
  const roots = new Set(
    ["127.0.0.1", "localhost"].flatMap((host) => [
      `http://${host}:${port}`,
      `http://${host}:${port}/`,
    ]),
  );
  const mine = serving.filter(
    (endpoint) =>
      endpoint.kind === "node" &&
      endpoint.host === dnsName &&
      endpoint.secure &&
      onHostPort(endpoint.port).length === 1 &&
      endpoint.routes.length === 1 &&
      endpoint.routes.every(
        ({ mount, target, plain }) => mount === "/" && plain && roots.has(target),
      ),
  );
  const active =
    mine.find(isPublic) ?? mine.find((endpoint) => endpoint.port === port) ?? mine.at(0);
  if (active) {
    const suffix = active.port === 443 ? "" : `:${active.port}`;
    return {
      ...base,
      state: "active",
      dnsName,
      url: `https://${dnsName}${suffix}`,
      servePort: active.port,
      exposure,
    };
  }
  const blocker = publicly ?? serving.at(0) ?? onHostPort(port).at(0);
  if (blocker) {
    const conflict = blocker.routes.at(0)?.target ?? "another page";
    return { ...base, state: "conflict", dnsName, conflict, servePort: blocker.port, exposure };
  }
  const https = Array.isArray(status.CertDomains) && status.CertDomains.length > 0;
  return { ...base, state: https ? "ready" : "no_https", dnsName };
}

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

function tailscaleClis(env: Env, platform: NodeJS.Platform): Cli[] {
  const configured = env.TAILSCALE_BIN?.trim();
  const cli = { file: bin(env, "TAILSCALE_BIN", "tailscale"), shown: "tailscale", env };
  if (configured || platform !== "darwin") return [cli];
  return [cli, { file: MAC_APP_CLI, shown: MAC_APP_CLI, env: { ...env, TAILSCALE_BE_CLI: "1" } }];
}

export async function inspectTailscale(
  env: Env,
  port: number,
  platform: NodeJS.Platform = process.platform,
): Promise<{ access: TailscaleAccess; cli: Cli | null } | null> {
  const timeoutMs = seconds(env, "TAILSCALE_SECONDS", 10) * 1000;
  for (const cli of tailscaleClis(env, platform)) {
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
    if (!access) return null;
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

  const inspect = async (port: number): Promise<{ access: TailscaleAccess; cli: Cli | null }> => {
    const result = await inspectTailscale(env, port, platform);
    if (!result) throw new CliError("Couldn't read Tailscale's settings on this host. Try again.");
    return result;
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
