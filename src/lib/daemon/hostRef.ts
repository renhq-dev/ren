import type { RoutedHostClient } from "@ren/client/internal/hosts";
import type { HostSummary, RenAgent, RenWorkspace } from "@ren/client";
import { createContext, type Accessor } from "solid-js";
import { getActiveTranslator, type Translator } from "../i18n/messages.ts";

const HOST_KEY_SEPARATOR = ":";

declare const HOST_KEY_BRAND: unique symbol;
declare const RAW_ID_BRAND: unique symbol;
declare const HOST_ID_BRAND: unique symbol;

export type HostKey = string & { readonly [HOST_KEY_BRAND]: true };
export type RawId = string & { readonly [RAW_ID_BRAND]: true };
export type HostId = string & { readonly [HOST_ID_BRAND]: true };

export type HostKeyInput = string & {
  readonly [RAW_ID_BRAND]?: never;
  readonly [HOST_ID_BRAND]?: never;
};
export type RawIdInput = string & {
  readonly [HOST_KEY_BRAND]?: never;
  readonly [HOST_ID_BRAND]?: never;
};
export type HostIdInput = string & {
  readonly [HOST_KEY_BRAND]?: never;
  readonly [RAW_ID_BRAND]?: never;
};

export type HostConnection = Pick<RoutedHostClient, "daemon" | "api">;

export interface ParsedHostKey {
  hostId: HostId | null;
  rawId: RawId;
}

const brandHostKey = (value: string): HostKey => value as HostKey;
const brandRawId = (value: string): RawId => value as RawId;
const brandHostId = (value: string): HostId => value as HostId;

export function asHostId(id: HostIdInput): HostId {
  return brandHostId(id);
}

export function asRawId(id: RawIdInput): RawId {
  return brandRawId(id);
}

export interface HostInfo extends Pick<HostSummary, "status" | "enabled" | "nextRetryAt"> {
  hostId: string;
  label: string;
  isPrimary: boolean;
}

export function toHostKey(
  hostId: HostIdInput | null | undefined,
  threadId: RawIdInput,
  primaryHostId?: HostIdInput | null,
): HostKey {
  const cleanThread = threadId.trim();
  const cleanHostId = hostId?.trim() || null;
  if (!cleanHostId || cleanHostId === primaryHostId?.trim()) {
    return brandHostKey(cleanThread);
  }
  return brandHostKey(`${cleanHostId}${HOST_KEY_SEPARATOR}${cleanThread}`);
}

export const PrimaryHostContext = createContext<Accessor<string | null>>(() => null);

export function senderThreadKey(
  message: { senderId: RawIdInput | null; senderServerId?: HostIdInput },
  ownerHostId: HostIdInput | null | undefined,
  primaryHostId: HostIdInput | null | undefined,
): HostKey | null {
  if (!message.senderId) return null;
  const origin = primaryHostId && message.senderServerId ? message.senderServerId : ownerHostId;
  return toHostKey(origin, message.senderId, primaryHostId);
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

export function hostDisplayLabel(
  host: {
    label?: string | null;
    targetDescription?: string | null;
    serverId?: string | null;
    registrationId?: string | null;
  },
  translator: Translator = getActiveTranslator(),
): string {
  return (
    host.label?.trim() ||
    host.targetDescription?.trim() ||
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
  const cleanHostId = hostId?.trim() || null;
  if (!cleanHostId || cleanHostId === primaryHostId?.trim()) {
    return thread;
  }
  const id = toHostKey(cleanHostId, thread.id, primaryHostId);
  const locationId = thread.workspaceId
    ? toHostKey(cleanHostId, thread.workspaceId, primaryHostId)
    : thread.workspaceId;
  return { ...thread, id, workspaceId: locationId };
}

export function scopeRemoteLocation(
  location: RenWorkspace,
  hostId: HostIdInput | null | undefined,
  primaryHostId?: HostIdInput | null,
): RenWorkspace {
  const cleanHostId = hostId?.trim() || null;
  if (!cleanHostId || cleanHostId === primaryHostId?.trim()) {
    return location;
  }
  return {
    ...location,
    id: toHostKey(cleanHostId, location.id, primaryHostId),
  };
}

export function contentHostId(
  el:
    | { closest(selector: string): { getAttribute(name: string): string | null } | null }
    | null
    | undefined,
): HostId | null | undefined {
  const scope = el?.closest("[data-host-id]");
  if (!scope) return undefined;
  const value = scope.getAttribute("data-host-id");
  return value ? brandHostId(value) : null;
}
