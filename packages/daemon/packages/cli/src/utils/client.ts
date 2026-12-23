import { hostname } from "node:os";
import { createHostClient, parseHostTarget } from "@ren/client/node";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import type { HelloClientInfo, HelloClientPlatform } from "@ren/protocol/daemon-clients";
import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import {
  waitForDaemonReady,
  resolveRenHome,
  type DaemonInstance,
} from "@ren/server/daemon-files";
import { describeDaemonTarget, type DaemonTarget } from "./daemon-target.js";
export type { DaemonTarget } from "./daemon-target.js";
import { getOrCreateCliClientId } from "./client-id.js";
import { resolveCliVersion } from "../version.js";

export const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

export interface ConnectOptions {
  target: DaemonTarget;
  timeout?: number;
  instance?: DaemonInstance;
}
export function resolveClientRenHome(
  target: DaemonTarget,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return target.kind === "instance" ? target.home : resolveRenHome(env);
}
export function getDaemonHost(options: ConnectOptions): string {
  return describeDaemonTarget(options.target);
}

export function buildDaemonConnectionCommandError(options: ConnectOptions & { error: unknown }) {
  const error = options.error;
  let message = error instanceof Error ? error.message : String(error);
  if (error && typeof error === "object" && "message" in error) message = String(error.message);
  if (options.target.kind === "endpoint")
    message = message.replaceAll(options.target.host, describeDaemonTarget(options.target));
  let code = "DAEMON_UNREACHABLE";
  if (typeof error === "object" && error !== null && "code" in error) code = String(error.code);
  else if (message === "Password required") code = "AUTH_REQUIRED";
  else if (message === "Incorrect password") code = "AUTH_FAILED";
  return {
    code,
    message: message.startsWith("Cannot connect to daemon at ")
      ? message
      : `Cannot connect to daemon at ${describeDaemonTarget(options.target)}: ${message}`,
    details: describeConnectionRemedy(code, options.target, message),
  };
}

function describeConnectionRemedy(code: string, target: DaemonTarget, message: string): string {
  if (code === "AUTH_REQUIRED")
    return "The daemon requires a password. Set REN_DAEMON_PASSWORD and retry.";
  if (code === "AUTH_FAILED")
    return "The daemon rejected the password. Check REN_DAEMON_PASSWORD and retry.";
  if (target.kind === "instance")
    return `Start with: ren-daemon daemon start --home ${JSON.stringify(target.home)}`;
  const tlsUrl =
    message === "Unexpected server response: 400" ? tlsUrlForBareHost(target.host.trim()) : null;
  if (tlsUrl)
    return `The endpoint returned HTTP 400 to a plaintext WebSocket request. If this endpoint uses TLS, use ${tlsUrl}.`;
  return "Check the selected endpoint and credentials. SSH transport does not install or start the daemon.";
}

function tlsUrlForBareHost(host: string): string | null {
  if (host.includes("://")) return null;
  try {
    const parsed = parseHostTarget(host);
    if (parsed.kind !== "socket" || parsed.socketPath) return null;
    const url = new URL(parsed.url);
    const port = url.port || "80";
    url.protocol = "wss:";
    url.port = port;
    return url.toString();
  } catch {
    return null;
  }
}

export function resolveDaemonPassword(host: string): string | undefined {
  const fromUri = parseHostTarget(host).password;
  if (fromUri) return fromUri;
  const fromEnv = process.env.REN_DAEMON_PASSWORD;
  return fromEnv && fromEnv.length > 0 ? fromEnv : undefined;
}

function mapNodePlatform(platform: NodeJS.Platform): HelloClientPlatform {
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  if (platform === "win32") return "windows";
  return "unknown";
}

function mapNodeOsName(platform: NodeJS.Platform): string | undefined {
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  if (platform === "win32") return "Windows";
  return undefined;
}

function resolveCliClientInfo(): HelloClientInfo {
  const name = hostname()
    .replace(/\.local$/i, "")
    .trim()
    .slice(0, 128);
  const osName = mapNodeOsName(process.platform);
  return {
    appKind: "cli",
    platform: mapNodePlatform(process.platform),
    ...(name ? { name } : {}),
    ...(osName ? { osName } : {}),
  };
}

async function connectSelectedDaemon(options: ConnectOptions): Promise<DaemonClient> {
  const timeout = options.timeout ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const home = resolveClientRenHome(options.target);
  // COMPAT(ownerIpc): added in v0.21.4, remove after 2027-06-15.
  // Already running pre-IPC supervisors publish only listen (no ownerEndpoint).
  // Never retry a failed owner socket over TCP.
  const target =
    options.target.kind === "instance"
      ? await waitForDaemonReady(home, { timeoutMs: timeout, instance: options.instance })
      : { listen: options.target.host, ownerEndpoint: undefined };
  const host = target.ownerEndpoint ?? target.listen;
  const password = target.ownerEndpoint ? undefined : resolveDaemonPassword(host);
  const client = createHostClient(host, {
    clientId: await getOrCreateCliClientId(home),
    clientType: "cli",
    clientInfo: resolveCliClientInfo(),
    appVersion: resolveCliVersion(),
    capabilities: {
      [CLIENT_CAPS.projectlessWorkspaces]: true,
      [CLIENT_CAPS.workspaceArchiveWarnings]: true,
    },
    ...(password ? { password } : {}),
    connectTimeoutMs: timeout,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function connectToDaemon(options: ConnectOptions): Promise<DaemonClient> {
  try {
    return await connectSelectedDaemon(options);
  } catch (error) {
    throw buildDaemonConnectionCommandError({ ...options, error });
  }
}

/**
 * Try to connect to the daemon, returns null if connection fails
 */
export async function tryConnectToDaemon(options: ConnectOptions): Promise<DaemonClient | null> {
  try {
    return await connectToDaemon(options);
  } catch {
    return null;
  }
}

/** Minimal agent type for ID resolution */
interface AgentLike {
  id: string;
  title?: string | null;
}

const FULL_AGENT_UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Resolve an agent ID from a partial ID or name.
 * Supports:
 * - Full ID match
 * - Prefix match (first N characters)
 * - Title/name match (case-insensitive)
 *
 * Returns the full agent ID if found, null otherwise.
 */
export function resolveAgentId(idOrName: string, agents: AgentLike[]): string | null {
  const matches = matchAgents(idOrName, agents);
  return matches.length === 1 ? matches[0]!.id : null;
}

export function matchAgents<T extends AgentLike>(idOrName: string, agents: T[]): T[] {
  if (!idOrName) return [];
  const query = idOrName.toLowerCase();
  const exact = agents.filter((agent) => agent.id.toLowerCase() === query);
  if (exact.length || FULL_AGENT_UUID_PATTERN.test(query)) return exact;

  const prefixes = agents.filter((agent) => agent.id.toLowerCase().startsWith(query));
  if (prefixes.length) return prefixes;

  const titles = agents.filter((agent) => agent.title?.toLowerCase() === query);
  if (titles.length) return titles;
  return agents.filter((agent) => agent.title?.toLowerCase().includes(query));
}
