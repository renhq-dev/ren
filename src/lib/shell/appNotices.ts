import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { DaemonConnState } from "../daemon/daemon";
import { probeUnreachable } from "../daemon/reachability";
import { createPresence, createPresenceValue, type PresenceState } from "../motion/presence";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../pending";

export const RECONNECT_RETRY_DELAY_MS = 8_000;
export const RECONNECT_RELOAD_DELAY_MS = 20_000;
export const RECONNECT_RETRY_RELOAD_DELAY_MS = 4_000;

export type ReconnectAction = "none" | "retry" | "reload";

interface AppNoticesOptions {
  hasBooted: () => boolean;
  connState: () => DaemonConnState;
  offlineNotice: () => string | null;
  hasSetupBanner: () => boolean;
  timelineNotice: () => boolean;
  actionFailure: () => string | null;
  probeServerReachable?: () => Promise<boolean>;
}

export function createAppNotices(options: AppNoticesOptions) {
  const { hasBooted, connState } = options;
  const reconnecting = createDelayedPending(
    () => connState() === "reconnecting",
    RECONNECT_NOTICE_DELAY_MS,
  );
  const wantsConnection = () => hasBooted() && (reconnecting() || connState() === "error");
  const connection = createPresence(wantsConnection);
  const connectionHolds = () => wantsConnection() || connection.mounted();

  const [liveReconnectAction, setLiveReconnectAction] = createSignal<ReconnectAction>("none");
  const probeReachable =
    options.probeServerReachable ??
    (() => probeUnreachable().then((result) => result.kind === "daemon"));
  let retried = false;
  let retryReloadTimer: ReturnType<typeof setTimeout> | undefined;
  let probeToken = 0;

  const clearRetryReloadTimer = () => {
    clearTimeout(retryReloadTimer);
    retryReloadTimer = undefined;
  };

  const runReachabilityProbe = () => {
    const token = ++probeToken;
    void probeReachable()
      .then((reachable) => {
        if (token !== probeToken) return;
        if (reachable && untrack(hasBooted) && untrack(connState) === "reconnecting") {
          setLiveReconnectAction("reload");
        }
      })
      .catch(() => {});
  };

  createEffect(() => {
    const active = hasBooted() && connState() === "reconnecting";
    if (!active) {
      probeToken += 1;
      retried = false;
      clearRetryReloadTimer();
      setLiveReconnectAction("none");
      return;
    }
    const retryTimer = setTimeout(() => {
      if (untrack(liveReconnectAction) === "none") setLiveReconnectAction("retry");
      runReachabilityProbe();
    }, RECONNECT_RETRY_DELAY_MS);
    const reloadTimer = setTimeout(() => {
      setLiveReconnectAction("reload");
    }, RECONNECT_RELOAD_DELAY_MS);
    onCleanup(() => {
      probeToken += 1;
      clearTimeout(retryTimer);
      clearTimeout(reloadTimer);
      clearRetryReloadTimer();
    });
  });

  const noteReconnectRetry = () => {
    if (!untrack(hasBooted) || untrack(connState) !== "reconnecting") return;
    retried = true;
    if (untrack(liveReconnectAction) === "none") setLiveReconnectAction("retry");
    runReachabilityProbe();
    clearRetryReloadTimer();
    retryReloadTimer = setTimeout(() => {
      retryReloadTimer = undefined;
      if (retried && untrack(hasBooted) && untrack(connState) === "reconnecting") {
        setLiveReconnectAction("reload");
      }
    }, RECONNECT_RETRY_RELOAD_DELAY_MS);
  };

  const reconnectAction = createMemo<ReconnectAction>((held) => {
    const state = connState();
    if (state === "reconnecting") return liveReconnectAction();
    if (state === "error") return "none";
    return connection.mounted() ? held : "none";
  }, "none");

  const wantsOffline = () => hasBooted() && !connectionHolds() && options.offlineNotice() !== null;
  const offline = createPresence(wantsOffline);
  const setupBannerOpen = () => options.hasSetupBanner() && !connectionHolds();
  const statusHolds = () =>
    connectionHolds() ||
    wantsOffline() ||
    offline.mounted() ||
    setupBannerOpen() ||
    options.timelineNotice();

  const wantedFailure = () => (hasBooted() && !statusHolds() ? options.actionFailure() : null);
  const failure = createPresenceValue(wantedFailure);

  return {
    reconnecting,
    reconnectAction,
    noteReconnectRetry,
    connection,
    offline,
    setupBannerOpen,
    failure,
  };
}

interface InlineNoticeOptions {
  isMobile: () => boolean;
  hasBarTitle: () => boolean;
  hasReturn: () => boolean;
  connState: () => DaemonConnState;
  hasConnectionAction: () => boolean;
  connection: Pick<PresenceState, "mounted">;
  offline: Pick<PresenceState, "mounted">;
  offlineConnecting: () => boolean;
}

export function createInlineNotice(options: InlineNoticeOptions) {
  const compactConnection = createMemo<boolean>((held) => {
    const state = options.connState();
    if (state === "reconnecting") return !options.hasConnectionAction();
    if (state === "error") return false;
    return held;
  }, true);

  return createMemo<"connection" | "offline" | null>(() => {
    if (!options.isMobile() || options.hasBarTitle() || options.hasReturn()) return null;
    if (options.connection.mounted()) return compactConnection() ? "connection" : null;
    return options.offline.mounted() && options.offlineConnecting() ? "offline" : null;
  });
}
