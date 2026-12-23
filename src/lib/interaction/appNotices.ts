import { createMemo } from "solid-js";
import type { DaemonConnState } from "../daemon/daemon";
import { createPresence, createPresenceValue, type PresenceState } from "../motion/presence";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../pending";
import { shouldShowUpdateNotice, type AppUpdatesStore } from "../platform/appUpdates";

interface AppNoticesOptions {
  hasBooted: () => boolean;
  connState: () => DaemonConnState;
  offlineNotice: () => string | null;
  hasSetupBanner: () => boolean;
  timelineNotice: () => boolean;
  actionFailure: () => string | null;
  updateNotice: AppUpdatesStore["notice"];
  composing: () => boolean;
  dictating: () => boolean;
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
  const failureHolds = () => wantedFailure() !== null || failure.value() !== null;

  const update = createPresenceValue(() =>
    shouldShowUpdateNotice({
      notice: options.updateNotice(),
      booted: hasBooted(),
      otherNotice: statusHolds() || failureHolds(),
      composing: options.composing(),
      dictating: options.dictating(),
    })
      ? options.updateNotice()
      : null,
  );

  return { reconnecting, connection, offline, setupBannerOpen, failure, update };
}

interface InlineNoticeOptions {
  isMobile: () => boolean;
  hasBarTitle: () => boolean;
  hasReturn: () => boolean;
  connState: () => DaemonConnState;
  connError: () => string | null;
  connection: Pick<PresenceState, "mounted">;
  offline: Pick<PresenceState, "mounted">;
  offlineConnecting: () => boolean;
}

export function createInlineNotice(options: InlineNoticeOptions) {
  const compactConnection = createMemo<boolean>((held) => {
    const state = options.connState();
    if (state === "reconnecting") return true;
    return state === "error" ? !options.connError() : held;
  }, true);

  return createMemo<"connection" | "offline" | null>(() => {
    if (!options.isMobile() || options.hasBarTitle() || options.hasReturn()) return null;
    if (options.connection.mounted()) return compactConnection() ? "connection" : null;
    return options.offline.mounted() && options.offlineConnecting() ? "offline" : null;
  });
}
