import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { DaemonConnState } from "../daemon/daemon";
import { probeUnreachable } from "../daemon/reachability";
import { t } from "../i18n/runtime";
import type { ModalOfflineMeta, OverlayOfflineNotice } from "../interaction/overlay";
import { createPresenceValue } from "../motion/presence";
import { observeSize } from "../motion/observeSize";
import { ownedRef } from "../ownedRef";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../pending";

export const RECONNECT_RETRY_DELAY_MS = 8_000;
export const RECONNECT_RELOAD_DELAY_MS = 20_000;
export const RECONNECT_RETRY_RELOAD_DELAY_MS = 4_000;

type ReconnectAction = "none" | "retry" | "reload";

export type OfflineHostNotice = OverlayOfflineNotice;

export type ForegroundOfflineTarget =
  | { kind: "none" }
  | { kind: "stage" }
  | { kind: "notice"; notice: OfflineHostNotice | null }
  | { kind: "host"; hostId: string };

export interface ForegroundOfflineModal {
  offline?: ModalOfflineMeta | undefined;
}

export function scopeOfflineNotice(scope: {
  offlineNotice: () => string | null;
  offlineBusy: () => boolean;
  offlineConnecting: () => boolean;
}): OfflineHostNotice | null {
  const message = scope.offlineNotice();
  return message
    ? { message, busy: scope.offlineBusy(), connecting: scope.offlineConnecting() }
    : null;
}

export function resolveForegroundOfflineTarget(options: {
  topModal: ForegroundOfflineModal | undefined;
  drawerForeground?: boolean | undefined;
}): ForegroundOfflineTarget {
  if (options.topModal) {
    const offline = options.topModal.offline;
    if (!offline || offline.suppressesHostNotice?.() || offline.hasOwnOfflinePane?.()) {
      return { kind: "none" };
    }
    const notice = offline.notice?.();
    if (notice !== undefined) {
      return { kind: "notice", notice };
    }
    const hostId = offline.hostId?.() ?? null;
    return hostId ? { kind: "host", hostId } : { kind: "none" };
  }
  if (options.drawerForeground) return { kind: "none" };
  return { kind: "stage" };
}

export function suppressesQuietConnection(
  topModal: ForegroundOfflineModal | undefined,
): boolean {
  return Boolean(topModal?.offline?.suppressesQuietConnection?.());
}

export function resolveOpenHostsReturnFocus(
  topModal: ForegroundOfflineModal | undefined,
  opener: HTMLElement,
): HTMLElement {
  return topModal?.offline?.hostsReturnFocus?.() ?? opener;
}

export function createGlobalNoticeClearance(visible: Accessor<boolean>): (el: HTMLElement) => void {
  const [element, setElement] = createSignal<HTMLElement>();
  let current = "";
  const write = (next: string) => {
    if (next === current) return;
    current = next;
    if (next) {
      document.documentElement.style.setProperty("--global-notice-clear", next);
    } else {
      document.documentElement.style.removeProperty("--global-notice-clear");
    }
  };

  createEffect(
    () => (visible() ? element() : undefined),
    (el) => {
      if (!el) {
        write("");
        return undefined;
      }
      let frame = 0;
      let syncing = true;
      const apply = () => {
        const height = Math.ceil(el.getBoundingClientRect().height);
        write(height > 0 ? `${height + 8}px` : "");
      };
      const stop = observeSize(
        [el],
        () => {
          if (syncing) {
            apply();
            return;
          }
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            apply();
          });
        },
        { box: "border-box" },
      );
      syncing = false;
      return () => {
        if (frame) cancelAnimationFrame(frame);
        stop();
        write("");
      };
    },
  );

  return ownedRef<HTMLElement>((el) => {
    setElement(el);
    return () => setElement(undefined);
  });
}

interface AppNoticesOptions {
  hasBooted: () => boolean;
  connState: () => DaemonConnState;
  error: () => string | null;
  connect: () => void;
  reload: () => void;
  offlineNotice: () => OfflineHostNotice | null;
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

  const wantedOffline = createMemo<OfflineHostNotice | null>(
    () => (hasBooted() && !connectionHolds() ? options.offlineNotice() : null),
    {
      equals: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.message === b.message &&
          a.busy === b.busy &&
          a.connecting === b.connecting),
    },
  );
  const offline = createPresenceValue(wantedOffline);
  const connectivityHolds = () =>
    connectionHolds() || wantedOffline() !== null || offline.value() !== null;
  const statusHolds = () => connectivityHolds() || options.timelineNotice();

  const wantedFailure = () => (hasBooted() && !statusHolds() ? options.actionFailure() : null);
  const failure = createPresenceValue(wantedFailure);

  return {
    reconnecting,
    connectionNotice,
    connection,
    offline,
    failure,
    connectivityHolds,
  };
}

interface InlineNoticeOptions {
  isMobile: () => boolean;
  hasBarTitle: () => boolean;
  hasReturn: () => boolean;
  drawerForeground?: () => boolean;
  connection: () => { actions: readonly unknown[] } | null;
  offline: () => OfflineHostNotice | null;
}

export function createInlineNotice(options: InlineNoticeOptions) {
  return createMemo<"connection" | "offline" | null>(() => {
    if (
      !options.isMobile() ||
      options.hasBarTitle() ||
      options.hasReturn() ||
      options.drawerForeground?.()
    ) {
      return null;
    }
    const connection = options.connection();
    if (connection) return connection.actions.length ? null : "connection";
    return options.offline()?.connecting ? "offline" : null;
  });
}
