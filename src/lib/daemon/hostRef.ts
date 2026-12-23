import type { HostSummary, RenAgent, RenWorkspace } from "@ren/client";
import { createContext, type Accessor } from "solid-js";

const HOST_KEY_SEPARATOR = ":";

interface ParsedHostKey {
  hostId: string | null;
  rawId: string;
}

export interface HostInfo extends Pick<HostSummary, "status" | "enabled" | "nextRetryAt"> {
  hostId: string;
  label: string;
  isPrimary: boolean;
}

export function toHostKey(
  hostId: string | null | undefined,
  threadId: string,
  primaryHostId?: string | null,
): string {
  const cleanThread = threadId.trim();
  const cleanHostId = hostId?.trim() || null;
  if (!cleanHostId || (primaryHostId && cleanHostId === primaryHostId.trim())) {
    return cleanThread;
  }
  return `${cleanHostId}${HOST_KEY_SEPARATOR}${cleanThread}`;
}

export const PrimaryHostContext = createContext<Accessor<string | null>>(() => null);

export function senderThreadKey(
  message: { senderId: string | null; senderServerId?: string },
  ownerHostId: string | null | undefined,
  primaryHostId: string | null | undefined,
): string | null {
  if (!message.senderId) return null;
  const origin = primaryHostId && message.senderServerId ? message.senderServerId : ownerHostId;
  return toHostKey(origin, message.senderId, primaryHostId);
}

export function parseHostKey(key: string): ParsedHostKey {
  const idx = key.indexOf(HOST_KEY_SEPARATOR);
  if (idx > 0 && idx < key.length - 1) {
    return {
      hostId: key.slice(0, idx),
      rawId: key.slice(idx + 1),
    };
  }
  return { hostId: null, rawId: key };
}

export function isRemoteHostKey(key: string | null | undefined): boolean {
  if (!key) return false;
  return parseHostKey(key).hostId !== null;
}

export function rawIdFromKey(key: string): string {
  return parseHostKey(key).rawId;
}

export function hostIdFromKey(key: string | null | undefined): string | null {
  if (!key) return null;
  return parseHostKey(key).hostId;
}

export function crossHostLabel(
  threadKey: string,
  anchorKey: string | null | undefined,
  hostLabelFor: (hostId: string | null) => string | null,
): string | null {
  const hostId = hostIdFromKey(threadKey);
  return hostId === hostIdFromKey(anchorKey) ? null : hostLabelFor(hostId);
}

export function hostDisplayLabel(host: {
  label?: string | null;
  targetDescription?: string | null;
  serverId?: string | null;
  registrationId?: string | null;
}): string {
  return (
    host.label?.trim() ||
    host.targetDescription?.trim() ||
    host.serverId?.trim() ||
    host.registrationId?.trim() ||
    "Host"
  );
}

export function scopeRemoteThread(
  thread: RenAgent,
  hostId: string | null | undefined,
  primaryHostId?: string | null,
): RenAgent {
  const cleanHostId = hostId?.trim() || null;
  if (!cleanHostId || (primaryHostId && cleanHostId === primaryHostId.trim())) {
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
  hostId: string | null | undefined,
  primaryHostId?: string | null,
): RenWorkspace {
  const cleanHostId = hostId?.trim() || null;
  if (!cleanHostId || (primaryHostId && cleanHostId === primaryHostId.trim())) {
    return location;
  }
  return {
    ...location,
    id: toHostKey(cleanHostId, location.id, primaryHostId),
  };
}

export function contentHostId(
  el: Pick<Element, "closest"> | null | undefined,
): string | null | undefined {
  const scope = el?.closest("[data-host-id]");
  return scope ? scope.getAttribute("data-host-id") || null : undefined;
}
