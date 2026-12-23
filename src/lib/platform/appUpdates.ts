import { localDateFormat } from "../dateFormat";
import { errorText } from "../errorText";
import { batch, createSignal, type Accessor } from "solid-js";
import { parseBundleManifest, type BundleManifest } from "./bundleManifest";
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
  RELEASE_CHECK_URL,
  UPDATE_COMMAND,
  type ReleaseCheck,
} from "./releaseCheck";

export const BACKGROUND_CHECK_INTERVAL_MS = 5 * 60 * 1000;
export const TESTFLIGHT_URL = "https://testflight.apple.com/join/aHVaThwA";
export const RELEASES_URL = "https://github.com/renhq-dev/ren/releases/latest";
const BUNDLE_MANIFEST_URL = "/api/bundle-manifest";
const READY_DISMISS_FALLBACK = "__ready__";

type BundleState = "idle" | "up-to-date" | "update-ready" | "native-update-required" | "error";
type AppUpdateState = BundleState | "native-update-ready" | "release-available";
export type AppUpdateNotice =
  | "native-update-required"
  | "native-update-ready"
  | "update-ready"
  | "release-available";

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

export function nativeUpdateText(shell: NativeShell | null): string {
  return isIosShell(shell) ? "Update ren in TestFlight" : "Update ren app";
}

export interface AppUpdateStatus {
  text: string;
  tone: "accent" | "warn" | "danger" | null;
  confirmed: boolean;
}

export function updateNoticeText(
  notice: AppUpdateNotice,
  shell: NativeShell | null,
  latestVersion: string | null,
  nativeVersion: string | null = null,
): string {
  if (notice === "update-ready") return "Update ready";
  if (notice === "native-update-ready") {
    const version = nativeVersion?.trim();
    return version ? `ren app v${version} ready` : "ren app update ready";
  }
  if (notice === "release-available") {
    return isIosShell(shell)
      ? `Host update v${latestVersion} available`
      : `ren v${latestVersion} available`;
  }
  return nativeUpdateText(shell);
}

export type UpdateNoticeActionKind =
  | "reload"
  | "copy-command"
  | "open-hosts"
  | "open-testflight"
  | "relaunch-app"
  | "install-native-update"
  | "open-releases";

export function updateNoticeAction(
  notice: AppUpdateNotice,
  shell: NativeShell | null,
  nativeStatus: NativeUpdateStatus | null = null,
): { kind: UpdateNoticeActionKind; label: string } | null {
  if (notice === "update-ready") return { kind: "reload", label: "Reload" };
  if (notice === "native-update-ready") {
    return { kind: "relaunch-app", label: "Restart app" };
  }
  if (notice === "release-available") {
    return isIosShell(shell)
      ? { kind: "open-hosts", label: "Open Hosts" }
      : { kind: "copy-command", label: "Copy command" };
  }
  if (isIosShell(shell)) {
    return { kind: "open-testflight", label: "Open TestFlight" };
  }
  if (nativeStatus?.status === "ready") {
    return { kind: "relaunch-app", label: "Restart app" };
  }
  if (hasNativeUpdater(shell)) {
    return { kind: "install-native-update", label: "Install & restart" };
  }
  return { kind: "open-releases", label: "Releases ↗" };
}

export function appUpdateStatus(
  state: AppUpdateState,
  shell: NativeShell | null,
  release: {
    latestVersion: string | null;
    failed: boolean;
    nativeVersion?: string | null;
    nativeFailed?: boolean;
  },
  justChecked = false,
): AppUpdateStatus | null {
  if (state === "update-ready") {
    return { text: updateNoticeText(state, shell, null), tone: "accent", confirmed: false };
  }
  if (state === "native-update-ready") {
    return {
      text: updateNoticeText(state, shell, null, release.nativeVersion ?? null),
      tone: "accent",
      confirmed: false,
    };
  }
  if (state === "native-update-required") {
    return { text: updateNoticeText(state, shell, null), tone: "warn", confirmed: false };
  }
  if (state === "release-available") {
    const title = updateNoticeText(state, shell, release.latestVersion);
    const where = isIosShell(shell) ? " on your host" : "";
    return {
      text: `${title}, run ${UPDATE_COMMAND}${where}`,
      tone: "accent",
      confirmed: false,
    };
  }
  if (state === "up-to-date") {
    if (release.failed && release.nativeFailed) {
      return { text: "Couldn't check for updates", tone: null, confirmed: false };
    }
    if (release.nativeFailed) {
      return { text: "Couldn't check for app updates", tone: null, confirmed: false };
    }
    return release.failed
      ? { text: "Couldn't reach npm", tone: null, confirmed: false }
      : { text: "Up to date", tone: null, confirmed: justChecked };
  }
  if (state === "error")
    return { text: "Couldn't check for updates", tone: "danger", confirmed: false };
  return null;
}

export function isUpdateOffered(state: AppUpdateState): state is AppUpdateNotice {
  return (
    state === "update-ready" ||
    state === "native-update-ready" ||
    state === "native-update-required" ||
    state === "release-available"
  );
}

type UpdateCalloutAction =
  | "reload"
  | "copy-command"
  | "check-again"
  | "open-testflight"
  | "relaunch-app"
  | "install-native-update"
  | "open-releases";

export interface UpdateCalloutSpec {
  tone: "accent" | "warn";
  icon: "reload" | "download" | "host" | "smartphone" | "app";
  title: string;
  badge: string | null;
  detail: string;
  command: string | null;
  meta: string | null;
  action: UpdateCalloutAction | null;
  secondaryAction: "open-releases" | null;
}

export function updateCallout(
  notice: AppUpdateNotice,
  shell: NativeShell | null,
  options: {
    currentVersion?: string | null;
    latestVersion?: string | null;
    hostVersion?: string | null;
    hostLabel?: string | null;
    nativeStatus?: NativeUpdateStatus | null;
    nativeVersion?: string | null;
  } = {},
): UpdateCalloutSpec {
  const ios = isIosShell(shell);
  const hostName = options.hostLabel?.trim() || null;
  if (notice === "update-ready") {
    return {
      tone: "accent",
      icon: "reload",
      title: updateNoticeText(notice, shell, null),
      badge: options.hostVersion ? `v${options.hostVersion}` : null,
      detail: "Your host is already on the latest build. Reload this window to finish.",
      command: null,
      meta: "No threads will be stopped",
      action: "reload",
      secondaryAction: null,
    };
  }
  if (notice === "native-update-ready") {
    const version =
      options.nativeVersion?.trim() ||
      (options.nativeStatus?.status === "ready" ? options.nativeStatus.version.trim() : "") ||
      null;
    return {
      tone: "accent",
      icon: "app",
      title: "Mac app update ready",
      badge: version ? `v${version}` : null,
      detail:
        "A newer version of ren.app finished downloading in the background. Restart the app to apply it.",
      command: null,
      meta: "Running threads keep going on your host",
      action: "relaunch-app",
      secondaryAction: null,
    };
  }
  if (notice === "native-update-required") {
    if (ios) {
      return {
        tone: "warn",
        icon: "smartphone",
        title: updateNoticeText(notice, shell, null),
        badge: options.hostVersion ? `v${options.hostVersion}` : null,
        detail:
          "Your host requires a newer version of the ren iOS app. Update in TestFlight before reconnecting.",
        command: null,
        meta: null,
        action: "open-testflight",
        secondaryAction: null,
      };
    }
    if (options.nativeStatus?.status === "ready") {
      return {
        tone: "warn",
        icon: "app",
        title: updateNoticeText(notice, shell, null),
        badge: options.hostVersion ? `v${options.hostVersion}` : null,
        detail:
          "Your host requires a newer version of the ren app. Restart the app to apply the downloaded update.",
        command: null,
        meta: null,
        action: "relaunch-app",
        secondaryAction: "open-releases",
      };
    }
    const updater = hasNativeUpdater(shell);
    return {
      tone: "warn",
      icon: "app",
      title: updateNoticeText(notice, shell, null),
      badge: options.hostVersion ? `v${options.hostVersion}` : null,
      detail:
        "Your host requires a newer version of the ren app. Install the latest app build before reconnecting.",
      command: null,
      meta: null,
      action: updater ? "install-native-update" : "open-releases",
      secondaryAction: updater ? "open-releases" : null,
    };
  }
  const latest = options.latestVersion ?? null;
  const title = updateNoticeText(notice, shell, latest);
  if (ios) {
    return {
      tone: "accent",
      icon: "host",
      title,
      badge: hostName,
      detail: `Run ${UPDATE_COMMAND} in a terminal on ${hostName ?? "your host"}. Tap Check again once the host restarts, then reload.`,
      command: null,
      meta: null,
      action: "check-again",
      secondaryAction: null,
    };
  }
  const current = options.currentVersion ?? null;
  const badge = current && latest ? `v${current} → v${latest}` : latest ? `v${latest}` : null;
  return {
    tone: "accent",
    icon: "download",
    title,
    badge,
    detail: `Run this on ${hostName ?? "your host"} to update ren, then reload.`,
    command: UPDATE_COMMAND,
    meta: null,
    action: "copy-command",
    secondaryAction: null,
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

export function shouldShowUpdateNotice(input: {
  notice: AppUpdateNotice | null;
  booted: boolean;
  otherNotice: boolean;
  composing: boolean;
  dictating: boolean;
}): boolean {
  return (
    input.notice !== null &&
    input.booted &&
    !input.otherNotice &&
    !input.composing &&
    !input.dictating
  );
}

export async function fetchBundleManifest(fetcher: typeof fetch = fetch): Promise<BundleManifest> {
  const res = await fetcher(BUNDLE_MANIFEST_URL, {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const manifest = parseBundleManifest(await res.json());
  if (!manifest) throw new Error("Invalid bundle manifest");
  return manifest;
}

export async function fetchReleaseCheck(
  force: boolean,
  fetcher: typeof fetch = fetch,
): Promise<ReleaseCheck> {
  const res = await fetcher(force ? `${RELEASE_CHECK_URL}?force=1` : RELEASE_CHECK_URL, {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const release = parseReleaseCheck(await res.json());
  if (!release) throw new Error("Invalid release check");
  return release;
}

type CheckOutcome = { manifest: BundleManifest } | { error: string };

export interface AppUpdatesStore {
  current: BundleManifest;
  shell: NativeShell | null;
  state: Accessor<AppUpdateState>;
  checking: Accessor<boolean>;
  manualChecking: Accessor<boolean>;
  hostManifest: Accessor<BundleManifest | null>;
  lastCheckedAt: Accessor<number | null>;
  error: Accessor<string | null>;
  latestVersion: Accessor<string | null>;
  releaseFailed: Accessor<boolean>;
  nativeUpdateStatus: Accessor<NativeUpdateStatus>;
  nativeVersion: Accessor<string | null>;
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
  fetchManifest?: () => Promise<BundleManifest>;
  fetchRelease?: (force: boolean) => Promise<ReleaseCheck>;
  getNativeUpdateStatus?: () => Promise<NativeUpdateStatus | null>;
  checkNativeUpdate?: () => Promise<NativeUpdateStatus | null>;
  relaunchNativeApp?: () => Promise<void>;
  now?: () => number;
  reload?: () => void;
}

export function createAppUpdatesStore(options: AppUpdatesOptions): AppUpdatesStore {
  const fetchManifest = options.fetchManifest ?? (() => fetchBundleManifest());
  const fetchRelease = options.fetchRelease ?? ((force: boolean) => fetchReleaseCheck(force));
  const nativeSupported = hasNativeUpdater(options.shell);
  const readNativeStatus =
    options.getNativeUpdateStatus ?? (nativeSupported ? () => getNativeUpdateStatus() : null);
  const triggerNativeCheck =
    options.checkNativeUpdate ?? (nativeSupported ? () => checkNativeUpdate() : null);
  const relaunchNative =
    options.relaunchNativeApp ?? (nativeSupported ? () => relaunchNativeApp() : null);
  const now = options.now ?? Date.now;
  const [bundleState, setBundleState] = createSignal<BundleState>("idle");
  const [checking, setChecking] = createSignal(false);
  const [manualChecking, setManualChecking] = createSignal(false);
  const [hostManifest, setHostManifest] = createSignal<BundleManifest | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = createSignal<number | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [dismissedBundleId, setDismissedBundleId] = createSignal<string | null>(null);
  const [latestVersion, setLatestVersion] = createSignal<string | null>(null);
  const [releaseFailed, setReleaseFailed] = createSignal(false);
  const [dismissedReleaseVersion, setDismissedReleaseVersion] = createSignal<string | null>(null);
  const [nativeUpdateStatus, setNativeUpdateStatus] = createSignal<NativeUpdateStatus>({
    status: "idle",
  });
  const [nativeChecking, setNativeChecking] = createSignal(false);
  const [nativeInstalling, setNativeInstalling] = createSignal(false);
  const [nativeFailed, setNativeFailed] = createSignal(false);
  const [nativeError, setNativeError] = createSignal<string | null>(null);
  const [dismissedNativeVersion, setDismissedNativeVersion] = createSignal<string | null>(null);
  let releaseSeq = 0;
  let manualReleaseSeq = 0;
  let manualReleasePending = 0;
  let nativeActionSeq = 0;
  let inFlight: Promise<CheckOutcome> | null = null;
  let lastAttemptAt: number | null = null;

  const nativeVersion = (): string | null => {
    const current = nativeUpdateStatus();
    if (current.status === "ready" || current.status === "installing") {
      return current.version.trim() || null;
    }
    return null;
  };

  const nativeBusy = (): boolean => {
    const status = nativeUpdateStatus().status;
    return (
      nativeInstalling() || nativeChecking() || status === "checking" || status === "installing"
    );
  };

  const nativeDismissKey = () => nativeVersion() ?? READY_DISMISS_FALLBACK;

  const state = (): AppUpdateState => {
    const bundle = bundleState();
    if (bundle === "native-update-required") return bundle;
    if (nativeUpdateStatus().status === "ready") return "native-update-ready";
    if (bundle === "update-ready") return bundle;
    const latest = latestVersion();
    return latest && isNewerVersion(latest, options.current.appVersion)
      ? "release-available"
      : bundle;
  };

  const syncNativeUpdateStatus = async () => {
    if (!readNativeStatus) return;
    const next = await readNativeStatus().catch(() => null);
    if (!next) return;
    batch(() => {
      setNativeUpdateStatus(next);
      if (next.status === "ready") {
        setNativeFailed(false);
        setNativeError(null);
      }
    });
  };

  const requestNativeCheck = async (): Promise<NativeUpdateStatus | null> => {
    if (!triggerNativeCheck) return null;
    setNativeChecking(true);
    try {
      return await triggerNativeCheck().catch((err) => ({
        status: "error" as const,
        message: errorText(err, { fallback: "Couldn't check for app updates." }),
      }));
    } finally {
      setNativeChecking(false);
    }
  };

  const requestRelease = async (force: boolean): Promise<() => void> => {
    if (!force && manualReleasePending > 0) return () => {};
    const seq = ++releaseSeq;
    if (force) {
      manualReleaseSeq = seq;
      manualReleasePending++;
    }
    const release = await fetchRelease(force).then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    );
    return () => {
      if (force) manualReleasePending--;
      if (seq !== releaseSeq || (!force && seq < manualReleaseSeq)) return;
      if (!release.ok) {
        if (force) setReleaseFailed(true);
        return;
      }
      batch(() => {
        setReleaseFailed(force && release.value.error !== undefined);
        if (release.value.latestVersion || release.value.error === undefined) {
          setLatestVersion(release.value.latestVersion);
        }
      });
    };
  };

  const request = (): Promise<CheckOutcome> => {
    if (inFlight) return inFlight;
    lastAttemptAt = now();
    setChecking(true);
    inFlight = fetchManifest().then(
      (manifest) => ({ manifest }),
      (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
    );
    void inFlight.then(() => {
      inFlight = null;
      setChecking(false);
    });
    return inFlight;
  };

  const apply = (outcome: CheckOutcome, manual: boolean) => {
    if ("manifest" in outcome) {
      setHostManifest(outcome.manifest);
      setLastCheckedAt(now());
      setError(null);
      setBundleState(evaluateBundleUpdate(options.current, outcome.manifest, options.shell));
      return;
    }
    if (!manual) return;
    setError(outcome.error);
    if (bundleState() !== "update-ready" && bundleState() !== "native-update-required")
      setBundleState("error");
  };

  const checkNow = async () => {
    setManualChecking(true);
    const shouldCheckNative = Boolean(triggerNativeCheck) && !nativeInstalling();
    const nativeSeq = shouldCheckNative ? ++nativeActionSeq : 0;
    const [outcome, applyRelease, nativeOutcome] = await Promise.all([
      request(),
      requestRelease(true),
      shouldCheckNative ? requestNativeCheck() : Promise.resolve(null),
    ]);
    batch(() => {
      apply(outcome, true);
      applyRelease();
      if (nativeOutcome && nativeSeq === nativeActionSeq) {
        setNativeUpdateStatus(nativeOutcome);
        if (nativeOutcome.status === "error") {
          setNativeFailed(true);
          setNativeError(nativeOutcome.message.trim() || "Couldn't check for app updates.");
        } else {
          setNativeFailed(false);
          setNativeError(null);
        }
      }
      setManualChecking(false);
    });
    return state();
  };

  const relaunchApp = async () => {
    if (nativeInstalling() || !relaunchNative) return;
    nativeActionSeq++;
    setNativeInstalling(true);
    setNativeFailed(false);
    setNativeError(null);
    try {
      await relaunchNative();
    } catch (err) {
      setNativeError(errorText(err, { fallback: "Couldn't restart ren." }));
    } finally {
      setNativeInstalling(false);
    }
  };

  const installNativeUpdate = async () => {
    if (nativeInstalling() || !triggerNativeCheck || !relaunchNative) return;
    nativeActionSeq++;
    setNativeInstalling(true);
    setNativeFailed(false);
    setNativeError(null);
    try {
      if (nativeUpdateStatus().status === "ready") {
        await relaunchNative();
        return;
      }
      const result = await triggerNativeCheck();
      if (!result) {
        setNativeError("App updater is unavailable. Download from Releases.");
        return;
      }
      setNativeUpdateStatus(result);
      if (result.status === "ready") {
        await relaunchNative();
        return;
      }
      if (result.status === "error") {
        setNativeFailed(true);
        setNativeError(result.message.trim() || "Couldn't install the app update.");
        return;
      }
      setNativeError("No newer app build is published yet.");
    } catch (err) {
      setNativeFailed(true);
      setNativeError(errorText(err, { fallback: "Couldn't install the app update." }));
    } finally {
      setNativeInstalling(false);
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
    setManualChecking(true);
    const outcome = await request();
    batch(() => {
      apply(outcome, true);
      setManualChecking(false);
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

  const checkInBackground = async () => {
    if (!options.autoCheck) return;
    if (!inFlight && lastAttemptAt !== null && now() - lastAttemptAt < BACKGROUND_CHECK_INTERVAL_MS)
      return;
    const release = requestRelease(false);
    const native = syncNativeUpdateStatus();
    apply(await request(), false);
    (await release)();
    await native;
  };

  const notice = (): AppUpdateNotice | null => {
    const current = state();
    if (!isUpdateOffered(current)) return null;
    if (current === "native-update-ready") {
      return nativeDismissKey() === dismissedNativeVersion() ? null : current;
    }
    if (current === "release-available")
      return latestVersion() === dismissedReleaseVersion() ? null : current;
    return hostManifest()?.bundleId === dismissedBundleId() ? null : current;
  };

  return {
    current: options.current,
    shell: options.shell,
    state,
    checking,
    manualChecking,
    hostManifest,
    lastCheckedAt,
    error,
    latestVersion,
    releaseFailed,
    nativeUpdateStatus,
    nativeVersion,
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
    syncNativeUpdateStatus,
    installNativeUpdate,
    relaunchApp,
    dismiss: () => {
      const current = state();
      if (current === "native-update-ready") setDismissedNativeVersion(nativeDismissKey());
      else if (current === "release-available") setDismissedReleaseVersion(latestVersion());
      else setDismissedBundleId(hostManifest()?.bundleId ?? null);
    },
    reload,
  };
}

export function createUpdateCheck(updates: Accessor<AppUpdatesStore>) {
  const [checkedAt, setCheckedAt] = createSignal<number | null>(null);
  const justChecked = () => checkedAt() !== null && checkedAt() === updates().lastCheckedAt();
  return {
    check: async () => {
      setCheckedAt(null);
      if ((await updates().checkNow()) === "up-to-date") setCheckedAt(updates().lastCheckedAt());
    },
    status: () =>
      appUpdateStatus(
        updates().state(),
        updates().shell,
        {
          latestVersion: updates().latestVersion(),
          failed: updates().releaseFailed(),
          nativeVersion: updates().nativeVersion?.() ?? null,
          nativeFailed: Boolean(updates().nativeFailed?.()),
        },
        justChecked(),
      ),
  };
}
