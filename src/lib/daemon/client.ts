import type {
  RenAgent,
  RenAgentBackgroundWorkItem,
  RenAgentCommandsResult,
  RenAgentHandle,
  RenAgentPermissionResponse,
  RenApi,
} from "@ren/client";
import {
  AgentProviderSwitchError,
  DaemonConnectionError,
  DaemonRpcError,
  HostFeatureUnsupportedError,
  ProjectRemoveBlockedError,
  type AgentMessageReceipt,
  type DaemonClient,
  type SendMessageOptions,
} from "@ren/client/internal/daemon-client";
import { normalizePosixPath } from "../links";
import { i18n } from "../i18n/runtime";
import {
  type ParsedHostKey,
  scopeRemoteThread,
  toHostKey,
  type HostConnection,
  type HostId,
  type HostKeyInput,
  type RawId,
  type RawIdInput,
} from "./hostRef";
import type { ProjectsHost } from "./projects";
import type { ThreadList } from "./threadList";
import {
  observeWorktreeSetup,
  subscribeBackgroundWorkForDaemon,
  subscribeDictationEventsForDaemon,
  subscribeHarnessSubagentsForDaemon,
  subscribeRenewedEvent,
  subscribeUsageReportChangesForDaemon,
  toHarnessSubagentInfo,
  waitForEventFlush,
  type DictationEventHandlers,
  type HarnessSubagentInfo,
  type HarnessSubagentStatus,
  type HarnessSubagentRow,
  type HarnessSubagentTimelineEvent,
  type HarnessSubagentUpdate,
  type HostSubscriptionLifecycle,
  type UsageReportEntry,
  type WorktreeSetupSnapshot,
} from "./clientSubscriptions";

export type {
  DictationEventHandlers,
  HarnessSubagentInfo,
  HarnessSubagentStatus,
  HarnessSubagentRow,
  HarnessSubagentTimelineEvent,
  HarnessSubagentUpdate,
  UsageReportEntry,
  WorktreeSetupSnapshot,
};

export type {
  ConnectionState,
  FetchAgentHistoryEntry as ThreadHistoryEntry,
  FetchRecentProviderSessionEntry as RecentHarnessSessionEntry,
  TerminalStreamEvent,
} from "@ren/client/internal/daemon-client";

export { DaemonConnectionError, DaemonRpcError, ProjectRemoveBlockedError };

export interface HistoryClient {
  fetchThreadHistory: DaemonClient["fetchAgentHistory"];
  listArchivedLocations: DaemonClient["listArchivedWorkspaces"];
  fetchRecentHarnessSessions: DaemonClient["fetchRecentProviderSessions"];
}

export type HistoryResumeClient = Pick<RenDaemonClient, "fetchThread" | "resumeThread">;
export type HistoryRestoreClient = Pick<
  RenDaemonClient,
  "fetchThreads" | "inspectWorktreeRecovery" | "restoreWorktree"
>;
export type HistoryImportClient = Pick<RenDaemonClient, "importThread">;

export type GitHistoryClient = Pick<
  DaemonClient,
  "getCheckoutStatus" | "listCheckoutCommits" | "getCommitFileDiff"
>;

export type SchedulesClient = Pick<
  DaemonClient,
  | "scheduleList"
  | "scheduleInspect"
  | "schedulePause"
  | "scheduleResume"
  | "scheduleDelete"
  | "scheduleRunOnce"
  | "scheduleCreate"
  | "scheduleUpdate"
>;

export type SkillEntry = RenAgentCommandsResult["commands"][number];

export type SkillSource<Id extends string = HostKeyInput> =
  | { threadId: Id; harnessId: string }
  | {
      threadId?: never;
      harnessId: string;
      model: string;
      cwd: string;
      permissionId?: string;
      reasoningId?: string;
      harnessOptions?: Record<string, unknown>;
    };

export type AdminClient = Pick<
  DaemonClient,
  | "getLastServerInfoMessage"
  | "inspectProviderInstallation"
  | "checkProviderUpdates"
  | "updateProvider"
  | "observeProviderUpdates"
  | "listLocalSpeechModels"
  | "downloadLocalSpeechModel"
  | "deleteLocalSpeechModel"
  | "getDaemonStatus"
  | "listConnectedClients"
  | "restartServer"
  | "collectDiagnostics"
  | "invokePluginRpc"
  | "observePluginRpc"
  | "subscribeConnectionStatus"
  | "isConnected"
>;

export type RenThreadHandle = Pick<RenAgentHandle, "timeline" | "queue" | "backgroundWork">;

function narrowThreadHandle(handle: RenThreadHandle): RenThreadHandle {
  return {
    timeline: handle.timeline,
    queue: handle.queue,
    backgroundWork: handle.backgroundWork,
  };
}

type ThreadRefInput<Id extends string> =
  | Id
  | (Omit<Exclude<Parameters<RenApi["agents"]["ref"]>[0], string>, "id"> & { id: Id });

type WithFirstId<F, Id> = F extends (id: string, ...args: infer A) => infer R
  ? (id: Id, ...args: A) => R
  : never;

type WithThreadId<F, Id> = F extends (options: infer Options) => infer R
  ? (options: Omit<Options, "agentId"> & { threadId: Id }) => R
  : never;

export type RenDaemonClient = DaemonClientApi<RawIdInput, false>;
export type RoutedRenDaemonClient = DaemonClientApi<HostKeyInput, true>;

interface DaemonClientApi<Id extends string, Routed extends boolean> extends HistoryClient {
  readonly routed: Routed;
  admin: AdminClient;
  projects: ProjectsHost;
  config: RenApi["config"];
  git: GitHistoryClient;
  schedules: SchedulesClient;
  threads: {
    ref(thread: ThreadRefInput<Id>): RenThreadHandle;
  };
  harnesses: Omit<RenApi["providers"], "subscribe"> & {
    subscribe(
      handler: Parameters<RenApi["providers"]["subscribe"]>[0],
      options?: {
        onRestored?: () => void;
        onFailed?: () => void;
        onEstablished?: () => void;
      },
    ): () => void;
  };
  fetchThread(threadId: Id): Promise<RenAgent | null>;
  resumeThread: DaemonClient["resumeAgent"];
  fetchThreads(
    options: Parameters<DaemonClient["fetchAgents"]>[0],
  ): ReturnType<DaemonClient["fetchAgents"]>;
  inspectWorktreeRecovery: DaemonClient["inspectWorkspaceRecovery"];
  restoreWorktree: DaemonClient["restoreWorkspace"];
  importThread: DaemonClient["importAgent"];
  cancelThread(threadId: Id): Promise<void>;
  respondToPermission(
    threadId: Id,
    requestId: string,
    response: RenAgentPermissionResponse,
  ): Promise<void>;
  sendMessage(
    threadId: Id,
    text: string,
    options?: SendMessageOptions,
  ): Promise<AgentMessageReceipt>;
  listSkills(source: SkillSource<Id>): Promise<SkillEntry[]>;
  listHarnessSubagents(threadId: Id): Promise<HarnessSubagentInfo[]>;
  listHarnessSubagentsBatch(
    threadIds: readonly Id[],
  ): Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>;
  listRunningHarnessSubagents(): Promise<ReadonlyMap<string, ReadonlySet<string>> | null>;
  subscribeHarnessSubagents(
    handler: (event: HarnessSubagentUpdate) => void,
    onTimeline: (event: HarnessSubagentTimelineEvent) => void,
    lifecycle?: HostSubscriptionLifecycle,
  ): {
    ready: Promise<unknown>;
    release: () => void;
  };
  fetchHarnessSubagentTimeline: WithFirstId<DaemonClient["fetchProviderSubagentTimeline"], Id>;
  setThreadModel(threadId: Id, modelId: string): Promise<void>;
  setThreadReasoning(threadId: Id, reasoningId: string | null): Promise<void>;
  setThreadPermissions(threadId: Id, permissionId: string): Promise<void>;
  setThreadOptions(
    threadId: Id,
    patch: Record<string, unknown>,
    expectedHarnessId: string,
  ): Promise<void>;
  applyThreadConfig(
    threadId: Id,
    config: {
      modelId?: string | null;
      permissionId?: string;
      reasoningId?: string | null;
      options?: Record<string, unknown>;
    },
    expectedHarnessId: string,
  ): Promise<void>;
  switchThreadHarness: WithFirstId<DaemonClient["switchAgentProvider"], Id>;
  listUsageReports: DaemonClient["listUsageReports"];
  subscribeUsageReportChanges(
    handler: (report: UsageReportEntry) => void,
    onRestored?: () => void,
  ): () => void;
  subscribeBackgroundWork(
    threadId: Id,
    handler: (items: RenAgentBackgroundWorkItem[]) => void,
  ): () => void;
  observeDiff: DaemonClient["observeDiff"];
  fetchThreadPrompts: WithThreadId<DaemonClient["fetchAgentPrompts"], Id>;
  searchThreadTimeline: WithThreadId<DaemonClient["searchAgentTimeline"], Id>;
  uploadFile: DaemonClient["uploadFile"];
  readFile: DaemonClient["readFile"];
  listDirectory: DaemonClient["listDirectory"];
  startDictationStream: DaemonClient["startDictationStream"];
  sendDictationStreamChunk: DaemonClient["sendDictationStreamChunk"];
  finishDictationStream: DaemonClient["finishDictationStream"];
  cancelDictationStream: DaemonClient["cancelDictationStream"];
  subscribeDictationEvents(handlers: DictationEventHandlers): () => void;
  observeWorktreeSetup(
    worktreeId: Id,
    onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void,
  ): () => void;
  runWorktreeSetup(worktreeId: Id): Promise<void>;
  observeTerminals: DaemonClient["observeTerminals"];
  createTerminal: DaemonClient["createTerminal"];
  killTerminal: WithFirstId<DaemonClient["killTerminal"], RawIdInput>;
  renameTerminal(
    input: Omit<Parameters<DaemonClient["renameTerminal"]>[0], "terminalId"> & {
      terminalId: RawIdInput;
    },
  ): ReturnType<DaemonClient["renameTerminal"]>;
  observeTerminal: WithFirstId<DaemonClient["observeTerminal"], RawIdInput>;
  sendTerminalInput: WithFirstId<DaemonClient["sendTerminalInput"], RawIdInput>;
}

interface ClientDeps
  extends
    HostConnection,
    Pick<ThreadList, "confirmLocalThread" | "mergeLocalOptions" | "upsertLocalThread"> {
  projectsHost: ProjectsHost;
}

export function isDaemonConnectionError(err: unknown): err is DaemonConnectionError {
  return err instanceof DaemonConnectionError;
}

export function isUnsupportedDaemonRequest(err: unknown): boolean {
  return (
    err instanceof DaemonRpcError &&
    (err.code === "unknown_schema" || err.code === "invalid_message")
  );
}

export function blockedWorktrees(err: unknown) {
  return err instanceof ProjectRemoveBlockedError && err.blocked.length ? err.blocked : null;
}

export function isHarnessSwitchError(err: unknown): err is AgentProviderSwitchError {
  return err instanceof AgentProviderSwitchError;
}

export function hostHomeDir(client: Pick<RenDaemonClient, "admin">): string | null {
  return normalizePosixPath(client.admin.getLastServerInfoMessage()?.homeDir) || null;
}

export function createRenDaemonClient({
  daemon,
  api,
  projectsHost,
  confirmLocalThread,
  mergeLocalOptions,
  upsertLocalThread,
}: ClientDeps): RenDaemonClient {
  return {
    routed: false,
    admin: daemon,
    projects: projectsHost,
    config: api.config,
    git: daemon,
    schedules: daemon,
    threads: { ref: (...args) => narrowThreadHandle(api.agents.ref(...args)) },
    harnesses: {
      ...api.providers,
      snapshot: async (options) => {
        const pending = waitForEventFlush(api);
        if (pending) await pending;
        return api.providers.snapshot(options);
      },
      subscribe: (handler, options) =>
        subscribeRenewedEvent(
          daemon,
          api,
          "providers_snapshot_update",
          (message) => {
            if (message.type === "providers_snapshot_update") handler(message.payload);
          },
          {
            onRestored: options?.onRestored,
            onFailed: options?.onFailed,
            onEstablished: options?.onEstablished,
          },
        ).release,
    },
    respondToPermission: async (threadId, requestId, response) => {
      await daemon.respondToPermissionAndWait(threadId, requestId, response);
    },
    cancelThread: async (threadId) => {
      await daemon.cancelAgent(threadId);
    },
    sendMessage: (...args) => daemon.sendAgentMessage(...args),
    listSkills: async (source) => {
      const { harnessId, ...target } = source;
      const res = await daemon.listCommands(
        "threadId" in target
          ? { agentId: target.threadId }
          : {
              draftConfig: {
                provider: harnessId,
                model: target.model,
                cwd: target.cwd,
                ...(target.permissionId !== undefined && { modeId: target.permissionId }),
                ...(target.reasoningId !== undefined && { thinkingOptionId: target.reasoningId }),
                ...(target.harnessOptions && { providerOptions: target.harnessOptions }),
              },
            },
      );
      if (res.error) throw new Error(res.error);
      return res.commands;
    },
    listHarnessSubagents: async (threadId) => {
      const { subagents } = await daemon.listProviderSubagents(threadId);
      return subagents.map((subagent) => toHarnessSubagentInfo(subagent));
    },
    listHarnessSubagentsBatch: async (threadIds) => {
      if (!daemon.supportsRunningProviderSubagents()) return null;
      if (threadIds.length === 0) return new Map();
      try {
        const entries = await daemon.listProviderSubagentsBatch(threadIds);
        const byThread = new Map<string, HarnessSubagentInfo[]>();
        for (const entry of entries) {
          byThread.set(
            entry.parentAgentId,
            entry.subagents.map((subagent) => toHarnessSubagentInfo(subagent)),
          );
        }
        return byThread;
      } catch (err) {
        if (err instanceof HostFeatureUnsupportedError || isUnsupportedDaemonRequest(err)) {
          return null;
        }
        throw err;
      }
    },
    listRunningHarnessSubagents: async () => {
      if (!daemon.supportsRunningProviderSubagents()) return null;
      try {
        const running = await daemon.listRunningProviderSubagents();
        const byThread = new Map<string, ReadonlySet<string>>();
        for (const entry of running) {
          if (entry.subagentIds.length > 0) {
            byThread.set(entry.parentAgentId, new Set(entry.subagentIds));
          }
        }
        return byThread;
      } catch (err) {
        if (err instanceof HostFeatureUnsupportedError || isUnsupportedDaemonRequest(err)) {
          return null;
        }
        throw err;
      }
    },
    subscribeHarnessSubagents: (handler, onTimeline, lifecycle) =>
      subscribeHarnessSubagentsForDaemon(daemon, api, handler, onTimeline, lifecycle),
    fetchHarnessSubagentTimeline: (...args) => daemon.fetchProviderSubagentTimeline(...args),
    setThreadModel: (threadId, modelId) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentModel(threadId, modelId),
        () => ({ model: modelId }),
      ),
    setThreadReasoning: (threadId, reasoningId) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentThinkingOption(threadId, reasoningId),
        () => ({ thinkingOptionId: reasoningId }),
      ),
    setThreadPermissions: (threadId, permissionId) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentMode(threadId, permissionId),
        () => ({ currentModeId: permissionId }),
      ),
    setThreadOptions: (threadId, patch, expectedHarnessId) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentOptions(threadId, patch, { expectedProvider: expectedHarnessId }),
        () => mergeLocalOptions(threadId, patch),
      ),
    applyThreadConfig: (threadId, config, expectedHarnessId) =>
      confirmLocalThread(
        threadId,
        () =>
          daemon.applyAgentConfig(
            threadId,
            {
              ...(config.modelId !== undefined && { modelId: config.modelId }),
              ...(config.permissionId !== undefined && { modeId: config.permissionId }),
              ...(config.reasoningId !== undefined && { thinkingOptionId: config.reasoningId }),
              ...(config.options && { options: config.options }),
            },
            { expectedProvider: expectedHarnessId },
          ),
        () => ({
          ...(config.modelId !== undefined ? { model: config.modelId } : {}),
          ...(config.reasoningId !== undefined ? { thinkingOptionId: config.reasoningId } : {}),
          ...(config.permissionId !== undefined ? { currentModeId: config.permissionId } : {}),
          ...(config.options ? mergeLocalOptions(threadId, config.options) : {}),
        }),
      ),
    switchThreadHarness: async (threadId, switchOptions) => {
      try {
        const res = await daemon.switchAgentProvider(threadId, switchOptions);
        if (res.agent) upsertLocalThread(res.agent);
        return res;
      } catch (err) {
        if (isHarnessSwitchError(err) && err.agent) upsertLocalThread(err.agent);
        throw err;
      }
    },
    fetchThread: async (threadId) =>
      (await daemon.fetchAgent({ agentId: threadId }))?.agent ?? null,
    resumeThread: (...args) => daemon.resumeAgent(...args),
    fetchThreads: (options) => daemon.fetchAgents(options),
    inspectWorktreeRecovery: (...args) => daemon.inspectWorkspaceRecovery(...args),
    restoreWorktree: (...args) => daemon.restoreWorkspace(...args),
    importThread: (input) => daemon.importAgent(input),
    fetchThreadHistory: (historyOptions) => daemon.fetchAgentHistory(historyOptions),
    listArchivedLocations: (listOptions) => daemon.listArchivedWorkspaces(listOptions),
    fetchRecentHarnessSessions: (sessionOptions) =>
      daemon.fetchRecentProviderSessions(sessionOptions),
    listUsageReports: (listOptions, onReport) => daemon.listUsageReports(listOptions, onReport),
    observeDiff: (compare) => daemon.observeDiff(compare),
    fetchThreadPrompts: ({ threadId, ...options }) =>
      daemon.fetchAgentPrompts({ ...options, agentId: threadId }),
    searchThreadTimeline: ({ threadId, ...options }) =>
      daemon.searchAgentTimeline({ ...options, agentId: threadId }),
    uploadFile: (input) => daemon.uploadFile(input),
    readFile: (cwd, filePath, requestId, maxBytes, timeout) =>
      daemon.readFile(cwd, filePath, requestId, maxBytes, timeout),
    listDirectory: (cwd, directoryPath, requestId) =>
      daemon.listDirectory(cwd, directoryPath, requestId),
    startDictationStream: (dictationId, format) => daemon.startDictationStream(dictationId, format),
    sendDictationStreamChunk: (dictationId, seq, audio, format) =>
      daemon.sendDictationStreamChunk(dictationId, seq, audio, format),
    finishDictationStream: (dictationId, finalSeq) =>
      daemon.finishDictationStream(dictationId, finalSeq),
    cancelDictationStream: (dictationId) => daemon.cancelDictationStream(dictationId),
    subscribeDictationEvents: (handlers) => subscribeDictationEventsForDaemon(daemon, handlers),
    observeWorktreeSetup: (worktreeId, onSnapshot) =>
      observeWorktreeSetup(daemon, worktreeId, onSnapshot),
    runWorktreeSetup: async (worktreeId) => {
      const res = await daemon.runWorkspaceSetup(worktreeId);
      if (res.error) throw new Error(res.error);
      if (!res.started) {
        throw new Error(i18n().t("locations.setup.error.notBlocked"));
      }
    },
    observeTerminals: (input) => daemon.observeTerminals(input),
    createTerminal: (cwd, name, requestId, createOptions) =>
      daemon.createTerminal(cwd, name, requestId, createOptions),
    killTerminal: (terminalId, requestId) => daemon.killTerminal(terminalId, requestId),
    renameTerminal: (input) => daemon.renameTerminal(input),
    observeTerminal: (terminalId, receive, observeOptions) =>
      daemon.observeTerminal(terminalId, receive, observeOptions),
    sendTerminalInput: (terminalId, message) => daemon.sendTerminalInput(terminalId, message),
    subscribeUsageReportChanges: (handler, onRestored) =>
      subscribeUsageReportChangesForDaemon(daemon, api, handler, onRestored),
    subscribeBackgroundWork: (threadId, handler) =>
      subscribeBackgroundWorkForDaemon(daemon, api, threadId, handler),
  };
}

interface RoutedClientDeps {
  primary: RenDaemonClient;
  defaultClient?: RenDaemonClient;
  route: (key: HostKeyInput) => ParsedHostKey & { client: RenDaemonClient };
  resolvePrimaryHostId: () => HostId | null;
  listPeerClients: () => ReadonlyArray<{ hostId: HostId; client: RenDaemonClient }>;
}

function routeById<K extends string, Args extends unknown[], Result>(
  route: (id: HostKeyInput) => {
    rawId: RawId;
    client: NoInfer<Record<K, (id: RawId, ...args: Args) => Result>>;
  },
  method: K,
): (key: HostKeyInput, ...args: Args) => Result {
  return (key, ...args) => {
    const { rawId, client } = route(key);
    return client[method](rawId, ...args);
  };
}

export function createRoutedRenDaemonClient(deps: RoutedClientDeps): RoutedRenDaemonClient {
  const base = deps.defaultClient ?? deps.primary;
  const { route } = deps;
  return {
    ...base,
    routed: true,
    threads: {
      ref: (thread) => {
        const { rawId, client } = route(typeof thread === "string" ? thread : thread.id);
        return client.threads.ref(typeof thread === "string" ? rawId : { ...thread, id: rawId });
      },
    },
    fetchThread: async (threadId) => {
      const { hostId, rawId, client } = route(threadId);
      const thread = await client.fetchThread(rawId);
      return thread && scopeRemoteThread(thread, hostId);
    },
    cancelThread: routeById(route, "cancelThread"),
    respondToPermission: routeById(route, "respondToPermission"),
    sendMessage: routeById(route, "sendMessage"),
    listSkills: (source) => {
      if ("threadId" in source) {
        const { rawId, client } = route(source.threadId);
        return client.listSkills({ ...source, threadId: rawId });
      }
      return base.listSkills(source);
    },
    listHarnessSubagents: routeById(route, "listHarnessSubagents"),
    listHarnessSubagentsBatch: async (threadIds) => {
      if (threadIds.length === 0) return new Map();
      const grouped = new Map<HostId | null, { client: RenDaemonClient; rawIds: RawId[] }>();
      for (const id of threadIds) {
        const { hostId, rawId, client } = route(id);
        const entry = grouped.get(hostId);
        if (entry) entry.rawIds.push(rawId);
        else grouped.set(hostId, { client, rawIds: [rawId] });
      }
      const primaryId = deps.resolvePrimaryHostId();
      const merged = new Map<string, HarnessSubagentInfo[]>();
      const results = await Promise.all(
        [...grouped.entries()].map(async ([hostId, { client, rawIds }]) => ({
          hostId,
          batch: await client.listHarnessSubagentsBatch(rawIds),
        })),
      );
      for (const { hostId, batch } of results) {
        if (batch === null) return null;
        for (const [rawParentId, subagents] of batch) {
          const scopedId =
            hostId === null ? rawParentId : toHostKey(hostId, rawParentId, primaryId);
          merged.set(scopedId, subagents);
        }
      }
      return merged;
    },
    listRunningHarnessSubagents: async () => {
      const primaryId = deps.resolvePrimaryHostId();
      const hosts = [{ hostId: null, client: deps.primary }, ...deps.listPeerClients()];
      const results = await Promise.all(
        hosts.map(async ({ hostId, client }) => ({
          hostId,
          summary: await client.listRunningHarnessSubagents(),
        })),
      );
      const merged = new Map<string, ReadonlySet<string>>();
      for (const { hostId, summary } of results) {
        if (summary === null) return null;
        for (const [parentId, ids] of summary) {
          merged.set(toHostKey(hostId, parentId, primaryId), ids);
        }
      }
      return merged;
    },
    subscribeHarnessSubagents: (handler, onTimeline, lifecycle) => {
      const primarySub = deps.primary.subscribeHarnessSubagents(handler, onTimeline, lifecycle);
      const primaryId = deps.resolvePrimaryHostId();
      const peerSubs = deps.listPeerClients().map(({ hostId, client }) => {
        const scoped = <T extends { parentThreadId: string }>(event: T) => ({
          ...event,
          parentThreadId: toHostKey(hostId, event.parentThreadId, primaryId),
        });
        return client.subscribeHarnessSubagents(
          (update) => handler(scoped(update)),
          (event) => onTimeline(scoped(event)),
          lifecycle && {
            onRestored: () => lifecycle.onRestored(hostId),
            onFailed: () => lifecycle.onFailed(hostId),
          },
        );
      });
      const allReady =
        peerSubs.length === 0
          ? primarySub.ready
          : Promise.all([
              primarySub.ready,
              Promise.allSettled(peerSubs.map((sub) => sub.ready)),
            ]).then(() => undefined);
      return {
        ready: allReady,
        release: () => {
          primarySub.release();
          for (const sub of peerSubs) sub.release();
        },
      };
    },
    fetchHarnessSubagentTimeline: routeById(route, "fetchHarnessSubagentTimeline"),
    setThreadModel: routeById(route, "setThreadModel"),
    setThreadReasoning: routeById(route, "setThreadReasoning"),
    setThreadPermissions: routeById(route, "setThreadPermissions"),
    setThreadOptions: routeById(route, "setThreadOptions"),
    applyThreadConfig: routeById(route, "applyThreadConfig"),
    switchThreadHarness: async (threadId, switchOptions) => {
      const { hostId, rawId, client } = route(threadId);
      try {
        const res = await client.switchThreadHarness(rawId, switchOptions);
        return res.agent ? { ...res, agent: scopeRemoteThread(res.agent, hostId) } : res;
      } catch (err) {
        if (isHarnessSwitchError(err) && err.agent) {
          Object.assign(err, { agent: scopeRemoteThread(err.agent, hostId) });
        }
        throw err;
      }
    },
    subscribeBackgroundWork: routeById(route, "subscribeBackgroundWork"),
    fetchThreadPrompts: async (options) => {
      const { rawId, client } = route(options.threadId);
      return client.fetchThreadPrompts({ ...options, threadId: rawId });
    },
    searchThreadTimeline: (searchOptions) => {
      const { rawId, client } = route(searchOptions.threadId);
      return client.searchThreadTimeline({ ...searchOptions, threadId: rawId });
    },
    startDictationStream: deps.primary.startDictationStream,
    sendDictationStreamChunk: deps.primary.sendDictationStreamChunk,
    finishDictationStream: deps.primary.finishDictationStream,
    cancelDictationStream: deps.primary.cancelDictationStream,
    subscribeDictationEvents: (handlers) => deps.primary.subscribeDictationEvents(handlers),
    observeWorktreeSetup: routeById(route, "observeWorktreeSetup"),
    runWorktreeSetup: routeById(route, "runWorktreeSetup"),
  };
}
