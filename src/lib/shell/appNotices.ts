import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { DaemonConnState } from "../daemon/daemon";
import { probeUnreachable } from "../daemon/reachability";
import { t } from "../i18n/runtime";
import { createPresence, createPresenceValue, type PresenceState } from "../motion/presence";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../pending";

export const RECONNECT_RETRY_DELAY_MS = 8_000;
export const RECONNECT_RELOAD_DELAY_MS = 20_000;
export const RECONNECT_RETRY_RELOAD_DELAY_MS = 4_000;

type ReconnectAction = "none" | "retry" | "reload";

interface AppNoticesOptions {
  hasBooted: () => boolean;
  connState: () => DaemonConnState;
  error: () => string | null;
  connect: () => void;
  reload: () => void;
  offlineNotice: () => string | null;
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

  const reconnectActive = createMemo(() => hasBooted() && connState() === "reconnecting");

  createEffect(reconnectActive, (active) => {
    if (!active) {
      probeToken += 1;
      retried = false;
      clearRetryReloadTimer();
      if (untrack(liveReconnectAction) !== "none") setLiveReconnectAction("none");
      return undefined;
    }
    const retryTimer = setTimeout(() => {
      if (untrack(liveReconnectAction) === "none") setLiveReconnectAction("retry");
      runReachabilityProbe();
    }, RECONNECT_RETRY_DELAY_MS);
    const reloadTimer = setTimeout(() => {
      setLiveReconnectAction("reload");
    }, RECONNECT_RELOAD_DELAY_MS);
    return () => {
      probeToken += 1;
      clearTimeout(retryTimer);
      clearTimeout(reloadTimer);
      clearRetryReloadTimer();
    };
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

  const retry = () => {
    noteReconnectRetry();
    options.connect();
  };
  const connectionNotice = createMemo(() => {
    if (!hasBooted()) return null;
    const danger = connState() === "error";
    if (!danger && !reconnecting()) return null;
    const action = danger ? "retry" : liveReconnectAction();
    const actions = [];
    if (action !== "none") {
      actions.push({ id: "retry-connection", label: t("chrome.notice.retry"), danger, run: retry });
    }
    if (action === "reload") {
      actions.push({ id: "reload", label: t("chrome.notice.reload"), danger, run: options.reload });
    }
    return {
      message: danger
        ? options.error() || t("chrome.notice.disconnected")
        : t("chrome.notice.reconnecting"),
      danger,
      busy: !danger,
      actions,
    };
  });
  const connection = createPresenceValue(connectionNotice);
  const connectionHolds = () => connectionNotice() !== null || connection.value() !== null;

  const wantsOffline = () => hasBooted() && !connectionHolds() && options.offlineNotice() !== null;
  const offline = createPresence(wantsOffline);
  const statusHolds = () =>
    connectionHolds() || wantsOffline() || offline.mounted() || options.timelineNotice();

  const wantedFailure = () => (hasBooted() && !statusHolds() ? options.actionFailure() : null);
  const failure = createPresenceValue(wantedFailure);

  return {
    reconnecting,
    connectionNotice,
    connection,
    offline,
    failure,
  };
}

interface InlineNoticeOptions {
  isMobile: () => boolean;
  hasBarTitle: () => boolean;
  hasReturn: () => boolean;
  connection: () => { actions: readonly unknown[] } | null;
  offline: Pick<PresenceState, "mounted">;
  offlineConnecting: () => boolean;
}

export function createInlineNotice(options: InlineNoticeOptions) {
  return createMemo<"connection" | "offline" | null>(() => {
    if (!options.isMobile() || options.hasBarTitle() || options.hasReturn()) return null;
    const connection = options.connection();
    if (connection) return connection.actions.length ? null : "connection";
    return options.offline.mounted() && options.offlineConnecting() ? "offline" : null;
  });
}
