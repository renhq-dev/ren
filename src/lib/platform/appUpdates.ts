import { errorText } from "../errorText";
import { batch, createSignal, getOwner, onCleanup, type Accessor } from "solid-js";
import { parseBundleManifest, type BundleManifest } from "./bundleManifest";
import { callEdgeRoute, type EdgeFetchPriority, type EdgeFetcher } from "./edgeClient";
import {
  checkNativeUpdate,
  getNativeUpdateStatus,
  hasNativeUpdater,
  relaunchNativeApp,
  type NativeShell,
  type NativeUpdateStatus,
} from "./platform";
import { pt } from "./platformText";
import { parseReleaseCheck, type ReleaseCheck } from "./releaseCheck";
import {
  classifyManualCheckResult,
  dismissNoticeInState,
  evaluateBundleUpdate,
  hasReleaseUpdate,
  INITIAL_DISMISSED,
  isNativeChannelBusy,
  isNoticeDismissed,
  READY_DISMISS_FALLBACK,
  readBundleChannelError,
  readNativeChannelError,
  reduceBundleChannel,
  reduceNativeChannel,
  reduceReleaseChannel,
  resolveActiveNotices,
  resolveNativeAutoCheckTarget,
  resolveNativeAvailableVersion,
  resolveNativeVersion,
  resolveOfferKey,
  type AppUpdateNotice,
  type AppUpdateState,
  type BundleChannelEvent,
  type BundleChannelState,
  type BundleState,
  type DismissedUpdates,
  type ManualCheckFeedback,
  type ManualCheckOutcome,
  type NativeChannelEvent,
  type NativeChannelState,
  type ReleaseChannelEvent,
  type ReleaseChannelState,
} from "./appUpdateState";

export type { ManualCheckFeedback } from "./appUpdateState";

export const BACKGROUND_CHECK_INTERVAL_MS = 5 * 60 * 1000;
export const BACKGROUND_POLL_INTERVAL_MS = 30 * 60 * 1000;
export const UP_TO_DATE_CLEAR_MS = 3000;

interface UpdateFetchOptions {
  priority?: EdgeFetchPriority | undefined;
  signal?: AbortSignal | undefined;
}

export async function fetchBundleManifest(
  fetcher?: EdgeFetcher,
  options?: UpdateFetchOptions,
): Promise<BundleManifest> {
  const result = await callEdgeRoute("bundleManifest", {
    cache: "no-store",
    acceptJson: true,
    priority: options?.priority,
    signal: options?.signal,
    fetcher,
    parse: parseBundleManifest,
  });
  if (result.ok) return result.data;
  if (result.kind === "network") throw result.error;
  if (result.kind === "http") throw new Error(`HTTP ${result.status}`);
  throw new Error(pt("platform.updates.invalidManifest"));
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
    signal: options?.signal,
    fetcher,
    parse: parseReleaseCheck,
  });
  if (result.ok) return result.data;
  if (result.kind === "network") throw result.error;
  if (result.kind === "http") throw new Error(`HTTP ${result.status}`);
  throw new Error(pt("platform.updates.invalidReleaseCheck"));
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
  const lifetime = new AbortController();
  if (getOwner()) onCleanup(() => lifetime.abort());
  const { signal } = lifetime;
  const fetchManifest =
    options.fetchManifest ??
    ((fetchOptions?: UpdateFetchOptions) =>
      fetchBundleManifest(undefined, { ...fetchOptions, signal }));
  const fetchRelease =
    options.fetchRelease ??
    ((force: boolean, fetchOptions?: UpdateFetchOptions) =>
      fetchReleaseCheck(force, undefined, { ...fetchOptions, signal }));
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
  const dispatchNative = (event: NativeChannelEvent) => {
    if (signal.aborted) return;
    setNativeChannel((prev) => reduceNativeChannel(prev, event));
  };

  const bundleState = (): BundleState => bundleChannel().kind;
  const manualChecking = () => manualCheck().checking;
  const manualCheckSeq = () => manualCheck().seq;
  const hostManifest = (): BundleManifest | null => {
    const channel = bundleChannel();
    return channel.kind === "idle" ? null : channel.hostManifest;
  };
  const error = () => readBundleChannelError(bundleChannel());
  const latestVersion = () => releaseChannel().latestVersion;
  const releaseFailed = () => releaseChannel().kind === "error";
  const nativeUpdateStatus = () => nativeChannel().status;
  const nativeInstalling = () => nativeChannel().kind === "installing";
  const nativeFailed = () => nativeChannel().kind === "error";
  const nativeError = () => readNativeChannelError(nativeChannel());
  const dismissedNativeVersion = () => dismissed().nativeVersion;

  let releaseSeq = 0;
  let manualReleasePending = 0;
  let nativeActionSeq = 0;
  let nativeSyncSeq = 0;
  let dismissSeq = 0;
  let manifestSeq = 0;
  let appliedManifestSeq = 0;
  let autoCheckedNativeVersion: string | null = null;
  let inFlight: Promise<CheckOutcome> | null = null;
  let lastAttemptAt: number | null = null;

  const nativeVersion = () => resolveNativeVersion(nativeUpdateStatus());
  const nativeAvailableVersion = () =>
    resolveNativeAvailableVersion(
      options.shell,
      nativeSupported,
      options.current.appVersion,
      latestVersion(),
    );
  const nativeAutoCheckTarget = () =>
    resolveNativeAutoCheckTarget(
      options.shell,
      nativeSupported,
      options.current.appVersion,
      hostManifest()?.appVersion,
      latestVersion(),
    );
  const nativeBusy = () => isNativeChannelBusy(nativeChannel());
  const nativeDismissKey = () => nativeVersion() ?? READY_DISMISS_FALLBACK;
  const activeNotices = () =>
    resolveActiveNotices({
      bundleState: bundleState(),
      nativeStatus: nativeUpdateStatus(),
      releaseAvailable: hasReleaseUpdate(
        options.current.appVersion,
        hostManifest()?.appVersion,
        latestVersion(),
      ),
      nativeAvailableVersion: nativeAvailableVersion(),
    });

  const state = (): AppUpdateState => activeNotices().at(0) ?? bundleState();

  const syncNativeUpdateStatus = async () => {
    if (!readNativeStatus) return;
    const seq = ++nativeSyncSeq;
    const previous = nativeUpdateStatus();
    const next = await readNativeStatus().catch(() => null);
    if (!next || seq !== nativeSyncSeq || previous !== nativeUpdateStatus()) return;
    dispatchNative({ type: "sync", status: next });
  };

  const requestNativeCheck = async (automatic = false): Promise<NativeUpdateStatus | null> => {
    if (!triggerNativeCheck) return null;
    const seq = nativeActionSeq;
    dispatchNative({ type: "start-check" });
    try {
      return await triggerNativeCheck(automatic ? { automatic: true } : undefined).catch((err) => ({
        status: "error" as const,
        message: errorText(err, { fallback: pt("platform.updates.checkNativeFailed") }),
      }));
    } finally {
      if (seq === nativeActionSeq) dispatchNative({ type: "end-check" });
    }
  };

  const maybeAutoCheckNative = () => {
    if (signal.aborted || !options.autoCheck || !triggerNativeCheck) return;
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
    if (force) manualReleasePending++;
    const release = await (
      force ? fetchRelease(true) : fetchRelease(false, { priority: "low" })
    ).then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    );
    return () => {
      if (force) manualReleasePending--;
      if (signal.aborted || seq !== releaseSeq) return;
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
    if (signal.aborted || outcome.seq < appliedManifestSeq) return;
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
    if (signal.aborted) return state();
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
        message: errorText(err, { fallback: pt("platform.updates.restartFailed") }),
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
      if (signal.aborted) return;
      if (!result) {
        dispatchNative({
          type: "install-notice",
          message: pt("platform.updates.updaterUnavailable"),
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
        const fallback =
          result.code === "updater_unavailable"
            ? pt("platform.updates.updaterUnavailable")
            : pt("platform.updates.installFailed");
        dispatchNative({
          type: "install-error",
          status: result,
          message: result.message.trim() || fallback,
        });
        return;
      }
      dispatchNative({
        type: "install-notice",
        status: result,
        message: pt("platform.updates.noNewerBuild"),
      });
    } catch (err) {
      dispatchNative({
        type: "install-error",
        message: errorText(err, { fallback: pt("platform.updates.installFailed") }),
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
    if (signal.aborted) return;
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
    if (lastAttemptAt !== null && now() - lastAttemptAt < BACKGROUND_CHECK_INTERVAL_MS) return;
    const release = requestRelease(false);
    const native = syncNativeUpdateStatus();
    apply(await request(true), false);
    (await release)();
    await native;
    maybeAutoCheckNative();
  };

  const notice = (): AppUpdateNotice | null => {
    const current = {
      nativeDismissKey: nativeDismissKey(),
      latestVersion: latestVersion(),
      nativeAvailableVersion: nativeAvailableVersion(),
      hostBundleId: hostManifest()?.bundleId,
    };
    const currentDismissed = dismissed();
    return (
      activeNotices().find(
        (candidate) => !isNoticeDismissed(candidate, currentDismissed, current),
      ) ?? null
    );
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
    nativeAvailableVersion,
    nativeInstalling,
    nativeBusy,
    nativeFailed,
    nativeError,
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
      setDismissed((prev) =>
        dismissNoticeInState(prev, current, {
          nativeDismissKey: nativeDismissKey(),
          latestVersion: latestVersion(),
          nativeAvailableVersion: nativeAvailableVersion(),
          hostBundleId: hostManifest()?.bundleId ?? null,
        }),
      );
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
    return resolveOfferKey({
      notice: store.notice(),
      nativeVersion: store.nativeVersion(),
      nativeAvailableVersion: store.nativeAvailableVersion(),
      latestVersion: store.latestVersion(),
      hostBundleId: store.hostManifest()?.bundleId,
    });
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
    const classified = classifyManualCheckResult({
      nextState,
      hostError: store.error(),
      releaseFailed: store.releaseFailed(),
      nativeFailed: store.nativeFailed(),
      nativeError: store.nativeError(),
    });
    if (classified.outcome === "error") {
      setErrorFeedback(checkSeq, classified.title, classified.detail);
      return "error";
    }
    if (classified.outcome === "offered") {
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
