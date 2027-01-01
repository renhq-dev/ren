import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { DaemonConnState } from "../daemon/daemon";
import { probeUnreachable } from "../daemon/reachability";
import { t } from "../i18n/runtime";
import { createPresenceValue } from "../motion/presence";
import { observeSize } from "../motion/observeSize";
import { ownedRef } from "../ownedRef";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../pending";

export const RECONNECT_RETRY_DELAY_MS = 8_000;
export const RECONNECT_RELOAD_DELAY_MS = 20_000;
export const RECONNECT_RETRY_RELOAD_DELAY_MS = 4_000;

type ReconnectAction = "none" | "retry" | "reload";

export interface OfflineHostNotice {
  message: string;
  busy: boolean;
  connecting: boolean;
}

export type NoticeModalScope =
  | "settings"
  | "peek"
  | "terminals"
  | "git"
  | "swarm-git"
  | "swarm"
  | "heartbeat"
  | "worktree-setup"
  | "neutral";

const NEUTRAL_MODAL_SCOPE: NoticeModalScope = "neutral";

export function parseNoticeModalScope(value: string | undefined): NoticeModalScope {
  switch (value) {
    case "settings":
    case "peek":
    case "terminals":
    case "git":
    case "swarm-git":
    case "swarm":
    case "heartbeat":
    case "worktree-setup":
      return value;
    case "neutral":
    case undefined:
    default:
      return NEUTRAL_MODAL_SCOPE;
  }
}

export type ActiveOfflineSource<H extends string = string> =
  | { kind: "none" }
  | { kind: "notice"; notice: OfflineHostNotice | null }
  | { kind: "host"; hostId: H };

export interface ForegroundOfflineSurface<H extends string = string> {
  topModalScope: NoticeModalScope | null;
  settingsHostTab: boolean;
  settingsNotice: () => OfflineHostNotice | null;
  peekOfflinePane: boolean;
  peekNotice: () => OfflineHostNotice | null;
  terminalHostId: () => H | null;
  gitOfflinePane: boolean;
  gitHostId: () => H | null;
  swarmGitOfflinePane: boolean;
  swarmGitHostId: () => H | null;
  swarmHostId: () => H | null;
  heartbeatHostId: () => H | null;
  worktreeSetupHostId: () => H | null;
  stageNotice: () => OfflineHostNotice | null;
}

export function resolveForegroundOfflineSource<H extends string>(
  surface: ForegroundOfflineSurface<H>,
): ActiveOfflineSource<H> {
  if (surface.topModalScope === null) {
    return { kind: "notice", notice: surface.stageNotice() };
  }
  switch (surface.topModalScope) {
    case "settings":
      return surface.settingsHostTab
        ? { kind: "notice", notice: surface.settingsNotice() }
        : { kind: "none" };
    case "peek":
      return surface.peekOfflinePane
        ? { kind: "none" }
        : { kind: "notice", notice: surface.peekNotice() };
    case "terminals": {
      const hostId = surface.terminalHostId();
      return hostId ? { kind: "host", hostId } : { kind: "none" };
    }
    case "git": {
      const hostId = surface.gitHostId();
      return hostId && !surface.gitOfflinePane ? { kind: "host", hostId } : { kind: "none" };
    }
    case "swarm-git": {
      const hostId = surface.swarmGitHostId();
      return hostId && !surface.swarmGitOfflinePane ? { kind: "host", hostId } : { kind: "none" };
    }
    case "swarm": {
      const hostId = surface.swarmHostId();
      return hostId ? { kind: "host", hostId } : { kind: "none" };
    }
    case "heartbeat": {
      const hostId = surface.heartbeatHostId();
      return hostId ? { kind: "host", hostId } : { kind: "none" };
    }
    case "worktree-setup": {
      const hostId = surface.worktreeSetupHostId();
      return hostId ? { kind: "host", hostId } : { kind: "none" };
    }
    case "neutral":
      return { kind: "none" };
    default:
      return { kind: "none" };
  }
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
