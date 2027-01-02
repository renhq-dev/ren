import type { Thread } from "../daemon/domain";
import { createEffect, createMemo, createSignal } from "solid-js";
import { type HostId, hostIdFromKey, type RegistrationId } from "../daemon/hostRef";
import {
  hasPendingRetryCountdown,
  resolveHostStatus,
  resolveRegistrationStatus,
} from "../daemon/hostsAdmin";
import { createInterval } from "../platform/clock";
import { createConnectionLifecycle } from "../daemon/daemon";
import { createConnectionConfigSync, primaryHostConfigStore } from "../daemon/hostConfigStore";
import { createPromptPredictionsStore } from "../settings/promptPredictionsStore";
import { createSkillCache } from "../composer/skills";
import { createOptimisticStore } from "../composer/optimistic";
import { createAppDaemon } from "./appDaemon";
import { createUsageStore } from "../usage/usageStore";
import {
  createAntigravityKeyStore,
  createClaudeKeyStore,
  type ApiKeyStoreOptions,
} from "../usage/apiKeyStore";
import { createThreadRefresh } from "../threads/threadActions";
import { bindTimelineCache, reconcileCachedTimelines } from "../timeline/timelineCache";
import { createInstructionsApi } from "../settings/instructionsApi";
import { createInstructionsStore } from "../settings/instructionsStore";
import { createSwarmStore } from "../swarm/swarmStore";
import { createWorkflowStore } from "../workflows/workflowStore";
import { createPrWatchStore } from "../prWatch/prWatchStore";
import { createStageControls } from "./stageControls";
import { createHostRegistry } from "./hostRegistry";

export type CoreRuntime = ReturnType<typeof createCoreRuntime>;

export function createCoreRuntime() {
  const daemon = createAppDaemon({ onThreadsListed: reconcileCachedTimelines });
  bindTimelineCache(daemon);

  const hostRegistry = createHostRegistry(daemon);
  const { sidebar, pluginHosts, harnessCatalog } = hostRegistry;
  const primaryAdmin = hostRegistry.get(null).pluginClient;
  const usage = createUsageStore(hostRegistry.usage);
  const optimistic = createOptimisticStore(daemon.threads);
  const promptPredictions = createPromptPredictionsStore(primaryAdmin);
  const skillCache = createSkillCache(daemon.threadCache, daemon.primaryHostId);
  const primaryHostId = createMemo(daemon.primaryHostId);
  const [retryNowMs, setRetryNowMs] = createSignal(Date.now());
  const needsRetryTick = createMemo(() =>
    hasPendingRetryCountdown(daemon.hostPool.hosts(), retryNowMs()),
  );
  createInterval(() => setRetryNowMs(Date.now()), 1000, {
    when: needsRetryTick,
    immediate: true,
  });
  const hostStatus = (id: HostId | null) =>
    resolveHostStatus(daemon.hostPool, daemon.connState(), id, primaryHostId(), retryNowMs);
  const registrationStatus = (id: RegistrationId) =>
    resolveRegistrationStatus(daemon.hostPool, daemon.connState(), id, primaryHostId(), retryNowMs);
  const hostConnected = (id: HostId | null) =>
    daemon.connState() === "connected" && (!id || daemon.getClientForHost(id) !== null);
  const forkLocation = (thread: Thread) => {
    const hostId = hostIdFromKey(thread.id);
    const location = daemon.locations().find((entry) => entry.id === thread.workspaceId);
    return {
      worktree: location?.workspaceKind === "worktree",
      host: hostId ? daemon.hostPool.hostLabelFor(hostId) : null,
    };
  };
  const messageFileReader = (hostId: string | null) =>
    daemon.connState() === "connected" ? (daemon.getClientForHost(hostId)?.readFile ?? null) : null;
  const swarms = createSwarmStore(pluginHosts, daemon.threads);
  const workflows = createWorkflowStore(pluginHosts);
  const watches = createPrWatchStore(pluginHosts);
  const prWatch = () => watches;

  const instructions = createInstructionsStore({
    api: createInstructionsApi(primaryAdmin),
    hostConfig: primaryHostConfigStore,
  });
  const [timelineRefresh, setTimelineRefresh] = createSignal<{ threadId: string } | null>(null);
  const [divergedIds, setDivergedIds] = createSignal<ReadonlySet<string>>(new Set());
  const setDiverged = (threadId: string, diverged: boolean) =>
    setDivergedIds((prev) => {
      if (prev.has(threadId) === diverged) return prev;
      const next = new Set(prev);
      if (diverged) next.add(threadId);
      else next.delete(threadId);
      return next;
    });

  createEffect(daemon.selectedId, (_selected, previous) => {
    if (previous) setDiverged(previous, false);
  });

  const threadRefresh = createThreadRefresh({
    refreshThread: daemon.refreshThread,
    setDiverged,
    refreshTimeline: (threadId) => setTimelineRefresh({ threadId }),
  });

  const controls = createStageControls();
  const primaryUsageReports = usage.primaryReports;
  const apiKeyStoreOptions: ApiKeyStoreOptions = {
    client: daemon.getClient,
    connected: () => daemon.connState() === "connected",
    listThreads: daemon.listAllThreads,
    threads: daemon.primaryThreads,
    reports: primaryUsageReports,
    refreshThread: threadRefresh.restartOnCredential,
    updateThreadLabels: daemon.updateThreadLabels,
    refreshUsage: usage.refreshReport,
    sendText: controls.sendText,
  };
  const apiKeys = {
    antigravity: createAntigravityKeyStore(apiKeyStoreOptions),
    claude: createClaudeKeyStore(apiKeyStoreOptions),
  };
  createConnectionConfigSync({ daemon, reloadInstructions: instructions.forceRefresh });

  createConnectionLifecycle({
    daemon,
    disposables: [usage, apiKeys.antigravity, apiKeys.claude, optimistic],
  });

  return {
    daemon,
    hostRegistry,
    sidebar,
    harnessCatalog,
    usage,
    apiKeys,
    optimistic,
    promptPredictions,
    skillCache,
    hostRuntime: {
      primaryHostId,
      multiHostActive: daemon.hostPool.multiHostActive,
      hostLabel: daemon.hostPool.hostLabelFor,
      hostStatus,
      registrationStatus,
      hostRawTarget: daemon.hostPool.hostRawTargetFor,
      hostConnected,
      fileReader: messageFileReader,
      forkLocation,
    },
    pluginFeatures: { swarms, workflows, prWatch, instructions },
    history: { threadRefresh, timelineRefresh, divergedIds, setDiverged },
    controls,
  };
}
