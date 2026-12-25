import type { HostSummary } from "@ren/client";
import { errorText } from "../errorText";
import { isNewerVersion } from "../platform/releaseCheck";
import { hostDisplayLabel } from "./hostRef";

export interface HostFact {
  label: string;
  value: string;
  detail?: string;
  mono?: boolean;
  danger?: boolean;
}

export type HostStatusTone =
  | "online"
  | "connecting"
  | "retrying"
  | "offline"
  | "disabled"
  | "error";

interface HostStatusPresentation {
  tone: HostStatusTone;
  label: string;
}

export function formatRetryCountdown(
  nextRetryAt: string | null | undefined,
  nowMs: number,
): string | null {
  if (!nextRetryAt) return null;
  const targetMs = Date.parse(nextRetryAt);
  if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return null;
  const diffSec = Math.ceil((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return null;
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const remSec = diffSec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export function describeHostStatus(
  host: Pick<HostSummary, "status" | "enabled" | "nextRetryAt">,
  nowMs: number,
): HostStatusPresentation {
  if (!host.enabled || host.status === "disabled") {
    return { tone: "disabled", label: "Disabled" };
  }
  if (host.status === "online") {
    return { tone: "online", label: "Online" };
  }
  if (host.status === "connecting") {
    return { tone: "connecting", label: "Connecting…" };
  }
  if (host.status === "error") {
    return { tone: "error", label: "Error" };
  }
  const retry = formatRetryCountdown(host.nextRetryAt, nowMs);
  return retry
    ? { tone: "retrying", label: `Retrying in ${retry}` }
    : { tone: "offline", label: "Offline" };
}

export function sortPeerHosts(hosts: readonly HostSummary[]): HostSummary[] {
  const rank = (host: HostSummary): number => {
    if (!host.enabled || host.status === "disabled") return 4;
    if (host.status === "online") return 0;
    if (host.status === "connecting") return 1;
    if (host.status === "offline") return 2;
    return 3;
  };
  return [...hosts].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    return hostDisplayLabel(a).localeCompare(hostDisplayLabel(b), undefined, {
      sensitivity: "base",
    });
  });
}

export function normalizeHostConnection(raw: string): string {
  const trimmed = raw.trim();
  const sshCommand = /^ssh\s+(\S+)$/i.exec(trimmed);
  return sshCommand ? `ssh://${sshCommand[1]}` : trimmed;
}

export function validateHostConnection(raw: string): string | null {
  const normalized = normalizeHostConnection(raw);
  if (!normalized) return "Enter a host address or SSH target.";
  if (/\s/.test(normalized)) {
    return "Enter a valid SSH target, host:port, or wss:// URL.";
  }
  return null;
}

export function describeVersionDrift(
  host: Pick<HostSummary, "status" | "enabled" | "version">,
  primaryDaemonVersion: string | null | undefined,
): string | null {
  if (!host.enabled || host.status !== "online" || !host.version || !primaryDaemonVersion)
    return null;
  return isNewerVersion(primaryDaemonVersion, host.version)
    ? `v${host.version}, update available`
    : null;
}

const HOST_ERROR_MESSAGES: Partial<Record<string, string>> = {
  server_id_mismatch: "Host identity changed. Verify the host and replace its connection.",
  self_host: "This connection reaches the primary host. Remove it or replace the connection.",
  duplicate_host: "Another entry already connects to the same host. Remove the duplicate.",
  unsupported_capability: "Update ren on the remote host to connect it. Retrying automatically.",
};

export function describeHostError(error: HostSummary["error"] | null | undefined): string | null {
  if (!error) return null;
  const mapped = HOST_ERROR_MESSAGES[error.code];
  if (mapped) return mapped;
  return errorText(error.message, { fallback: "" }) || null;
}

export function buildHostFacts(
  host: HostSummary,
  nowMs: number,
  daemon: readonly HostFact[] = [],
): HostFact[] {
  const status = describeHostStatus(host, nowMs);
  const retry = formatRetryCountdown(host.nextRetryAt, nowMs);
  const facts: HostFact[] = [
    {
      label: "Status",
      value: status.tone === "retrying" ? `Offline, retrying in ${retry}` : status.label,
      danger: status.tone === "error",
    },
    { label: "Target", value: host.targetDescription, mono: true },
  ];
  if (host.serverId) {
    facts.push({ label: "Host ID", value: host.serverId, mono: true });
  }
  if (daemon.length > 0) {
    facts.push(...daemon);
  } else if (host.version) {
    facts.push({ label: "Version", value: host.version, mono: true });
  }
  const error = describeHostError(host.error);
  if (error) {
    facts.push({ label: "Error", value: error, danger: true });
  }
  return facts;
}

export function formatOfflineHostNotice(
  hostLabel: string,
  host: Pick<HostSummary, "status" | "enabled" | "nextRetryAt"> | null | undefined,
  nowMs: number,
  countdown = true,
): string {
  if (host?.enabled && host.status === "connecting") {
    return `Connecting to ${hostLabel}…`;
  }
  const retry =
    countdown && host?.enabled && host.status === "offline"
      ? formatRetryCountdown(host.nextRetryAt, nowMs)
      : null;
  return retry ? `${hostLabel} is offline, retrying in ${retry}` : `${hostLabel} is offline`;
}

export function hasPendingRetryCountdown(hosts: readonly HostSummary[], nowMs: number): boolean {
  return hosts.some(
    (host) =>
      host.enabled &&
      host.status === "offline" &&
      formatRetryCountdown(host.nextRetryAt, nowMs) !== null,
  );
}
