import type { RoutedHostClient } from "@ren/client/internal/hosts";
import type { HostSummary, RenAgent, RenWorkspace } from "@ren/client";
import { getActiveTranslator, type Translator } from "../i18n/messages.ts";

const HOST_KEY_SEPARATOR = ":";

declare const ID_KIND: unique symbol;

type Id<Kind extends string> = string & { readonly [ID_KIND]: Kind };
type IdInput<Kind extends string> = string & { readonly [ID_KIND]?: Kind };

export type HostKey = Id<"hostKey">;
export type RawId = Id<"raw">;
export type HostId = Id<"host">;
export type RegistrationId = Id<"registration">;

export type HostKeyInput = IdInput<"hostKey">;
export type RawIdInput = IdInput<"raw">;
export type HostIdInput = IdInput<"host">;
export type RegistrationIdInput = IdInput<"registration">;

export type HostConnection = Pick<RoutedHostClient, "daemon" | "api">;

export interface ParsedHostKey {
  hostId: HostId | null;
  rawId: RawId;
}

export const asHostKey = (value: HostKeyInput): HostKey => value as HostKey;
const brandRawId = (value: string): RawId => value as RawId;
const brandHostId = (value: string): HostId => value as HostId;

export function asRegistrationId(id: RegistrationIdInput): RegistrationId {
  return id as RegistrationId;
}

export function asHostId(id: HostIdInput): HostId {
  return brandHostId(id);
}

export function asRawId(id: RawIdInput): RawId {
  return brandRawId(id);
}

export type HostInfo = Pick<HostSummary, "status" | "enabled" | "nextRetryAt"> & {
  label: string;
} & ({ isPrimary: true; hostId: HostId | null } | { isPrimary: false; hostId: HostId });

export function relativeHost(id: HostIdInput | null, selfId?: HostIdInput | null): HostId | null {
  const host = id?.trim();
  return host && host !== selfId?.trim() ? brandHostId(host) : null;
}

export function toHostKey(
  hostId: HostIdInput | null | undefined,
  threadId: RawIdInput,
  primaryHostId?: HostIdInput | null,
): HostKey {
  return encodeHostKey(relativeHost(hostId ?? null, primaryHostId), threadId);
}

function encodeHostKey(host: HostId | null, id: RawIdInput): HostKey {
  return asHostKey(host ? `${host}${HOST_KEY_SEPARATOR}${id.trim()}` : id.trim());
}

export function senderOrigin(
  message: { senderServerId?: HostIdInput },
  ownerHostId: HostIdInput | null | undefined,
  primaryHostId: HostIdInput | null | undefined,
): HostId | null | undefined {
  if (message.senderServerId && !primaryHostId) return undefined;
  return relativeHost(message.senderServerId || ownerHostId || null, primaryHostId);
}

export function senderThreadKey(
  message: { senderId: RawIdInput | null; senderServerId?: HostIdInput },
  ownerHostId: HostIdInput | null | undefined,
  primaryHostId: HostIdInput | null | undefined,
): HostKey | null {
  if (!message.senderId) return null;
  const origin = senderOrigin(message, ownerHostId, primaryHostId);
  return origin === undefined ? null : encodeHostKey(origin, message.senderId);
}

export function parseHostKey(key: HostKeyInput): ParsedHostKey {
  const idx = key.indexOf(HOST_KEY_SEPARATOR);
  if (idx > 0 && idx < key.length - 1) {
    return {
      hostId: brandHostId(key.slice(0, idx)),
      rawId: brandRawId(key.slice(idx + 1)),
    };
  }
  return { hostId: null, rawId: brandRawId(key) };
}

export function isRemoteHostKey(key: HostKeyInput | null | undefined): boolean {
  if (!key) return false;
  return parseHostKey(key).hostId !== null;
}

export function rawIdFromKey(key: HostKeyInput): RawId {
  return parseHostKey(key).rawId;
}

export function hostIdFromKey(key: HostKeyInput | null | undefined): HostId | null {
  if (!key) return null;
  return parseHostKey(key).hostId;
}

export function crossHostLabel(
  threadKey: HostKeyInput,
  anchorKey: HostKeyInput | null | undefined,
  hostLabelFor: (hostId: HostId | null) => string | null,
): string | null {
  const hostId = hostIdFromKey(threadKey);
  return hostId === hostIdFromKey(anchorKey) ? null : hostLabelFor(hostId);
}

export function effectiveMultiHost(
  hostId: HostIdInput | null | undefined,
  multiHostActive: boolean,
  anchorHostId?: HostIdInput | null,
): boolean {
  return Boolean(hostId || anchorHostId || multiHostActive);
}

const KNOWN_NETWORK_SCHEME_RE = /^(?:wss?|https?|tcp|ssh):\/\//i;
const ANY_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

export function formatHostTargetLabel(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  if (/^unix:\/\//i.test(trimmed)) {
    const socketPath = trimmed.replace(/^unix:\/\//i, "").trim();
    return socketPath || trimmed;
  }
  if (/^pipe:\/\//i.test(trimmed) || /^\\\\\.\\pipe\\/i.test(trimmed)) {
    const pipeName = trimmed
      .replace(/^pipe:\/\//i, "")
      .replace(/^\\\\\.\\pipe\\/i, "")
      .trim();
    return pipeName || trimmed;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("~/")) {
    return trimmed;
  }
  const isSshCommand = /^ssh\s+/i.test(trimmed);
  const hasNetworkScheme = KNOWN_NETWORK_SCHEME_RE.test(trimmed);
  if (!isSshCommand && !hasNetworkScheme && ANY_SCHEME_RE.test(trimmed)) {
    return trimmed;
  }
  const stripped = (
    isSshCommand
      ? trimmed.replace(/^ssh\s+/i, "").trim()
      : hasNetworkScheme
        ? trimmed.replace(KNOWN_NETWORK_SCHEME_RE, "")
        : trimmed
  ).replace(/\s+\(daemon port \d+\)$/i, "");
  const authority = stripped.split(/[/?#]/, 1)[0] ?? "";
  const at = authority.lastIndexOf("@");
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  if (
    !isSshCommand &&
    !hasNetworkScheme &&
    !hostPort.startsWith("[") &&
    hostPort.includes(":") &&
    !/^[^:]+:\d+$/.test(hostPort)
  ) {
    return trimmed;
  }
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(hostPort);
  const host = (bracketed?.[1] ?? hostPort.replace(/:\d+$/, ""))
    .replace(/\.$/, "")
    .replace(/\.tail[a-f0-9]+\.ts\.net$/i, "")
    .replace(/\.local$/i, "")
    .trim();
  return host || trimmed;
}

export function hostTargetDetail(host: {
  label?: string | null;
  hostname?: string | null;
  targetDescription?: string | null;
}): string | null {
  const raw = host.targetDescription?.trim();
  if (!raw || host.label?.trim() || host.hostname?.trim()) return null;
  const normalized = formatHostTargetLabel(raw);
  return normalized && normalized !== raw ? raw : null;
}

export function hostDisplayLabel(
  host: {
    label?: string | null;
    hostname?: string | null;
    targetDescription?: string | null;
    serverId?: HostIdInput | null;
    registrationId?: RegistrationIdInput | null;
  },
  translator: Translator = getActiveTranslator(),
): string {
  return (
    host.label?.trim() ||
    host.hostname?.trim() ||
    formatHostTargetLabel(host.targetDescription) ||
    host.serverId?.trim() ||
    host.registrationId?.trim() ||
    translator.t("locations.host.fallbackName")
  );
}

export function scopeRemoteThread(
  thread: RenAgent,
  hostId: HostIdInput | null | undefined,
  primaryHostId?: HostIdInput | null,
): RenAgent {
  const host = relativeHost(hostId ?? null, primaryHostId);
  if (!host) return thread;
  const id = encodeHostKey(host, thread.id);
  const locationId = thread.workspaceId
    ? encodeHostKey(host, thread.workspaceId)
    : thread.workspaceId;
  return { ...thread, id, workspaceId: locationId };
}

export function scopeRemoteLocation(
  location: RenWorkspace,
  hostId: HostIdInput | null | undefined,
  primaryHostId?: HostIdInput | null,
): RenWorkspace {
  const host = relativeHost(hostId ?? null, primaryHostId);
  return host ? { ...location, id: encodeHostKey(host, location.id) } : location;
}

export function worktreeSetupHostId(
  host: HostInfo | null | undefined,
  threadId: HostKeyInput | null | undefined,
  remote: boolean,
): HostId | null | undefined {
  if (host && !host.isPrimary) return host.hostId;
  return hostIdFromKey(threadId) ?? (remote ? undefined : null);
}

export function contentHostAttr(host: HostIdInput | null): string {
  return host ?? "";
}

export function optionalContentHostAttr(host: HostIdInput | null | undefined): string | undefined {
  return host === undefined ? undefined : contentHostAttr(host);
}

export function contentHostId(
  el:
    | { closest(selector: string): { getAttribute(name: string): string | null } | null }
    | null
    | undefined,
): HostId | null | undefined {
  const value = el?.closest("[data-host-id]")?.getAttribute("data-host-id");
  if (value == null) return undefined;
  return value ? brandHostId(value) : null;
}
