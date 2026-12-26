import type { HostSummary } from "@ren/client";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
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
  translator: Translator = i18n(),
): string | null {
  if (!nextRetryAt) return null;
  const targetMs = Date.parse(nextRetryAt);
  if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return null;
  const diffSec = Math.ceil((targetMs - nowMs) / 1000);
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
  const retry = formatRetryCountdown(host.nextRetryAt, nowMs, translator);
  return retry
    ? {
        tone: "retrying",
        label: translator.t("locations.host.status.retryingIn", { countdown: retry }),
      }
    : { tone: "offline", label: translator.t("locations.host.status.offline") };
}

export function sortPeerHosts(hosts: readonly HostSummary[]): HostSummary[] {
  const rank = (host: HostSummary): number => {
    if (!host.enabled || host.status === "disabled") return 4;
    if (host.status === "online") return 0;
    if (host.status === "connecting") return 1;
    if (host.status === "offline") return 2;
    return 3;
  };
  return hosts.toSorted((a, b) => {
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

export function describeVersionDrift(
  host: Pick<HostSummary, "status" | "enabled" | "version">,
  primaryDaemonVersion: string | null | undefined,
  translator: Translator = i18n(),
): string | null {
  if (!host.enabled || host.status !== "online" || !host.version || !primaryDaemonVersion)
    return null;
  return isNewerVersion(primaryDaemonVersion, host.version)
    ? translator.t("locations.host.versionDrift", { version: host.version })
    : null;
}

const HOST_ERROR_KEYS = {
  server_id_mismatch: "locations.host.error.serverIdMismatch",
  self_host: "locations.host.error.selfHost",
  duplicate_host: "locations.host.error.duplicateHost",
  unsupported_capability: "locations.host.error.unsupportedCapability",
} as const;

type KnownHostErrorCode = keyof typeof HOST_ERROR_KEYS;

export function describeHostError(
  error: HostSummary["error"] | null | undefined,
  translator: Translator = i18n(),
): string | null {
  if (!error) return null;
  if (Object.hasOwn(HOST_ERROR_KEYS, error.code)) {
    return translator.t(HOST_ERROR_KEYS[error.code as KnownHostErrorCode]);
  }
  return errorText(error.message, { fallback: "", translator }) || null;
}

export function buildHostFacts(
  host: HostSummary,
  nowMs: number,
  daemon: readonly HostFact[] = [],
  translator: Translator = i18n(),
): HostFact[] {
  const status = describeHostStatus(host, nowMs, translator);
  const retry = formatRetryCountdown(host.nextRetryAt, nowMs, translator);
  const facts: HostFact[] = [
    {
      label: translator.t("locations.host.fact.status"),
      value:
        status.tone === "retrying" && retry
          ? translator.t("locations.host.fact.offlineRetryingIn", { countdown: retry })
          : status.label,
      danger: status.tone === "error",
    },
    {
      label: translator.t("locations.host.fact.target"),
      value: host.targetDescription,
      mono: true,
    },
  ];
  if (host.serverId) {
    facts.push({
      label: translator.t("locations.host.fact.hostId"),
      value: host.serverId,
      mono: true,
    });
  }
  if (daemon.length > 0) {
    facts.push(...daemon);
  } else if (host.version) {
    facts.push({
      label: translator.t("locations.host.fact.version"),
      value: host.version,
      mono: true,
    });
  }
  const error = describeHostError(host.error, translator);
  if (error) {
    facts.push({ label: translator.t("locations.host.fact.error"), value: error, danger: true });
  }
  return facts;
}

export function formatOfflineHostNotice(
  hostLabel: string,
  host: Pick<HostSummary, "status" | "enabled" | "nextRetryAt"> | null | undefined,
  nowMs: number,
  countdown = true,
  translator: Translator = i18n(),
): string {
  if (host?.enabled && host.status === "connecting") {
    return translator.t("locations.host.notice.connecting", { host: hostLabel });
  }
  const retry =
    countdown && host?.enabled && host.status === "offline"
      ? formatRetryCountdown(host.nextRetryAt, nowMs, translator)
      : null;
  return retry
    ? translator.t("locations.host.notice.offlineRetryingIn", {
        host: hostLabel,
        countdown: retry,
      })
    : translator.t("locations.host.notice.offline", { host: hostLabel });
}

export function hasPendingRetryCountdown(hosts: readonly HostSummary[], nowMs: number): boolean {
  return hosts.some(
    (host) =>
      host.enabled &&
      host.status === "offline" &&
      formatRetryCountdown(host.nextRetryAt, nowMs) !== null,
  );
}
