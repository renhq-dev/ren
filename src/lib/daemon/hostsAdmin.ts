import type { HostSummary } from "@ren/client";
import type { RenPluginRpcOutput } from "@ren/protocol/ren/plugin-rpc";
import { peerControlEnabled } from "@ren/protocol/ren/sidebar";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { isNewerVersion, readReleaseVersion } from "../platform/releaseCheck";
import type { HostPool, PeerSnapshot } from "./hostPool";
import {
  asHostId,
  hostDisplayLabel,
  relativeHost,
  type HostId,
  type RegistrationId,
  type RegistrationIdInput,
} from "./hostRef";

export interface HostFact {
  id: string;
  label: string;
  value: string;
  detail?: string;
  tooltip?: { text: string; detail: string | null };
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

export interface HostStatusPresentation {
  tone: HostStatusTone;
  label: string;
}

type RetryHost = Pick<HostSummary, "enabled" | "status" | "nextRetryAt">;

export function retryDeadline(host: RetryHost | null): number | null {
  if (!host?.enabled || host.status !== "offline" || !host.nextRetryAt) return null;
  const deadline = Date.parse(host.nextRetryAt);
  return Number.isFinite(deadline) ? deadline : null;
}

function formatRetryCountdown(
  nextRetryAt: number | null,
  nowMs: number,
  translator: Translator = i18n(),
): string | null {
  if (nextRetryAt === null || !Number.isFinite(nowMs)) return null;
  const diffSec = Math.ceil((nextRetryAt - nowMs) / 1000);
  if (diffSec <= 0) return null;
  if (diffSec < 60) {
    return translator.t("locations.host.retryDuration.seconds", { seconds: diffSec });
  }
  const mins = Math.floor(diffSec / 60);
  const remSec = diffSec % 60;
  if (mins < 60) {
    return remSec > 0
      ? translator.t("locations.host.retryDuration.minutesSeconds", {
          minutes: mins,
          seconds: remSec,
        })
      : translator.t("locations.host.retryDuration.minutes", { minutes: mins });
  }
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0
    ? translator.t("locations.host.retryDuration.hoursMinutes", { hours, minutes: remMin })
    : translator.t("locations.host.retryDuration.hours", { hours });
}

export function describeHostStatus(
  host: Pick<HostSummary, "status" | "enabled" | "nextRetryAt">,
  nowMs: number,
  translator: Translator = i18n(),
): HostStatusPresentation {
  if (!host.enabled || host.status === "disabled") {
    return { tone: "disabled", label: translator.t("locations.host.status.disabled") };
  }
  if (host.status === "online") {
    return { tone: "online", label: translator.t("locations.host.status.online") };
  }
  if (host.status === "connecting") {
    return { tone: "connecting", label: translator.t("locations.host.status.connecting") };
  }
  if (host.status === "error") {
    return { tone: "error", label: translator.t("locations.host.status.error") };
  }
  const retry = formatRetryCountdown(retryDeadline(host), nowMs, translator);
  return retry
    ? {
        tone: "retrying",
        label: translator.t("locations.host.status.retryingIn", { countdown: retry }),
      }
    : { tone: "offline", label: translator.t("locations.host.status.offline") };
}

function statusPresentation(
  tone: "online" | "connecting" | "offline",
  translator: Translator,
): HostStatusPresentation {
  if (tone === "connecting") {
    return { tone, label: translator.t("locations.host.status.connecting") };
  }
  if (tone === "offline") {
    return { tone, label: translator.t("locations.host.status.offline") };
  }
  return { tone, label: translator.t("locations.host.status.online") };
}

export function resolveHostStatus(
  pool: Pick<HostPool, "hostInfoFor" | "hostById" | "peerSnapshot">,
  connState: "connected" | "connecting" | "reconnecting" | "error",
  id: HostId | null,
  primaryHostId: HostId | null,
  nowMs: () => number,
  translator: Translator = i18n(),
): HostStatusPresentation {
  const remoteId = relativeHost(id, primaryHostId);
  const originConnected = connState === "connected";
  if (!remoteId) {
    if (connState === "connecting" || connState === "reconnecting") {
      return statusPresentation("connecting", translator);
    }
    if (connState === "error") {
      return statusPresentation("offline", translator);
    }
    return statusPresentation("online", translator);
  }
  const info = pool.hostInfoFor(remoteId);
  if (info.enabled && info.status === "online") {
    const snapshot = pool.peerSnapshot(remoteId, originConnected);
    if (!snapshot.route) {
      return statusPresentation("connecting", translator);
    }
  }
  const now = retryDeadline(info) !== null ? nowMs() : 0;
  const status = describeHostStatus(info, now, translator);
  if (status.tone === "error") {
    const detail = describeHostError(pool.hostById().get(remoteId)?.error, translator);
    if (detail) return { tone: "error", label: detail };
  }
  return status;
}

export function resolveRegistrationStatus(
  pool: Pick<HostPool, "hosts" | "hostInfoFor" | "hostById" | "peerSnapshot">,
  connState: "connected" | "connecting" | "reconnecting" | "error",
  registrationId: RegistrationId,
  primaryHostId: HostId | null,
  nowMs: () => number,
  translator: Translator = i18n(),
): HostStatusPresentation | undefined {
  const host = pool.hosts().find((entry) => entry.registrationId === registrationId);
  if (!host) return undefined;
  if (host.serverId) {
    return resolveHostStatus(
      pool,
      connState,
      asHostId(host.serverId),
      primaryHostId,
      nowMs,
      translator,
    );
  }
  const now = retryDeadline(host) !== null ? nowMs() : 0;
  const status = describeHostStatus(host, now, translator);
  if (status.tone === "error") {
    const detail = describeHostError(host.error, translator);
    if (detail) return { tone: "error", label: detail };
  }
  return status;
}

export function sortPeerHosts(hosts: readonly HostSummary[]): HostSummary[] {
  return hosts.toSorted(
    (a, b) =>
      hostDisplayLabel(a).localeCompare(hostDisplayLabel(b), undefined, {
        sensitivity: "base",
      }) || a.registrationId.localeCompare(b.registrationId),
  );
}

export function normalizeHostConnection(raw: string): string {
  const trimmed = raw.trim();
  const sshCommand = /^ssh\s+(\S+)$/i.exec(trimmed);
  return sshCommand ? `ssh://${sshCommand[1]}` : trimmed;
}

export function validateHostConnection(
  raw: string,
  translator: Translator = i18n(),
): string | null {
  const normalized = normalizeHostConnection(raw);
  if (!normalized) return translator.t("locations.host.validation.required");
  if (/\s/.test(normalized)) {
    return translator.t("locations.host.validation.invalid");
  }
  return null;
}

export interface HostRuntime {
  version: string | null;
  build: string | null;
}

interface PeerHealth extends HostRuntime {
  route: "connected" | "recovering" | "offline";
  threadsReady: boolean;
  locationsReady: boolean;
}

export function peerHealth(host: HostSummary, snapshot?: PeerSnapshot): PeerHealth {
  const info = snapshot?.route?.client.admin.getLastServerInfoMessage();
  return {
    version: info?.version ?? host.version ?? null,
    build: info?.renBuild ?? null,
    route: snapshot?.route
      ? "connected"
      : host.enabled && host.status === "online"
        ? "recovering"
        : "offline",
    threadsReady: snapshot?.threadsAuthoritative ?? false,
    locationsReady: snapshot?.locationsAuthoritative ?? false,
  };
}

export type DelegationStatus = RenPluginRpcOutput<"ren-sidebar", "get-delegation-status">;

function hasSidebarDelegation(state: DelegationStatus | null, peerCount: number): boolean {
  return peerCount > 0 || Boolean(state?.inboundControllerId || state?.controlledPeers.length);
}

export function describeVersionDrift(
  host: Pick<HostSummary, "status" | "enabled">,
  primary: HostRuntime,
  peer: HostRuntime,
  translator: Translator = i18n(),
): string | null {
  const { version, build } = peer;
  if (!host.enabled || host.status !== "online" || !version || !primary.version) return null;
  if (isNewerVersion(primary.version, version)) return translator.t("locations.host.versionDrift");
  if (isNewerVersion(version, primary.version)) return translator.t("locations.host.versionAhead");
  if (version === primary.version && build && primary.build && build !== primary.build)
    return translator.t("locations.host.buildDrift");
  return null;
}

const HOST_ERROR_KEYS = {
  server_id_mismatch: "locations.host.error.hostIdMismatch",
  self_host: "locations.host.error.selfHost",
  duplicate_host: "locations.host.error.duplicateHost",
  unsupported_capability: "locations.host.error.unsupportedCapability",
} as const;

function isHostErrorCode(code: string): code is keyof typeof HOST_ERROR_KEYS {
  return Object.hasOwn(HOST_ERROR_KEYS, code);
}

export function describeHostError(
  error: HostSummary["error"] | null | undefined,
  translator: Translator = i18n(),
): string | null {
  if (!error) return null;
  if (isHostErrorCode(error.code)) {
    return translator.t(HOST_ERROR_KEYS[error.code]);
  }
  return errorText(error.message, { fallback: "", translator }) || null;
}

export function buildHostFacts(
  host: HostSummary,
  nowMs: number,
  daemon: readonly HostFact[] = [],
  peer?: PeerHealth,
  translator: Translator = i18n(),
  drift?: string | null,
): HostFact[] {
  const status = describeHostStatus(host, nowMs, translator);
  const retry = formatRetryCountdown(retryDeadline(host), nowMs, translator);
  const facts: HostFact[] = [
    {
      id: "status",
      label: translator.t("locations.host.fact.status"),
      value:
        status.tone === "retrying" && retry
          ? translator.t("locations.host.fact.offlineRetryingIn", { countdown: retry })
          : status.label,
      danger: status.tone === "error",
    },
  ];
  if (peer) {
    const ready = (ok: boolean) =>
      translator.t(ok ? "settings.hosts.ready" : "settings.hosts.notReady");
    facts.push(
      {
        id: "route",
        label: translator.t("settings.hosts.fact.route"),
        value:
          peer.route === "recovering"
            ? translator.t("settings.hosts.recovering")
            : translator.t(
                peer.route === "connected"
                  ? "settings.hosts.connected"
                  : "locations.host.status.offline",
              ),
      },
      {
        id: "threads",
        label: translator.t("settings.hosts.fact.threads"),
        value: ready(peer.threadsReady),
      },
      {
        id: "locations",
        label: translator.t("settings.hosts.fact.locations"),
        value: ready(peer.locationsReady),
      },
    );
  }
  facts.push({
    id: "target",
    label: translator.t("locations.host.fact.target"),
    value: host.targetDescription,
    mono: true,
  });
  if (host.serverId) {
    facts.push({
      id: "hostId",
      label: translator.t("locations.host.fact.hostId"),
      value: host.serverId,
      mono: true,
    });
  }
  if (daemon.length > 0) {
    facts.push(...daemon);
  } else if (host.version) {
    facts.push({
      id: "version",
      label: translator.t("locations.host.fact.version"),
      value: host.version,
      mono: true,
    });
  }
  if (drift) {
    const index = facts.findIndex((fact) => fact.id === "version");
    const version = facts[index];
    if (version)
      facts[index] = { ...version, detail: [version.detail, drift].filter(Boolean).join(" ") };
  }
  const error = describeHostError(host.error, translator);
  if (error) {
    facts.push({
      id: "error",
      label: translator.t("locations.host.fact.error"),
      value: error,
      danger: true,
    });
  }
  return facts;
}

function runtimeReport({ version, build }: HostRuntime) {
  return {
    version: readReleaseVersion(version),
    renBuild: build && /^[a-f0-9]{12}$/.test(build) ? build : null,
  };
}

export function buildHostDiagnostics(
  primary: HostRuntime,
  peers: readonly { host: HostSummary; health: PeerHealth }[],
  delegation: DelegationStatus | null,
  diagnostic: string,
  selectedId?: RegistrationIdInput,
  nowMs = Date.now(),
): string {
  const metrics: Record<string, string> = {};
  const safeMetric =
    /^  (?:Node: v\d+\.\d+\.\d+|(?:CPU cores|Pending permissions|Available): \d+|(?:Projects|Workspaces): \d+ active \/ \d+ total|RSS: \d+(?:\.\d+)? [KMGT]?i?B)$/;
  for (const line of diagnostic.split("\n")) {
    if (!safeMetric.test(line)) continue;
    const [key, value] = line.trim().split(/: /);
    if (key && value) metrics[key] = value;
  }
  const remotes = peers.map(({ host, health }) => {
    const retry = retryDeadline(host);
    const code = host.error?.code;
    const id = host.serverId;
    return {
      ...runtimeReport(health),
      physicalLink: host.enabled ? host.status : "disabled",
      retrySeconds: retry !== null && retry > nowMs ? Math.ceil((retry - nowMs) / 1000) : null,
      lastError: !code ? null : Object.hasOwn(HOST_ERROR_KEYS, code) ? code : "other",
      routedSession: health.route,
      threadsReady: health.threadsReady,
      locationsReady: health.locationsReady,
      sidebar:
        delegation && id
          ? {
              enabled: peerControlEnabled(delegation, id),
              active: delegation.controlledPeers.includes(id),
              controlsPrimary: delegation.inboundControllerId === id,
            }
          : null,
      metrics: selectedId === host.registrationId ? metrics : undefined,
    };
  });
  return JSON.stringify(
    {
      primary: {
        ...runtimeReport(primary),
        sidebar: !hasSidebarDelegation(delegation, peers.length)
          ? undefined
          : delegation
            ? {
                hasController: delegation.inboundControllerId !== null,
                connected: delegation.inboundConnected,
              }
            : null,
        metrics: selectedId ? undefined : metrics,
      },
      remotes: peers.length ? remotes : undefined,
    },
    null,
    2,
  );
}

export function isPeerConnecting(
  host: RetryHost | null | undefined,
): host is RetryHost & { enabled: true; status: "online" | "connecting" } {
  return !!host?.enabled && (host.status === "connecting" || host.status === "online");
}

export function formatOfflineHostNotice(
  hostLabel: string,
  host: Pick<HostSummary, "status" | "enabled" | "nextRetryAt"> | null | undefined,
  nowMs: number,
  countdown = true,
  translator: Translator = i18n(),
): string {
  if (isPeerConnecting(host)) {
    return translator.t("locations.host.notice.connecting", { host: hostLabel });
  }
  const retry = countdown
    ? formatRetryCountdown(retryDeadline(host ?? null), nowMs, translator)
    : null;
  return retry
    ? translator.t("locations.host.notice.offlineRetryingIn", {
        host: hostLabel,
        countdown: retry,
      })
    : translator.t("locations.host.notice.offline", { host: hostLabel });
}

export function hasPendingRetryCountdown(hosts: readonly HostSummary[], nowMs: number): boolean {
  return hosts.some((host) => (retryDeadline(host) ?? 0) > nowMs);
}
