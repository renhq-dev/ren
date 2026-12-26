import { localDateFormat } from "../dateFormat";
import type { BundleManifest } from "./bundleManifest";
import {
  hasNativeUpdater,
  shellNativeApi,
  type NativeShell,
  type NativeUpdateStatus,
} from "./platform";
import { pt } from "./platformText";
import {
  isNewerVersion,
  readReleaseVersion,
  UPDATE_COMMAND,
  type ReleaseCheck,
} from "./releaseCheck";

export const TESTFLIGHT_URL = "https://testflight.apple.com/join/aHVaThwA";
export const RELEASES_URL = "https://github.com/renhq-dev/ren/releases/latest";
export const READY_DISMISS_FALLBACK = "__ready__";

export type BundleState =
  | "idle"
  | "up-to-date"
  | "update-ready"
  | "native-update-required"
  | "error";
export type AppUpdateState =
  | BundleState
  | "native-update-ready"
  | "release-available"
  | "native-update-available";
export type AppUpdateNotice =
  | "native-update-required"
  | "native-update-ready"
  | "update-ready"
  | "release-available"
  | "native-update-available";

export type BundleChannelState =
  | { kind: "idle" }
  | { kind: "up-to-date"; hostManifest: BundleManifest }
  | { kind: "update-ready"; hostManifest: BundleManifest; checkError: string | null }
  | { kind: "native-update-required"; hostManifest: BundleManifest; checkError: string | null }
  | { kind: "error"; hostManifest: BundleManifest | null; error: string };

export type BundleChannelEvent =
  | {
      type: "manifest";
      current: BundleManifest;
      manifest: BundleManifest;
      shell: NativeShell | null;
    }
  | { type: "error"; error: string; manual: boolean };

export function reduceBundleChannel(
  prev: BundleChannelState,
  event: BundleChannelEvent,
): BundleChannelState {
  if (event.type === "manifest") {
    const next = evaluateBundleUpdate(event.current, event.manifest, event.shell);
    if (next === "up-to-date") return { kind: "up-to-date", hostManifest: event.manifest };
    return { kind: next, hostManifest: event.manifest, checkError: null };
  }
  if (!event.manual) return prev;
  if (prev.kind === "update-ready" || prev.kind === "native-update-required") {
    return { ...prev, checkError: event.error };
  }
  return {
    kind: "error",
    hostManifest: prev.kind === "idle" ? null : prev.hostManifest,
    error: event.error,
  };
}

export type ReleaseChannelState =
  | { kind: "idle"; latestVersion: null }
  | { kind: "loaded"; latestVersion: string | null }
  | { kind: "error"; latestVersion: string | null };

export type ReleaseChannelEvent =
  | { type: "network-error"; manual: boolean }
  | { type: "response"; release: ReleaseCheck; manual: boolean };

export function reduceReleaseChannel(
  prev: ReleaseChannelState,
  event: ReleaseChannelEvent,
): ReleaseChannelState {
  if (event.type === "network-error") {
    return event.manual ? { kind: "error", latestVersion: prev.latestVersion } : prev;
  }
  const latestVersion =
    event.release.latestVersion || event.release.error === undefined
      ? event.release.latestVersion
      : prev.latestVersion;
  if (event.release.error !== undefined) {
    if (event.manual) return { kind: "error", latestVersion };
    if (prev.kind === "error") return { kind: "error", latestVersion };
    if (prev.kind === "idle" && latestVersion === null) return prev;
    return { kind: "loaded", latestVersion };
  }
  return { kind: "loaded", latestVersion };
}

export type NativeChannelState =
  | { kind: "idle"; status: NativeUpdateStatus; noticeError: string | null }
  | { kind: "checking"; status: NativeUpdateStatus; automatic: boolean }
  | { kind: "installing"; status: NativeUpdateStatus }
  | { kind: "error"; status: NativeUpdateStatus; message: string };

export type NativeChannelEvent =
  | { type: "sync"; status: NativeUpdateStatus }
  | { type: "start-check"; automatic: boolean }
  | { type: "end-check" }
  | { type: "apply-check"; status: NativeUpdateStatus; manual: boolean }
  | { type: "start-install" }
  | { type: "install-status"; status: NativeUpdateStatus }
  | { type: "finish-install"; status?: NativeUpdateStatus }
  | { type: "install-notice"; message: string; status?: NativeUpdateStatus }
  | { type: "install-error"; message: string; status?: NativeUpdateStatus };

function isOlderNativeVersion(prevVersion: string, nextVersion: string): boolean {
  const prev = prevVersion.trim();
  const next = nextVersion.trim();
  return Boolean(prev) && (!next || isNewerVersion(prev, next));
}

function preserveNativeStatus(
  prevStatus: NativeUpdateStatus,
  nextStatus: NativeUpdateStatus,
  protectInstalling: boolean,
): NativeUpdateStatus {
  if (prevStatus.status === "ready") {
    if (nextStatus.status === "ready") {
      return isOlderNativeVersion(prevStatus.version, nextStatus.version) ? prevStatus : nextStatus;
    }
    return prevStatus;
  }
  if (protectInstalling && prevStatus.status === "installing") {
    if (nextStatus.status === "ready" || nextStatus.status === "installing") {
      return isOlderNativeVersion(prevStatus.version, nextStatus.version) ? prevStatus : nextStatus;
    }
    return prevStatus;
  }
  return nextStatus;
}

export function reduceNativeChannel(
  prev: NativeChannelState,
  event: NativeChannelEvent,
): NativeChannelState {
  switch (event.type) {
    case "sync": {
      const nextStatus = preserveNativeStatus(prev.status, event.status, false);
      if (prev.kind === "checking" || prev.kind === "installing") {
        return { ...prev, status: nextStatus };
      }
      if (event.status.status === "ready") {
        return { kind: "idle", status: nextStatus, noticeError: null };
      }
      if (prev.kind === "error") {
        return { ...prev, status: nextStatus };
      }
      return { kind: "idle", status: nextStatus, noticeError: prev.noticeError };
    }
    case "start-check":
      if (prev.kind === "installing") return prev;
      return { kind: "checking", status: prev.status, automatic: event.automatic };
    case "end-check":
      if (prev.kind !== "checking") return prev;
      return { kind: "idle", status: prev.status, noticeError: null };
    case "apply-check": {
      if (prev.kind === "installing") return prev;
      const nextStatus = preserveNativeStatus(prev.status, event.status, true);
      if (event.status.status === "error") {
        if (event.manual) {
          const fallback =
            event.status.code === "updater_unavailable"
              ? pt("platform.updates.updaterUnavailable")
              : event.status.code === "install_failed"
                ? pt("platform.updates.installFailed")
                : pt("platform.updates.checkNativeFailed");
          return {
            kind: "error",
            status: nextStatus,
            message: event.status.message.trim() || fallback,
          };
        }
        if (prev.kind === "error") {
          return { ...prev, status: nextStatus };
        }
        return { kind: "idle", status: nextStatus, noticeError: null };
      }
      return { kind: "idle", status: nextStatus, noticeError: null };
    }
    case "start-install":
      if (prev.kind === "installing") return prev;
      return { kind: "installing", status: prev.status };
    case "install-status":
      return prev.kind === "installing" ? { kind: "installing", status: event.status } : prev;
    case "finish-install":
      if (prev.kind !== "installing") return prev;
      return { kind: "idle", status: event.status ?? prev.status, noticeError: null };
    case "install-notice":
      if (prev.kind !== "installing") return prev;
      return { kind: "idle", status: event.status ?? prev.status, noticeError: event.message };
    case "install-error":
      if (prev.kind !== "installing") return prev;
      return { kind: "error", status: event.status ?? prev.status, message: event.message };
    default:
      return prev;
  }
}

export interface DismissedUpdates {
  bundleId: string | null;
  releaseVersion: string | null;
  nativeVersion: string | null;
  nativeAvailableVersion: string | null;
}

export const INITIAL_DISMISSED: DismissedUpdates = {
  bundleId: null,
  releaseVersion: null,
  nativeVersion: null,
  nativeAvailableVersion: null,
};

export type ManualCheckFeedback =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date" }
  | { kind: "error"; title: string; detail: string | null };

export type ManualCheckOutcome = "offered" | "up-to-date" | "error";

export function formatManualCheckError(
  error: Extract<ManualCheckFeedback, { kind: "error" }>,
): string {
  const detail = error.detail?.trim() ?? "";
  if (!detail) return error.title;
  if (detail.replace(/\.$/, "").toLowerCase() === error.title.toLowerCase()) return error.title;
  return `${error.title}. ${detail}`;
}

export function evaluateBundleUpdate(
  current: BundleManifest,
  host: BundleManifest,
  shell: NativeShell | null,
): Exclude<BundleState, "idle" | "error"> {
  if (host.bundleId === current.bundleId) return "up-to-date";
  if (shell && host.minNativeApi > shellNativeApi(shell)) return "native-update-required";
  return "update-ready";
}

export function isIosShell(shell: NativeShell | null): boolean {
  return shell?.platform === "ios";
}

function isUpdateOffered(state: AppUpdateState): state is AppUpdateNotice {
  return (
    state === "update-ready" ||
    state === "native-update-ready" ||
    state === "native-update-required" ||
    state === "release-available" ||
    state === "native-update-available"
  );
}

function higherVersion(a: string | null | undefined, b: string | null | undefined): string | null {
  const left = readReleaseVersion(a);
  const right = readReleaseVersion(b);
  if (!left) return right;
  if (!right) return left;
  return isNewerVersion(right, left) ? right : left;
}

export function resolveNativeVersion(status: NativeUpdateStatus): string | null {
  if (status.status === "ready" || status.status === "installing") {
    return status.version.trim() || null;
  }
  return null;
}

export function resolveNativeAvailableVersion(
  shell: NativeShell | null,
  nativeSupported: boolean,
  currentAppVersion: string,
  latestVersion: string | null,
): string | null {
  const shellVersion = shell?.appVersion?.trim() || null;
  if (!shell || !shellVersion || nativeSupported) return null;
  if (shell.platform === "ios") {
    return isNewerVersion(currentAppVersion, shellVersion) ? currentAppVersion : null;
  }
  const target = higherVersion(currentAppVersion, latestVersion);
  return target && isNewerVersion(target, shellVersion) ? target : null;
}

export function resolveNativeAutoCheckTarget(
  shell: NativeShell | null,
  nativeSupported: boolean,
  currentAppVersion: string,
  hostAppVersion: string | undefined,
  latestVersion: string | null,
): string | null {
  const shellVersion = shell?.appVersion?.trim() || null;
  if (!nativeSupported || !shellVersion) return null;
  const target = higherVersion(higherVersion(currentAppVersion, hostAppVersion), latestVersion);
  return target && isNewerVersion(target, shellVersion) ? target : null;
}

export function isNativeChannelBusy(channel: NativeChannelState): boolean {
  return (
    channel.kind === "installing" ||
    channel.kind === "checking" ||
    channel.status.status === "checking" ||
    channel.status.status === "installing"
  );
}

export function hasReleaseUpdate(
  currentAppVersion: string,
  hostAppVersion: string | undefined,
  latestVersion: string | null,
): boolean {
  if (!latestVersion) return false;
  const serverVersion = higherVersion(currentAppVersion, hostAppVersion) ?? currentAppVersion;
  return isNewerVersion(latestVersion, serverVersion);
}

export function resolveActiveNotices(input: {
  bundleState: BundleState;
  nativeStatus: NativeUpdateStatus;
  releaseAvailable: boolean;
  nativeAvailableVersion: string | null;
}): AppUpdateNotice[] {
  const list: AppUpdateNotice[] = [];
  if (input.bundleState === "native-update-required") list.push("native-update-required");
  if (input.nativeStatus.status === "ready") list.push("native-update-ready");
  if (input.bundleState === "update-ready") list.push("update-ready");
  if (input.releaseAvailable) list.push("release-available");
  if (input.nativeAvailableVersion !== null) list.push("native-update-available");
  return list;
}

export function isNoticeDismissed(
  candidate: AppUpdateNotice,
  dismissed: DismissedUpdates,
  current: {
    nativeDismissKey: string;
    latestVersion: string | null;
    nativeAvailableVersion: string | null;
    hostBundleId: string | undefined;
  },
): boolean {
  if (candidate === "native-update-ready") {
    return dismissed.nativeVersion !== null && current.nativeDismissKey === dismissed.nativeVersion;
  }
  if (candidate === "release-available") {
    return dismissed.releaseVersion !== null && current.latestVersion === dismissed.releaseVersion;
  }
  if (candidate === "native-update-available") {
    return (
      dismissed.nativeAvailableVersion !== null &&
      current.nativeAvailableVersion === dismissed.nativeAvailableVersion
    );
  }
  return dismissed.bundleId !== null && current.hostBundleId === dismissed.bundleId;
}

export function formatAboutVersion(serverVersion: string, shell: NativeShell | null): string {
  const clientVersion = shell?.appVersion?.trim() || null;
  if (clientVersion && clientVersion !== serverVersion) {
    return pt("platform.updates.aboutServerAndClient", { serverVersion, clientVersion });
  }
  return pt("platform.updates.aboutServerOnly", { serverVersion });
}

export function updateDotTone(notice: AppUpdateNotice | null): "accent" | "warn" | null {
  if (!notice) return null;
  return notice === "native-update-required" ? "warn" : "accent";
}

export type SidebarUpdateActionKind =
  | "reload"
  | "copy-command"
  | "check-again"
  | "open-testflight"
  | "relaunch-app"
  | "install-native-update"
  | "open-releases"
  | "open-changelog";

type SidebarUpdateSecondaryAction =
  | { kind: "open-releases"; label: string }
  | { kind: "open-changelog"; label: string; version: string | null };

export interface SidebarUpdateSpec {
  tone: "accent" | "warn";
  title: string;
  detail: string | null;
  command: string | null;
  action: {
    kind: SidebarUpdateActionKind;
    label: string;
    variant: "primary" | "secondary";
  };
  secondaryAction: SidebarUpdateSecondaryAction | null;
}

export function sidebarUpdateSpec(
  notice: AppUpdateNotice,
  shell: NativeShell | null,
  options: {
    latestVersion?: string | null | undefined;
    hostVersion?: string | null | undefined;
    hostLabel?: string | null | undefined;
    nativeStatus?: NativeUpdateStatus | null | undefined;
    nativeVersion?: string | null | undefined;
    nativeAvailableVersion?: string | null | undefined;
  } = {},
): SidebarUpdateSpec {
  const ios = isIosShell(shell);
  const hostName = options.hostLabel?.trim() || null;
  const hostVersion = options.hostVersion?.trim() || null;
  if (notice === "native-update-ready") {
    const version =
      options.nativeVersion?.trim() ||
      (options.nativeStatus?.status === "ready" ? options.nativeStatus.version.trim() : "") ||
      null;
    return {
      tone: "accent",
      title: pt("platform.updates.clientReadyTitle"),
      detail: version
        ? pt("platform.updates.clientReadyDetailVersion", { version })
        : pt("platform.updates.clientReadyDetail"),
      command: null,
      action: {
        kind: "relaunch-app",
        label: pt("platform.updates.actionRestartApp"),
        variant: "primary",
      },
      secondaryAction: {
        kind: "open-changelog",
        label: pt("platform.updates.actionWhatsNew"),
        version,
      },
    };
  }
  if (notice === "update-ready") {
    return {
      tone: "accent",
      title: pt("platform.updates.bundleReadyTitle"),
      detail: hostVersion
        ? pt("platform.updates.bundleReadyDetailVersion", { version: hostVersion })
        : pt("platform.updates.bundleReadyDetail"),
      command: null,
      action: { kind: "reload", label: pt("startup.reload"), variant: "primary" },
      secondaryAction: {
        kind: "open-changelog",
        label: pt("platform.updates.actionWhatsNew"),
        version: hostVersion,
      },
    };
  }
  if (notice === "native-update-required") {
    if (ios) {
      return {
        tone: "warn",
        title: pt("platform.updates.testFlightTitle"),
        detail: hostVersion
          ? pt("platform.updates.iosRequiredDetailVersion", { version: hostVersion })
          : pt("platform.updates.iosRequiredDetail"),
        command: null,
        action: {
          kind: "open-testflight",
          label: pt("platform.updates.actionOpenTestFlight"),
          variant: "primary",
        },
        secondaryAction: null,
      };
    }
    if (options.nativeStatus?.status === "ready") {
      return {
        tone: "warn",
        title: pt("platform.updates.updateClientTitle"),
        detail: pt("platform.updates.clientRequiredDetail"),
        command: null,
        action: {
          kind: "relaunch-app",
          label: pt("platform.updates.actionRestartApp"),
          variant: "primary",
        },
        secondaryAction: { kind: "open-releases", label: pt("platform.updates.actionReleases") },
      };
    }
    if (hasNativeUpdater(shell)) {
      return {
        tone: "warn",
        title: pt("platform.updates.updateClientTitle"),
        detail: pt("platform.updates.clientRequiredDetail"),
        command: null,
        action: {
          kind: "install-native-update",
          label: pt("platform.updates.actionInstallAndRestart"),
          variant: "primary",
        },
        secondaryAction: { kind: "open-releases", label: pt("platform.updates.actionReleases") },
      };
    }
    return {
      tone: "warn",
      title: pt("platform.updates.updateClientTitle"),
      detail: pt("platform.updates.clientRequiredDetail"),
      command: null,
      action: {
        kind: "open-releases",
        label: pt("platform.updates.actionReleases"),
        variant: "primary",
      },
      secondaryAction: null,
    };
  }
  if (notice === "native-update-available") {
    const available = options.nativeAvailableVersion?.trim() || null;
    if (ios) {
      return {
        tone: "accent",
        title: available
          ? pt("platform.updates.clientVersionTitle", { version: available })
          : pt("platform.updates.testFlightTitle"),
        detail: pt("platform.updates.iosAvailableDetail"),
        command: null,
        action: {
          kind: "open-testflight",
          label: pt("platform.updates.actionOpenTestFlight"),
          variant: "primary",
        },
        secondaryAction: {
          kind: "open-changelog",
          label: pt("platform.updates.actionWhatsNew"),
          version: available,
        },
      };
    }
    return {
      tone: "accent",
      title: available
        ? pt("platform.updates.clientVersionTitle", { version: available })
        : pt("platform.updates.updateClientTitle"),
      detail: available
        ? pt("platform.updates.macAvailableDetailVersion", { version: available })
        : pt("platform.updates.macAvailableDetail"),
      command: null,
      action: {
        kind: "open-releases",
        label: pt("platform.updates.actionReleases"),
        variant: "primary",
      },
      secondaryAction: {
        kind: "open-changelog",
        label: pt("platform.updates.actionWhatsNew"),
        version: available,
      },
    };
  }
  const latest = options.latestVersion?.trim() || null;
  if (ios) {
    return {
      tone: "accent",
      title: latest
        ? pt("platform.updates.serverVersionTitle", { version: latest })
        : pt("platform.updates.serverUpdateTitle"),
      detail: pt("platform.updates.iosServerUpdateDetail", {
        command: UPDATE_COMMAND,
        host: hostName ?? pt("platform.updates.defaultHostName"),
      }),
      command: null,
      action: {
        kind: "check-again",
        label: pt("platform.updates.actionCheckAgain"),
        variant: "secondary",
      },
      secondaryAction: {
        kind: "open-changelog",
        label: pt("platform.updates.actionWhatsNew"),
        version: latest,
      },
    };
  }
  return {
    tone: "accent",
    title: latest
      ? pt("platform.updates.serverVersionTitle", { version: latest })
      : pt("platform.updates.serverUpdateTitle"),
    detail: null,
    command: UPDATE_COMMAND,
    action: {
      kind: "copy-command",
      label: pt("platform.updates.actionCopyCommand"),
      variant: "primary",
    },
    secondaryAction: {
      kind: "open-changelog",
      label: pt("platform.updates.actionWhatsNew"),
      version: latest,
    },
  };
}

export function formatBuildTooltip(bundleId: string, builtAt: string): string {
  const built = formatBuildTimestampTitle(builtAt);
  return built ? `${bundleId}, ${built}` : bundleId;
}

function parseBuildTime(iso: string): Date | null {
  if (!iso.trim()) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function readBundleChannelError(channel: BundleChannelState): string | null {
  if (channel.kind === "error") return channel.error;
  if (channel.kind === "update-ready" || channel.kind === "native-update-required") {
    return channel.checkError;
  }
  return null;
}

export function readNativeChannelError(channel: NativeChannelState): string | null {
  if (channel.kind === "error") return channel.message;
  if (channel.kind === "idle") return channel.noticeError;
  return null;
}

export function dismissNoticeInState(
  prev: DismissedUpdates,
  notice: AppUpdateNotice,
  current: {
    nativeDismissKey: string;
    latestVersion: string | null;
    nativeAvailableVersion: string | null;
    hostBundleId: string | null;
  },
): DismissedUpdates {
  if (notice === "native-update-ready") return { ...prev, nativeVersion: current.nativeDismissKey };
  if (notice === "release-available") return { ...prev, releaseVersion: current.latestVersion };
  if (notice === "native-update-available") {
    return { ...prev, nativeAvailableVersion: current.nativeAvailableVersion };
  }
  return { ...prev, bundleId: current.hostBundleId };
}

export function resolveOfferKey(input: {
  notice: AppUpdateNotice | null;
  nativeVersion: string | null;
  nativeAvailableVersion: string | null;
  latestVersion: string | null;
  hostBundleId: string | undefined;
}): string | null {
  const { notice } = input;
  if (!notice) return null;
  if (notice === "native-update-ready") return `${notice}:${input.nativeVersion ?? ""}`;
  if (notice === "native-update-available") {
    return `${notice}:${input.nativeAvailableVersion ?? ""}`;
  }
  if (notice === "release-available") return `${notice}:${input.latestVersion ?? ""}`;
  return `${notice}:${input.hostBundleId ?? ""}`;
}

type ClassifiedManualCheck =
  | { outcome: "offered" }
  | { outcome: "up-to-date" }
  | { outcome: "error"; title: string; detail: string | null };

export function classifyManualCheckResult(input: {
  nextState: AppUpdateState;
  hostError: string | null;
  releaseFailed: boolean;
  nativeFailed: boolean;
  nativeError: string | null;
}): ClassifiedManualCheck {
  if (input.hostError !== null) {
    return {
      outcome: "error",
      title: pt("platform.updates.checkFailedTitle"),
      detail: input.hostError,
    };
  }
  if (
    input.nextState === "native-update-required" ||
    input.nextState === "native-update-ready" ||
    input.nextState === "update-ready"
  ) {
    return { outcome: "offered" };
  }
  if (input.releaseFailed && input.nativeFailed) {
    return {
      outcome: "error",
      title: pt("platform.updates.checkFailedTitle"),
      detail: input.nativeError,
    };
  }
  if (input.nativeFailed) {
    return {
      outcome: "error",
      title: pt("platform.updates.checkNativeFailedTitle"),
      detail: input.nativeError,
    };
  }
  if (input.releaseFailed) {
    return { outcome: "error", title: pt("platform.updates.npmUnreachable"), detail: null };
  }
  if (isUpdateOffered(input.nextState)) {
    return { outcome: "offered" };
  }
  return { outcome: "up-to-date" };
}

export function formatBuildTimestampTitle(iso: string): string | null {
  const date = parseBuildTime(iso);
  if (!date) return null;
  return localDateFormat({ dateStyle: "full", timeStyle: "long" }).format(date);
}
