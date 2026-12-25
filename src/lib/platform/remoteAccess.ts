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

const ADMIN_URL_EXACT_RE = /^https:\/\/login\.tailscale\.com\/[^\s"'<>]+$/;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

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

function adminAddress(value: unknown): string | null {
  const address = text(value);
  return address && ADMIN_URL_EXACT_RE.test(address) ? address : null;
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
  return { status, error: text(body.error), adminUrl: adminAddress(body.adminUrl) };
}
