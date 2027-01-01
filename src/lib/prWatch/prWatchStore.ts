import {
  parseWakeMessageId,
  PR_WATCH_PLUGIN_ID,
  type WakeView,
  type WatchedStatus,
  type WatchView,
} from "@ren/protocol/ren/pr-watch";
import { invokeRenRpc } from "../daemon/daemonRpc";
import { parseHostKey } from "../daemon/hostRef";
import { createPluginSnapshots, type PluginHosts } from "../daemon/pluginHosts";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { PrWatchStepState } from "./prWatchCore";
import { prWatchRows, type PrWatchRow } from "./prWatchDetails";

export function createPrWatchStore(options: PluginHosts) {
  const { hostState, clientFor, available, pending } = createPluginSnapshots(
    options,
    PR_WATCH_PLUGIN_ID,
  );

  const watchById = (
    hostId: string | null | undefined,
    watchId: string | null | undefined,
  ): WatchView | null =>
    watchId
      ? (hostState(hostId)?.snapshot?.watches.find((watch) => watch.id === watchId) ?? null)
      : null;

  const stepState = (
    hostId: string | null | undefined,
    watchId: string,
  ): PrWatchStepState | null => {
    const watch = watchById(hostId, watchId);
    if (!watch) return null;
    const learned = watch.statuses.filter((status) => status.afterMerge !== null);
    const afterMerge =
      learned.length > 0
        ? [...new Set(learned.flatMap((status) => status.afterMerge ?? []))]
        : null;
    return { ...watch, afterMerge };
  };

  const wakeFor = (
    hostId: string | null | undefined,
    messageId: string | undefined,
  ): WakeView | null => {
    const parsed = parseWakeMessageId(messageId);
    if (!parsed) return null;
    return watchById(hostId, parsed.watchId)?.wakes.find((wake) => wake.seq === parsed.seq) ?? null;
  };

  const watchesFor = (threadKey: string | null | undefined): WatchView[] => {
    if (!threadKey) return [];
    const { hostId, rawId: threadId } = parseHostKey(threadKey);
    return (hostState(hostId)?.snapshot?.watches ?? []).filter(
      (watch) => watch.agentId === threadId,
    );
  };

  const watchedPrs = (
    threadKey: string | null | undefined,
    translator: Translator = i18n(),
  ): PrWatchRow[] => prWatchRows(watchesFor(threadKey), translator);

  const statusFor = (
    hostId: string | null | undefined,
    repo: string,
    number: number,
  ): WatchedStatus | null => {
    const key = repo.toLowerCase();
    let found: WatchedStatus | null = null;
    for (const watch of hostState(hostId)?.snapshot?.watches ?? []) {
      for (const status of watch.statuses) {
        if (status.number === number && status.repo.toLowerCase() === key) found = status;
      }
    }
    return found;
  };

  const stop = async (hostId: string | null | undefined, watchId: string, pr?: string) => {
    const client = clientFor(hostId);
    if (!client || !available(hostId))
      throw new Error(
        i18n().t(
          hostId && (options.connected?.() ?? true)
            ? "rightSidebar.prWatch.hostOffline"
            : "errors.common.notConnected",
        ),
      );
    await invokeRenRpc(client, PR_WATCH_PLUGIN_ID, "stop", pr ? { watchId, pr } : { watchId });
  };

  return {
    hostState,
    pending,
    available,
    watchById,
    stepState,
    wakeFor,
    watchesFor,
    watchedPrs,
    statusFor,
    stop,
  };
}

export type PrWatchStore = ReturnType<typeof createPrWatchStore>;
