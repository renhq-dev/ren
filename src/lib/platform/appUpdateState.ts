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
const READY_DISMISS_FALLBACK = "__ready__";

export type BundleState =
  | "idle"
  | "up-to-date"
  | "update-ready"
  | "native-update-required"
  | "error";
const NOTICE_FIELD = {
  "native-update-required": "bundleId",
  "update-ready": "bundleId",
  "native-update-ready": "nativeVersion",
  "release-available": "releaseVersion",
  "native-update-available": "nativeAvailableVersion",
} as const;

export type AppUpdateNotice = keyof typeof NOTICE_FIELD;
export type AppUpdateState = BundleState | AppUpdateNotice;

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
  if (event.release.disabled) return { kind: "loaded", latestVersion: null };
  if (event.release.error === undefined)
    return { kind: "loaded", latestVersion: event.release.latestVersion };
  const latestVersion = event.release.latestVersion || prev.latestVersion;
  if (event.manual || prev.kind === "error") return { kind: "error", latestVersion };
  return prev.kind === "idle" && latestVersion === null ? prev : { kind: "loaded", latestVersion };
}

export type NativeChannelState =
  | { kind: "idle"; status: NativeUpdateStatus; noticeError: string | null }
  | { kind: "checking"; status: NativeUpdateStatus }
  | { kind: "installing"; status: NativeUpdateStatus }
  | { kind: "error"; status: NativeUpdateStatus; message: string };

export type NativeChannelEvent =
  | { type: "sync"; status: NativeUpdateStatus }
  | { type: "start-check" }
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
  if (prevStatus.status !== "ready" && !(protectInstalling && prevStatus.status === "installing"))
    return nextStatus;
  if (
    nextStatus.status !== "ready" &&
    !(prevStatus.status === "installing" && nextStatus.status === "installing")
  )
    return prevStatus;
  return isOlderNativeVersion(prevStatus.version, nextStatus.version) ? prevStatus : nextStatus;
}

export function reduceNativeChannel(
  prev: NativeChannelState,
  event: NativeChannelEvent,
): NativeChannelState {
  switch (event.type) {
    case "sync": {
      const nextStatus = preserveNativeStatus(prev.status, event.status, false);
      if (event.status.status === "ready" && (prev.kind === "idle" || prev.kind === "error"))
        return { kind: "idle", status: nextStatus, noticeError: null };
      return { ...prev, status: nextStatus };
    }
    case "start-check":
      if (prev.kind === "installing") return prev;
      return { kind: "checking", status: prev.status };
    case "end-check":
      if (prev.kind !== "checking") return prev;
      return { kind: "idle", status: prev.status, noticeError: null };
    case "apply-check": {
      if (prev.kind === "installing") return prev;
      const nextStatus = preserveNativeStatus(prev.status, event.status, true);
      if (event.status.status !== "error")
        return { kind: "idle", status: nextStatus, noticeError: null };
      if (!event.manual)
        return prev.kind === "error"
          ? { ...prev, status: nextStatus }
          : { kind: "idle", status: nextStatus, noticeError: null };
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
    case "start-install":
      if (prev.kind === "installing") return prev;
      return { kind: "installing", status: prev.status };
    case "install-status":
      return prev.kind === "installing" ? { kind: "installing", status: event.status } : prev;
    case "finish-install":
    case "install-notice":
    case "install-error": {
      if (prev.kind !== "installing") return prev;
      const status = event.status ?? prev.status;
      if (event.type === "install-error") return { kind: "error", status, message: event.message };
      return {
        kind: "idle",
        status,
        noticeError: event.type === "install-notice" ? event.message : null,
      };
    }
    default:
      return prev;
  }
}

export type UpdateVersions = Record<(typeof NOTICE_FIELD)[AppUpdateNotice], string | null>;

export const INITIAL_DISMISSED: UpdateVersions = {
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
  if (!shellVersion || nativeSupported || isIosShell(shell)) return null;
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

function dismissalKey(field: keyof UpdateVersions, versions: UpdateVersions) {
  return versions[field] ?? (field === "nativeVersion" ? READY_DISMISS_FALLBACK : null);
}

export function isNoticeDismissed(
  notice: AppUpdateNotice,
  dismissed: UpdateVersions,
  current: UpdateVersions,
): boolean {
  const field = NOTICE_FIELD[notice];
  return dismissed[field] !== null && dismissed[field] === dismissalKey(field, current);
}

export function dismissNoticeInState(
  prev: UpdateVersions,
  notice: AppUpdateNotice,
  current: UpdateVersions,
): UpdateVersions {
  const field = NOTICE_FIELD[notice];
  return { ...prev, [field]: dismissalKey(field, current) };
}

export function resolveOfferKey(notice: AppUpdateNotice | null, current: UpdateVersions) {
  return notice ? `${notice}:${current[NOTICE_FIELD[notice]] ?? ""}` : null;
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

const PRIMARY_LABEL = {
  reload: "startup.reload",
  "copy-command": "platform.updates.actionCopyCommand",
  "open-safari": "platform.updates.actionOpenSafari",
  "relaunch-app": "platform.updates.actionRestartApp",
  "install-native-update": "platform.updates.actionInstallAndRestart",
  "open-releases": "platform.updates.actionReleases",
} as const;

type SidebarUpdateSecondaryAction =
  | { kind: "open-testflight" | "open-releases"; label: string }
  | { kind: "open-changelog"; label: string; version: string | null };

export type SidebarUpdateActionKind =
  | keyof typeof PRIMARY_LABEL
  | SidebarUpdateSecondaryAction["kind"];

function primary(kind: keyof typeof PRIMARY_LABEL) {
  return { kind, label: pt(PRIMARY_LABEL[kind]), variant: "primary" as const };
}

function changelog(version: string | null): SidebarUpdateSecondaryAction {
  return { kind: "open-changelog", label: pt("platform.updates.actionWhatsNew"), version };
}

interface SidebarUpdateSpec {
  tone: "accent" | "warn";
  title: string;
  detail: string | null;
  command: string | null;
  action: ReturnType<typeof primary>;
  secondaryAction: SidebarUpdateSecondaryAction | null;
}

export function sidebarUpdateSpec(
  notice: AppUpdateNotice,
  shell: NativeShell | null,
  options: {
    latestVersion?: string | null | undefined;
    hostVersion?: string | null | undefined;
    nativeStatus?: NativeUpdateStatus | null | undefined;
    nativeVersion?: string | null | undefined;
    nativeAvailableVersion?: string | null | undefined;
  } = {},
): SidebarUpdateSpec {
  if (notice === "native-update-ready" || notice === "update-ready") {
    const native = notice === "native-update-ready";
    const key = native ? "clientReady" : "bundleReady";
    const version = native
      ? options.nativeVersion?.trim() ||
        (options.nativeStatus?.status === "ready" && options.nativeStatus.version.trim()) ||
        null
      : options.hostVersion?.trim() || null;
    return {
      tone: "accent",
      title: pt(`platform.updates.${key}Title`),
      detail: version
        ? pt(`platform.updates.${key}DetailVersion`, { version })
        : pt(`platform.updates.${key}Detail`),
      command: null,
      action: primary(native ? "relaunch-app" : "reload"),
      secondaryAction: changelog(version),
    };
  }
  if (notice === "native-update-required") {
    if (isIosShell(shell)) {
      return {
        tone: "warn",
        title: pt("platform.updates.iosRequiredTitle"),
        detail: pt("platform.updates.iosRequiredDetail"),
        command: null,
        action: primary("open-safari"),
        secondaryAction: {
          kind: "open-testflight",
          label: pt("platform.updates.actionTestFlight"),
        },
      };
    }
    const action =
      options.nativeStatus?.status === "ready"
        ? "relaunch-app"
        : hasNativeUpdater(shell)
          ? "install-native-update"
          : "open-releases";
    return {
      tone: "warn",
      title: pt("platform.updates.updateClientTitle"),
      detail: pt("platform.updates.clientRequiredDetail"),
      command: null,
      action: primary(action),
      secondaryAction:
        action === "open-releases"
          ? null
          : { kind: "open-releases", label: pt("platform.updates.actionReleases") },
    };
  }
  if (notice === "native-update-available") {
    const version = options.nativeAvailableVersion?.trim() || null;
    return {
      tone: "accent",
      title: version
        ? pt("platform.updates.clientVersionTitle", { version })
        : pt("platform.updates.updateClientTitle"),
      detail: version
        ? pt("platform.updates.macAvailableDetailVersion", { version })
        : pt("platform.updates.macAvailableDetail"),
      command: null,
      action: primary("open-releases"),
      secondaryAction: changelog(version),
    };
  }
  const version = options.latestVersion?.trim() || null;
  return {
    tone: "accent",
    title: version
      ? pt("platform.updates.serverVersionTitle", { version })
      : pt("platform.updates.serverUpdateTitle"),
    detail: null,
    command: UPDATE_COMMAND,
    action: primary("copy-command"),
    secondaryAction: changelog(version),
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
  if (input.nativeFailed) {
    return {
      outcome: "error",
      title: input.releaseFailed
        ? pt("platform.updates.checkFailedTitle")
        : pt("platform.updates.checkNativeFailedTitle"),
      detail: input.nativeError,
    };
  }
  if (input.releaseFailed) {
    return { outcome: "error", title: pt("platform.updates.npmUnreachable"), detail: null };
  }
  if (Object.hasOwn(NOTICE_FIELD, input.nextState)) {
    return { outcome: "offered" };
  }
  return { outcome: "up-to-date" };
}

export function formatBuildTimestampTitle(iso: string): string | null {
  const date = parseBuildTime(iso);
  if (!date) return null;
  return localDateFormat({ dateStyle: "full", timeStyle: "long" }).format(date);
}
