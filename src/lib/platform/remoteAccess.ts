import { isRecord } from "../records.ts";
import { SERVER_MODES, type ServerMode } from "./devServer.ts";

export const REMOTE_ACCESS_URL = "/api/remote-access";

const REMOTE_ACCESS_STATES = [
  "missing",
  "stopped",
  "no_https",
  "ready",
  "active",
  "conflict",
] as const;
type RemoteAccessState = (typeof REMOTE_ACCESS_STATES)[number];

const EXPOSURES = ["none", "tailnet", "public"] as const;
type Exposure = (typeof EXPOSURES)[number];

const REMOTE_ACCESS_ACTIONS = ["enable", "disable", "install-service"] as const;
export type RemoteAccessAction = (typeof REMOTE_ACCESS_ACTIONS)[number];

export interface TailscaleAccess {
  state: RemoteAccessState;
  signedOut: boolean;
  dnsName: string | null;
  url: string | null;
  servePort: number;
  conflict: string | null;
  exposure: Exposure;
}

export interface RemoteAccessStatus extends TailscaleAccess {
  port: number;
  command: string | null;
  canManage: boolean;
  serverMode: ServerMode | null;
  serviceInstalled: boolean;
  serviceCommand: string | null;
}

export interface RemoteAccessResult {
  status: RemoteAccessStatus;
  error: string | null;
  adminUrl: string | null;
}

const ADMIN_URL_RE = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+(?=\s)/;

export function findAdminUrl(output: string): string | null {
  return ADMIN_URL_RE.exec(`${output}\n`)?.[0] ?? null;
}

export function hasCompleteAdminUrl(output: string): boolean {
  return ADMIN_URL_RE.test(output);
}

export function enableArgs(port: number): string[] {
  return ["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${port}`];
}

export function disableArgs(servePort: number): string[] {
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
  const port = Number(key.slice(colon + 1));
  return colon > 0 && Number.isInteger(port) && port > 0
    ? { host: key.slice(0, colon), port }
    : null;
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

function readSections(config: Record<string, unknown>, kind: SectionKind = "node"): Section[] {
  const nested = (value: unknown, nestedKind: SectionKind) =>
    Object.values(record(value)).flatMap((section) => readSections(record(section), nestedKind));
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
    return [{ kind, ...address, secure: record(tcp[address.port]).HTTPS === true, routes }];
  });
  const forwards = Object.entries(tcp).flatMap(([port, handler]) => {
    const { HTTP: http, HTTPS: https, TCPForward: forward } = record(handler);
    if (http === true || https === true) return [];
    const target = text(forward);
    const routes = [
      { mount: "/", target: target ?? "another service", proxied: target !== null, plain: false },
    ];
    return [{ kind, host: null, port: Number(port), secure: false, routes }];
  });
  return [...sites, ...forwards];
}

function mayReachPort(target: string, port: number): boolean {
  if (/^\d+$/.test(target)) return Number(target) === port;
  if (target.startsWith("unix:")) return false;
  const address = target.includes("://") ? target : `http://${target}`;
  if (!URL.canParse(address)) return true;
  const url = new URL(address);
  const targetPort = Number(url.port) || DEFAULT_PORTS[url.protocol];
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
  if (!dnsName) return null;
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

export function parseRemoteAccessAction(body: unknown): RemoteAccessAction | null {
  const action = isRecord(body) ? body.action : null;
  return REMOTE_ACCESS_ACTIONS.find((known) => known === action) ?? null;
}

const isPort = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535;

function ownAddress(value: unknown, dnsName: string | null): string | null {
  const address = text(value);
  if (!address || !URL.canParse(address)) return null;
  const { protocol, hostname, origin } = new URL(address);
  return protocol === "https:" && hostname === dnsName ? origin : null;
}

export function parseRemoteAccessStatus(body: unknown): RemoteAccessStatus | null {
  if (!isRecord(body)) return null;
  const state = REMOTE_ACCESS_STATES.find((known) => known === body.state);
  if (!state || !isPort(body.port) || !isPort(body.servePort)) return null;
  const dnsName = text(body.dnsName);
  return {
    state,
    signedOut: body.signedOut === true,
    dnsName,
    url: ownAddress(body.url, dnsName),
    servePort: body.servePort,
    conflict: text(body.conflict),
    exposure: EXPOSURES.find((known) => known === body.exposure) ?? "none",
    port: body.port,
    command: text(body.command),
    canManage: body.canManage === true,
    serverMode: SERVER_MODES.find((known) => known === body.serverMode) ?? null,
    serviceInstalled: body.serviceInstalled === true,
    serviceCommand: text(body.serviceCommand),
  };
}

export function parseRemoteAccessResult(body: unknown): RemoteAccessResult | null {
  if (!isRecord(body)) return null;
  const status = parseRemoteAccessStatus(body.status);
  if (!status) return null;
  return { status, error: text(body.error), adminUrl: findAdminUrl(text(body.adminUrl) ?? "") };
}
