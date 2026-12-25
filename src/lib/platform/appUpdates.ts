import { localDateFormat } from "../dateFormat";
import { errorText } from "../errorText";
import { batch, createSignal, getOwner, onCleanup, type Accessor } from "solid-js";
import { parseBundleManifest, type BundleManifest } from "./bundleManifest";
import { callEdgeRoute, type EdgeFetchPriority, type EdgeFetcher } from "./edgeClient";
import {
  checkNativeUpdate,
  getNativeUpdateStatus,
  hasNativeUpdater,
  relaunchNativeApp,
  shellNativeApi,
  type NativeShell,
  type NativeUpdateStatus,
} from "./platform";
import {
  isNewerVersion,
  parseReleaseCheck,
  readReleaseVersion,
  UPDATE_COMMAND,
  type ReleaseCheck,
} from "./releaseCheck";

export const BACKGROUND_CHECK_INTERVAL_MS = 5 * 60 * 1000;
export const BACKGROUND_POLL_INTERVAL_MS = 30 * 60 * 1000;
export const UP_TO_DATE_CLEAR_MS = 3000;
export const TESTFLIGHT_URL = "https://testflight.apple.com/join/aHVaThwA";
export const RELEASES_URL = "https://github.com/renhq-dev/ren/releases/latest";
const READY_DISMISS_FALLBACK = "__ready__";

type BundleState = "idle" | "up-to-date" | "update-ready" | "native-update-required" | "error";
type AppUpdateState =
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
  if (event.manual && event.release.error !== undefined) {
    return { kind: "error", latestVersion };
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

export function reduceNativeChannel(
  prev: NativeChannelState,
  event: NativeChannelEvent,
): NativeChannelState {
  switch (event.type) {
    case "sync": {
      if (prev.kind === "checking" || prev.kind === "installing") {
        return { ...prev, status: event.status };
      }
      if (event.status.status === "ready") {
        return { kind: "idle", status: event.status, noticeError: null };
      }
      if (prev.kind === "error") {
        return { ...prev, status: event.status };
      }
      return { kind: "idle", status: event.status, noticeError: prev.noticeError };
    }
    case "start-check":
      if (prev.kind === "installing") return prev;
      return { kind: "checking", status: prev.status, automatic: event.automatic };
    case "end-check":
      if (prev.kind !== "checking") return prev;
      return { kind: "idle", status: prev.status, noticeError: null };
    case "apply-check": {
      if (prev.kind === "installing") return prev;
      if (event.manual && event.status.status === "error") {
        return {
          kind: "error",
          status: event.status,
          message: event.status.message.trim() || "Couldn't check for app updates.",
        };
      }
      return { kind: "idle", status: event.status, noticeError: null };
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
      return { kind: "idle", status: event.status ?? prev.status, noticeError: event.message };
    case "install-error":
      return { kind: "error", status: event.status ?? prev.status, message: event.message };
    default:
      return prev;
  }
}

interface DismissedUpdates {
  bundleId: string | null;
  releaseVersion: string | null;
  nativeVersion: string | null;
  nativeAvailableVersion: string | null;
}

const INITIAL_DISMISSED: DismissedUpdates = {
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

export function formatAboutVersion(serverVersion: string, shell: NativeShell | null): string {
  const clientVersion = shell?.appVersion?.trim() || null;
  if (clientVersion && clientVersion !== serverVersion) {
    return `ren server v${serverVersion}, ren client v${clientVersion}`;
  }
  return `ren server v${serverVersion}`;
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
      title: "ren client ready",
      detail: version
        ? `ren client v${version} downloaded. Threads keep running.`
        : "ren client downloaded. Threads keep running.",
      command: null,
      action: { kind: "relaunch-app", label: "Restart app", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version },
    };
  }
  if (notice === "update-ready") {
    return {
      tone: "accent",
      title: "Update ready",
      detail: hostVersion
        ? `ren server is on v${hostVersion}. Reload to finish.`
        : "Reload to finish.",
      command: null,
      action: { kind: "reload", label: "Reload", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: hostVersion },
    };
  }
  if (notice === "native-update-required") {
    if (ios) {
      return {
        tone: "warn",
        title: "Update in TestFlight",
        detail: hostVersion
          ? `ren server requires a newer iOS client (v${hostVersion}).`
          : "ren server requires a newer iOS client.",
        command: null,
        action: { kind: "open-testflight", label: "Open TestFlight", variant: "primary" },
        secondaryAction: null,
      };
    }
    if (options.nativeStatus?.status === "ready") {
      return {
        tone: "warn",
        title: "Update ren client",
        detail: "ren server requires a newer ren client.",
        command: null,
        action: { kind: "relaunch-app", label: "Restart app", variant: "primary" },
        secondaryAction: { kind: "open-releases", label: "Releases ↗" },
      };
    }
    if (hasNativeUpdater(shell)) {
      return {
        tone: "warn",
        title: "Update ren client",
        detail: "ren server requires a newer ren client.",
        command: null,
        action: { kind: "install-native-update", label: "Install & restart", variant: "primary" },
        secondaryAction: { kind: "open-releases", label: "Releases ↗" },
      };
    }
    return {
      tone: "warn",
      title: "Update ren client",
      detail: "ren server requires a newer ren client.",
      command: null,
      action: { kind: "open-releases", label: "Releases ↗", variant: "primary" },
      secondaryAction: null,
    };
  }
  if (notice === "native-update-available") {
    const available = options.nativeAvailableVersion?.trim() || null;
    if (ios) {
      return {
        tone: "accent",
        title: available ? `ren client v${available}` : "Update in TestFlight",
        detail: "Update in TestFlight to match ren server.",
        command: null,
        action: { kind: "open-testflight", label: "Open TestFlight", variant: "primary" },
        secondaryAction: { kind: "open-changelog", label: "What's new", version: available },
      };
    }
    return {
      tone: "accent",
      title: available ? `ren client v${available}` : "Update ren client",
      detail: available
        ? `Quit and reopen ren to update, or download v${available}.`
        : "Quit and reopen ren to update.",
      command: null,
      action: { kind: "open-releases", label: "Releases ↗", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: available },
    };
  }
  const latest = options.latestVersion?.trim() || null;
  if (ios) {
    return {
      tone: "accent",
      title: latest ? `ren server v${latest}` : "ren server update",
      detail: `Run ${UPDATE_COMMAND} on ${hostName ?? "your host"}, then check again.`,
      command: null,
      action: { kind: "check-again", label: "Check again", variant: "secondary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: latest },
    };
  }
  return {
    tone: "accent",
    title: latest ? `ren server v${latest}` : "ren server update",
    detail: null,
    command: UPDATE_COMMAND,
    action: { kind: "copy-command", label: "Copy command", variant: "primary" },
    secondaryAction: { kind: "open-changelog", label: "What's new", version: latest },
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

export function formatBuildTimestampTitle(iso: string): string | null {
  const date = parseBuildTime(iso);
  if (!date) return null;
  return localDateFormat({ dateStyle: "full", timeStyle: "long" }).format(date);
}

interface UpdateFetchOptions {
  priority?: EdgeFetchPriority | undefined;
}

export async function fetchBundleManifest(
  fetcher?: EdgeFetcher,
  options?: UpdateFetchOptions,
): Promise<BundleManifest> {
  const result = await callEdgeRoute("bundleManifest", {
    cache: "no-store",
    acceptJson: true,
    priority: options?.priority,
    fetcher,
    parse: parseBundleManifest,
  });
  if (result.ok) return result.data;
  if (result.kind === "network") throw result.error;
  if (result.kind === "http") throw new Error(`HTTP ${result.status}`);
  throw new Error("Invalid bundle manifest");
}

export async function fetchReleaseCheck(
  force: boolean,
  fetcher?: EdgeFetcher,
  options?: UpdateFetchOptions,
): Promise<ReleaseCheck> {
  const result = await callEdgeRoute("releaseCheck", {
    query: force ? { force: true } : undefined,
    cache: "no-store",
    acceptJson: true,
    priority: options?.priority,
    fetcher,
    parse: parseReleaseCheck,
  });
  if (result.ok) return result.data;
  if (result.kind === "network") throw result.error;
  if (result.kind === "http") throw new Error(`HTTP ${result.status}`);
  throw new Error("Invalid release check");
}

type CheckOutcome = { seq: number; manifest: BundleManifest } | { seq: number; error: string };

export interface AppUpdatesStore {
  current: BundleManifest;
  shell: NativeShell | null;
  state: Accessor<AppUpdateState>;
  manualChecking: Accessor<boolean>;
  manualCheckSeq: Accessor<number>;
  hostManifest: Accessor<BundleManifest | null>;
  error: Accessor<string | null>;
  latestVersion: Accessor<string | null>;
  releaseFailed: Accessor<boolean>;
  nativeUpdateStatus: Accessor<NativeUpdateStatus>;
  nativeVersion: Accessor<string | null>;
  nativeAvailableVersion: Accessor<string | null>;
  nativeInstalling: Accessor<boolean>;
  nativeBusy: Accessor<boolean>;
  nativeFailed: Accessor<boolean>;
  nativeError: Accessor<string | null>;
  dismissedBundleId: Accessor<string | null>;
  dismissedReleaseVersion: Accessor<string | null>;
  dismissedNativeVersion: Accessor<string | null>;
  notice: Accessor<AppUpdateNotice | null>;
  checkNow: () => Promise<AppUpdateState>;
  checkInBackground: () => Promise<void>;
  checkManifestNow: () => Promise<void>;
  syncNativeUpdateStatus: () => Promise<void>;
  installNativeUpdate: () => Promise<void>;
  relaunchApp: () => Promise<void>;
  dismiss: () => void;
  reload: () => Promise<void>;
}

interface AppUpdatesOptions {
  current: BundleManifest;
  shell: NativeShell | null;
  autoCheck: boolean;
  fetchManifest?: ((options?: UpdateFetchOptions) => Promise<BundleManifest>) | undefined;
  fetchRelease?:
    | ((force: boolean, options?: UpdateFetchOptions) => Promise<ReleaseCheck>)
    | undefined;
  getNativeUpdateStatus?: (() => Promise<NativeUpdateStatus | null>) | undefined;
  checkNativeUpdate?:
    | ((options?: { automatic?: boolean }) => Promise<NativeUpdateStatus | null>)
    | undefined;
  relaunchNativeApp?: (() => Promise<void>) | undefined;
  now?: (() => number) | undefined;
  reload?: (() => void) | undefined;
}

export function createAppUpdatesStore(options: AppUpdatesOptions): AppUpdatesStore {
  const fetchManifest =
    options.fetchManifest ??
    ((fetchOptions?: UpdateFetchOptions) => fetchBundleManifest(undefined, fetchOptions));
  const fetchRelease =
    options.fetchRelease ??
    ((force: boolean, fetchOptions?: UpdateFetchOptions) =>
      fetchReleaseCheck(force, undefined, fetchOptions));
  const nativeSupported = hasNativeUpdater(options.shell);
  const readNativeStatus =
    options.getNativeUpdateStatus ?? (nativeSupported ? () => getNativeUpdateStatus() : null);
  const triggerNativeCheck =
    options.checkNativeUpdate ??
    (nativeSupported ? (opts?: { automatic?: boolean }) => checkNativeUpdate(opts) : null);
  const relaunchNative =
    options.relaunchNativeApp ?? (nativeSupported ? () => relaunchNativeApp() : null);
  const now = options.now ?? Date.now;
  const [bundleChannel, setBundleChannel] = createSignal<BundleChannelState>({ kind: "idle" });
  const [releaseChannel, setReleaseChannel] = createSignal<ReleaseChannelState>({
    kind: "idle",
    latestVersion: null,
  });
  const [nativeChannel, setNativeChannel] = createSignal<NativeChannelState>({
    kind: "idle",
    status: { status: "idle" },
    noticeError: null,
  });
  const [manualCheck, setManualCheck] = createSignal<{ checking: boolean; seq: number }>({
    checking: false,
    seq: 0,
  });
  const [dismissed, setDismissed] = createSignal<DismissedUpdates>(INITIAL_DISMISSED);

  const dispatchBundle = (event: BundleChannelEvent) =>
    setBundleChannel((prev) => reduceBundleChannel(prev, event));
  const dispatchRelease = (event: ReleaseChannelEvent) =>
    setReleaseChannel((prev) => reduceReleaseChannel(prev, event));
  const dispatchNative = (event: NativeChannelEvent) =>
    setNativeChannel((prev) => reduceNativeChannel(prev, event));

  const bundleState = (): BundleState => bundleChannel().kind;
  const manualChecking = () => manualCheck().checking;
  const manualCheckSeq = () => manualCheck().seq;
  const hostManifest = (): BundleManifest | null => {
    const channel = bundleChannel();
    return channel.kind === "idle" ? null : channel.hostManifest;
  };
  const error = (): string | null => {
    const channel = bundleChannel();
    if (channel.kind === "error") return channel.error;
    if (channel.kind === "update-ready" || channel.kind === "native-update-required") {
      return channel.checkError;
    }
    return null;
  };
  const latestVersion = () => releaseChannel().latestVersion;
  const releaseFailed = () => releaseChannel().kind === "error";
  const nativeUpdateStatus = () => nativeChannel().status;
  const nativeInstalling = () => nativeChannel().kind === "installing";
  const nativeFailed = () => nativeChannel().kind === "error";
  const nativeError = (): string | null => {
    const channel = nativeChannel();
    if (channel.kind === "error") return channel.message;
    if (channel.kind === "idle") return channel.noticeError;
    return null;
  };
  const dismissedBundleId = () => dismissed().bundleId;
  const dismissedReleaseVersion = () => dismissed().releaseVersion;
  const dismissedNativeVersion = () => dismissed().nativeVersion;
  const dismissedNativeAvailableVersion = () => dismissed().nativeAvailableVersion;

  let releaseSeq = 0;
  let manualReleaseSeq = 0;
  let manualReleasePending = 0;
  let nativeActionSeq = 0;
  let dismissSeq = 0;
  let manifestSeq = 0;
  let appliedManifestSeq = 0;
  let autoCheckedNativeVersion: string | null = null;
  let inFlight: Promise<CheckOutcome> | null = null;
  let lastAttemptAt: number | null = null;

  const nativeVersion = (): string | null => {
    const current = nativeUpdateStatus();
    if (current.status === "ready" || current.status === "installing") {
      return current.version.trim() || null;
    }
    return null;
  };

  const nativeAvailableVersion = (): string | null => {
    const shell = options.shell;
    const shellVersion = shell?.appVersion?.trim() || null;
    if (!shell || !shellVersion || nativeSupported) return null;
    if (shell.platform === "ios") {
      return isNewerVersion(options.current.appVersion, shellVersion)
        ? options.current.appVersion
        : null;
    }
    const target = higherVersion(options.current.appVersion, latestVersion());
    return target && isNewerVersion(target, shellVersion) ? target : null;
  };

  const nativeAutoCheckTarget = (): string | null => {
    const shellVersion = options.shell?.appVersion?.trim() || null;
    if (!nativeSupported || !shellVersion) return null;
    const target = higherVersion(
      higherVersion(options.current.appVersion, hostManifest()?.appVersion),
      latestVersion(),
    );
    return target && isNewerVersion(target, shellVersion) ? target : null;
  };

  const nativeBusy = (): boolean => {
    const channel = nativeChannel();
    return (
      channel.kind === "installing" ||
      channel.kind === "checking" ||
      channel.status.status === "checking" ||
      channel.status.status === "installing"
    );
  };

  const nativeDismissKey = () => nativeVersion() ?? READY_DISMISS_FALLBACK;

  const hasReleaseAvailable = (): boolean => {
    const latest = latestVersion();
    if (!latest) return false;
    const serverVersion =
      higherVersion(options.current.appVersion, hostManifest()?.appVersion) ??
      options.current.appVersion;
    return isNewerVersion(latest, serverVersion);
  };

  const activeNotices = (): AppUpdateNotice[] => {
    const list: AppUpdateNotice[] = [];
    const bundle = bundleState();
    if (bundle === "native-update-required") list.push("native-update-required");
    if (nativeUpdateStatus().status === "ready") list.push("native-update-ready");
    if (bundle === "update-ready") list.push("update-ready");
    if (hasReleaseAvailable()) list.push("release-available");
    if (nativeAvailableVersion() !== null) list.push("native-update-available");
    return list;
  };

  const isNoticeDismissed = (candidate: AppUpdateNotice): boolean => {
    if (candidate === "native-update-ready") {
      return nativeDismissKey() === dismissedNativeVersion();
    }
    if (candidate === "release-available") {
      return latestVersion() === dismissedReleaseVersion();
    }
    if (candidate === "native-update-available") {
      return nativeAvailableVersion() === dismissedNativeAvailableVersion();
    }
    return hostManifest()?.bundleId === dismissedBundleId();
  };

  const state = (): AppUpdateState => {
    const first = activeNotices().at(0);
    return first ?? bundleState();
  };

  const syncNativeUpdateStatus = async () => {
    if (!readNativeStatus) return;
    const next = await readNativeStatus().catch(() => null);
    if (!next) return;
    dispatchNative({ type: "sync", status: next });
  };

  const requestNativeCheck = async (automatic = false): Promise<NativeUpdateStatus | null> => {
    if (!triggerNativeCheck) return null;
    dispatchNative({ type: "start-check", automatic });
    try {
      return await triggerNativeCheck(automatic ? { automatic: true } : undefined).catch((err) => ({
        status: "error" as const,
        message: errorText(err, { fallback: "Couldn't check for app updates." }),
      }));
    } finally {
      dispatchNative({ type: "end-check" });
    }
  };

  const maybeAutoCheckNative = () => {
    if (!options.autoCheck || !triggerNativeCheck) return;
    if (manualChecking()) return;
    const target = nativeAutoCheckTarget();
    if (!target || target === autoCheckedNativeVersion) return;
    if (nativeBusy() || nativeUpdateStatus().status === "ready") return;
    autoCheckedNativeVersion = target;
    const seq = ++nativeActionSeq;
    void requestNativeCheck(true).then((result) => {
      if (!result || seq !== nativeActionSeq) return;
      dispatchNative({ type: "apply-check", status: result, manual: false });
    });
  };

  const requestRelease = async (force: boolean): Promise<() => void> => {
    if (!force && manualReleasePending > 0) return () => {};
    const seq = ++releaseSeq;
    if (force) {
      manualReleaseSeq = seq;
      manualReleasePending++;
    }
    const release = await (
      force ? fetchRelease(true) : fetchRelease(false, { priority: "low" })
    ).then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    );
    return () => {
      if (force) manualReleasePending--;
      if (seq !== releaseSeq || (!force && seq < manualReleaseSeq)) return;
      if (!release.ok) {
        dispatchRelease({ type: "network-error", manual: force });
        return;
      }
      dispatchRelease({ type: "response", release: release.value, manual: force });
    };
  };

  const request = (background: boolean): Promise<CheckOutcome> => {
    if (inFlight) return inFlight;
    const seq = ++manifestSeq;
    lastAttemptAt = now();
    inFlight = (background ? fetchManifest({ priority: "low" }) : fetchManifest()).then(
      (manifest) => ({ seq, manifest }),
      (err: unknown) => ({ seq, error: err instanceof Error ? err.message : String(err) }),
    );
    void inFlight.then(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const apply = (outcome: CheckOutcome, manual: boolean) => {
    if (outcome.seq < appliedManifestSeq) return;
    if ("manifest" in outcome) {
      appliedManifestSeq = outcome.seq;
      dispatchBundle({
        type: "manifest",
        current: options.current,
        manifest: outcome.manifest,
        shell: options.shell,
      });
      return;
    }
    if (!manual) return;
    appliedManifestSeq = outcome.seq;
    dispatchBundle({ type: "error", error: outcome.error, manual: true });
  };

  const checkNow = async () => {
    setManualCheck((prev) => ({ checking: true, seq: prev.seq + 1 }));
    const startDismissSeq = dismissSeq;
    const shouldCheckNative = Boolean(triggerNativeCheck) && !nativeInstalling();
    const nativeSeq = shouldCheckNative ? ++nativeActionSeq : 0;
    const [outcome, applyRelease, nativeOutcome] = await Promise.all([
      request(false),
      requestRelease(true),
      shouldCheckNative ? requestNativeCheck() : Promise.resolve(null),
    ]);
    batch(() => {
      apply(outcome, true);
      applyRelease();
      if (nativeOutcome && nativeSeq === nativeActionSeq) {
        dispatchNative({ type: "apply-check", status: nativeOutcome, manual: true });
      }
      if (dismissSeq === startDismissSeq) {
        setDismissed((prev) => ({
          bundleId: "manifest" in outcome ? null : prev.bundleId,
          releaseVersion: !releaseFailed() ? null : prev.releaseVersion,
          nativeVersion: !nativeFailed() ? null : prev.nativeVersion,
          nativeAvailableVersion: !nativeFailed() ? null : prev.nativeAvailableVersion,
        }));
      }
      setManualCheck((prev) => ({ ...prev, checking: false }));
    });
    return state();
  };

  const relaunchApp = async () => {
    if (nativeInstalling() || !relaunchNative) return;
    nativeActionSeq++;
    dispatchNative({ type: "start-install" });
    try {
      await relaunchNative();
      dispatchNative({ type: "finish-install" });
    } catch (err) {
      dispatchNative({
        type: "install-notice",
        message: errorText(err, { fallback: "Couldn't restart ren." }),
      });
    }
  };

  const installNativeUpdate = async () => {
    if (nativeInstalling() || !triggerNativeCheck || !relaunchNative) return;
    nativeActionSeq++;
    dispatchNative({ type: "start-install" });
    try {
      if (nativeUpdateStatus().status === "ready") {
        await relaunchNative();
        dispatchNative({ type: "finish-install" });
        return;
      }
      const result = await triggerNativeCheck();
      if (!result) {
        dispatchNative({
          type: "install-notice",
          message: "App updater is unavailable. Download from Releases.",
        });
        return;
      }
      dispatchNative({ type: "install-status", status: result });
      if (result.status === "ready") {
        await relaunchNative();
        dispatchNative({ type: "finish-install", status: result });
        return;
      }
      if (result.status === "error") {
        dispatchNative({
          type: "install-error",
          status: result,
          message: result.message.trim() || "Couldn't install the app update.",
        });
        return;
      }
      dispatchNative({
        type: "install-notice",
        status: result,
        message: "No newer app build is published yet.",
      });
    } catch (err) {
      dispatchNative({
        type: "install-error",
        message: errorText(err, { fallback: "Couldn't install the app update." }),
      });
    }
  };

  const reloadPage = options.reload ?? (() => window.location.reload());
  let reloading = false;
  const reload = async () => {
    if (reloading) return;
    if (!options.shell) {
      reloadPage();
      return;
    }
    reloading = true;
    setManualCheck((prev) => ({ ...prev, checking: true }));
    const outcome = await request(false);
    batch(() => {
      apply(outcome, true);
      setManualCheck((prev) => ({ ...prev, checking: false }));
    });
    const compatible =
      "manifest" in outcome &&
      evaluateBundleUpdate(options.current, outcome.manifest, options.shell) === "update-ready";
    if (compatible) {
      reloadPage();
      return;
    }
    reloading = false;
  };

  const checkManifestNow = async () => {
    if (!options.autoCheck) return;
    apply(await request(true), false);
    maybeAutoCheckNative();
  };

  const checkInBackground = async () => {
    if (!options.autoCheck) return;
    if (!inFlight && lastAttemptAt !== null && now() - lastAttemptAt < BACKGROUND_CHECK_INTERVAL_MS)
      return;
    const release = requestRelease(false);
    const native = syncNativeUpdateStatus();
    apply(await request(true), false);
    (await release)();
    await native;
    maybeAutoCheckNative();
  };

  const notice = (): AppUpdateNotice | null =>
    activeNotices().find((candidate) => !isNoticeDismissed(candidate)) ?? null;

  return {
    current: options.current,
    shell: options.shell,
    state,
    manualChecking,
    manualCheckSeq,
    hostManifest,
    error,
    latestVersion,
    releaseFailed,
    nativeUpdateStatus,
    nativeVersion,
    nativeAvailableVersion,
    nativeInstalling,
    nativeBusy,
    nativeFailed,
    nativeError,
    dismissedBundleId,
    dismissedReleaseVersion,
    dismissedNativeVersion,
    notice,
    checkNow,
    checkInBackground,
    checkManifestNow,
    syncNativeUpdateStatus,
    installNativeUpdate,
    relaunchApp,
    dismiss: () => {
      dismissSeq++;
      const current = notice();
      if (!current) return;
      if (current === "native-update-ready") {
        setDismissed((prev) => ({ ...prev, nativeVersion: nativeDismissKey() }));
      } else if (current === "release-available") {
        setDismissed((prev) => ({ ...prev, releaseVersion: latestVersion() }));
      } else if (current === "native-update-available") {
        setDismissed((prev) => ({ ...prev, nativeAvailableVersion: nativeAvailableVersion() }));
      } else {
        setDismissed((prev) => ({ ...prev, bundleId: hostManifest()?.bundleId ?? null }));
      }
    },
    reload,
  };
}

export function createManualUpdateCheck(
  updates: Accessor<AppUpdatesStore>,
  options: { upToDateMs?: number } = {},
) {
  const upToDateMs = options.upToDateMs ?? UP_TO_DATE_CLEAR_MS;
  const [rawFeedback, setRawFeedback] = createSignal<ManualCheckFeedback>({ kind: "idle" });
  let seq = 0;
  let errorOfferKey: string | null = null;
  let feedbackCheckSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const offerKey = (): string | null => {
    const store = updates();
    const current = store.notice();
    if (!current) return null;
    if (current === "native-update-ready") return `${current}:${store.nativeVersion() ?? ""}`;
    if (current === "native-update-available") {
      return `${current}:${store.nativeAvailableVersion() ?? ""}`;
    }
    if (current === "release-available") return `${current}:${store.latestVersion() ?? ""}`;
    return `${current}:${store.hostManifest()?.bundleId ?? ""}`;
  };

  const setErrorFeedback = (checkSeq: number, title: string, detail: string | null) => {
    feedbackCheckSeq = checkSeq;
    errorOfferKey = offerKey();
    setRawFeedback({ kind: "error", title, detail });
  };

  const feedback = (): ManualCheckFeedback => {
    const current = rawFeedback();
    if (current.kind === "error" || current.kind === "up-to-date") {
      if (updates().manualCheckSeq() !== feedbackCheckSeq) return { kind: "idle" };
      if (current.kind === "error") {
        const activeKey = offerKey();
        if (activeKey !== null && activeKey !== errorOfferKey) return { kind: "idle" };
      }
    }
    return current;
  };

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  if (getOwner()) {
    onCleanup(() => {
      seq++;
      clearTimer();
    });
  }

  const run = async (): Promise<ManualCheckOutcome | null> => {
    const store = updates();
    if (store.manualChecking()) return null;
    clearTimer();
    const runSeq = ++seq;
    errorOfferKey = null;
    setRawFeedback({ kind: "checking" });
    const checkPromise = store.checkNow();
    const checkSeq = store.manualCheckSeq();
    const nextState = await checkPromise;
    if (runSeq !== seq) return null;
    const hostError = store.error();
    if (hostError !== null) {
      setErrorFeedback(checkSeq, "Couldn't check for updates", hostError);
      return "error";
    }
    if (
      nextState === "native-update-required" ||
      nextState === "native-update-ready" ||
      nextState === "update-ready"
    ) {
      setRawFeedback({ kind: "idle" });
      return "offered";
    }
    if (store.releaseFailed() && store.nativeFailed()) {
      setErrorFeedback(checkSeq, "Couldn't check for updates", store.nativeError());
      return "error";
    }
    if (store.nativeFailed()) {
      setErrorFeedback(checkSeq, "Couldn't check for app updates", store.nativeError());
      return "error";
    }
    if (store.releaseFailed()) {
      setErrorFeedback(checkSeq, "Couldn't reach npm", null);
      return "error";
    }
    if (isUpdateOffered(nextState)) {
      setRawFeedback({ kind: "idle" });
      return "offered";
    }
    feedbackCheckSeq = checkSeq;
    setRawFeedback({ kind: "up-to-date" });
    timer = setTimeout(() => {
      timer = undefined;
      if (runSeq === seq) setRawFeedback({ kind: "idle" });
    }, upToDateMs);
    return "up-to-date";
  };

  const dismissError = () => {
    seq++;
    clearTimer();
    errorOfferKey = null;
    setRawFeedback({ kind: "idle" });
  };

  return { feedback, run, dismissError };
}
