import { localDateFormat } from "../dateFormat";
import { errorText } from "../errorText";
import { batch, createSignal, getOwner, onCleanup, type Accessor } from "solid-js";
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
export const UP_TO_DATE_CLEAR_MS = 3000;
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
    state === "release-available"
  );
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
  | "open-releases";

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
  secondaryAction: { kind: "open-releases"; label: string } | null;
}

export function sidebarUpdateSpec(
  notice: AppUpdateNotice,
  shell: NativeShell | null,
  options: {
    latestVersion?: string | null;
    hostVersion?: string | null;
    hostLabel?: string | null;
    nativeStatus?: NativeUpdateStatus | null;
    nativeVersion?: string | null;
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
      title: "Mac app ready",
      detail: version
        ? `ren.app v${version} downloaded. Threads keep running.`
        : "ren.app downloaded. Threads keep running.",
      command: null,
      action: { kind: "relaunch-app", label: "Restart app", variant: "primary" },
      secondaryAction: null,
    };
  }
  if (notice === "update-ready") {
    return {
      tone: "accent",
      title: "Update ready",
      detail: hostVersion ? `Host is on v${hostVersion}. Reload to finish.` : "Reload to finish.",
      command: null,
      action: { kind: "reload", label: "Reload", variant: "primary" },
      secondaryAction: null,
    };
  }
  if (notice === "native-update-required") {
    if (ios) {
      return {
        tone: "warn",
        title: "Update in TestFlight",
        detail: hostVersion
          ? `Host requires a newer iOS build (v${hostVersion}).`
          : "Host requires a newer iOS build.",
        command: null,
        action: { kind: "open-testflight", label: "Open TestFlight", variant: "primary" },
        secondaryAction: null,
      };
    }
    if (options.nativeStatus?.status === "ready") {
      return {
        tone: "warn",
        title: "Update ren app",
        detail: "Host requires a newer ren app.",
        command: null,
        action: { kind: "relaunch-app", label: "Restart app", variant: "primary" },
        secondaryAction: { kind: "open-releases", label: "Releases ↗" },
      };
    }
    if (hasNativeUpdater(shell)) {
      return {
        tone: "warn",
        title: "Update ren app",
        detail: "Host requires a newer ren app.",
        command: null,
        action: { kind: "install-native-update", label: "Install & restart", variant: "primary" },
        secondaryAction: { kind: "open-releases", label: "Releases ↗" },
      };
    }
    return {
      tone: "warn",
      title: "Update ren app",
      detail: "Host requires a newer ren app.",
      command: null,
      action: { kind: "open-releases", label: "Releases ↗", variant: "primary" },
      secondaryAction: null,
    };
  }
  const latest = options.latestVersion?.trim() || null;
  if (ios) {
    return {
      tone: "accent",
      title: latest ? `Host update v${latest}` : "Host update",
      detail: `Run ${UPDATE_COMMAND} on ${hostName ?? "your host"}, then check again.`,
      command: null,
      action: { kind: "check-again", label: "Check again", variant: "secondary" },
      secondaryAction: null,
    };
  }
  return {
    tone: "accent",
    title: latest ? `ren v${latest}` : "Update available",
    detail: null,
    command: UPDATE_COMMAND,
    action: { kind: "copy-command", label: "Copy command", variant: "primary" },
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
  manualChecking: Accessor<boolean>;
  manualCheckSeq: Accessor<number>;
  hostManifest: Accessor<BundleManifest | null>;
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
  const [manualChecking, setManualChecking] = createSignal(false);
  const [manualCheckSeq, setManualCheckSeq] = createSignal(0);
  const [hostManifest, setHostManifest] = createSignal<BundleManifest | null>(null);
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
  let dismissSeq = 0;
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
    inFlight = fetchManifest().then(
      (manifest) => ({ manifest }),
      (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
    );
    void inFlight.then(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const apply = (outcome: CheckOutcome, manual: boolean) => {
    if ("manifest" in outcome) {
      setHostManifest(outcome.manifest);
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
    batch(() => {
      setManualCheckSeq((n) => n + 1);
      setManualChecking(true);
    });
    const startDismissSeq = dismissSeq;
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
      if (dismissSeq === startDismissSeq) {
        if ("manifest" in outcome) setDismissedBundleId(null);
        if (!releaseFailed()) setDismissedReleaseVersion(null);
        if (!nativeFailed()) setDismissedNativeVersion(null);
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
    manualChecking,
    manualCheckSeq,
    hostManifest,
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
      dismissSeq++;
      const current = state();
      if (current === "native-update-ready") setDismissedNativeVersion(nativeDismissKey());
      else if (current === "release-available") setDismissedReleaseVersion(latestVersion());
      else setDismissedBundleId(hostManifest()?.bundleId ?? null);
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
