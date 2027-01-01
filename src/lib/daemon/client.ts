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
  subscribeProviderSubagentsForDaemon,
  subscribeRenewedEvent,
  subscribeUsageReportChangesForDaemon,
  toHarnessSubagentInfo,
  type DictationEventHandlers,
  type HarnessSubagentInfo,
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
export { ProjectAddError } from "@ren/client/internal/daemon-client";

export type HistoryClient = Pick<
  DaemonClient,
  "fetchAgentHistory" | "listArchivedWorkspaces" | "fetchRecentProviderSessions"
>;

export type HistoryResumeClient = Pick<DaemonClient, "fetchAgent" | "resumeAgent">;

export type HistoryRestoreClient = Pick<
  DaemonClient,
  "fetchAgents" | "inspectWorkspaceRecovery" | "restoreWorkspace"
>;

export type HistoryImportClient = Pick<DaemonClient, "importAgent">;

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
      modeId?: string;
      thinkingOptionId?: string;
      providerOptions?: Record<string, unknown>;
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

type AgentRefInput<Id extends string> =
  | Id
  | (Omit<Exclude<Parameters<RenApi["agents"]["ref"]>[0], string>, "id"> & { id: Id });

type WithFirstId<F, Id> = F extends (id: string, ...args: infer A) => infer R
  ? (id: Id, ...args: A) => R
  : never;

type WithAgentId<F, Id> = F extends (options: infer Options) => infer R
  ? (options: Omit<Options, "agentId"> & { agentId: Id }) => R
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
  agents: {
    ref(thread: AgentRefInput<Id>): RenThreadHandle;
  };
  providers: Omit<RenApi["providers"], "subscribe"> & {
    subscribe(
      handler: Parameters<RenApi["providers"]["subscribe"]>[0],
      options?: { onRestored?: () => void },
    ): () => void;
  };
  fetchAgent(options: { agentId: Id }): Promise<{ agent: RenAgent } | null>;
  cancelAgent(threadId: Id): Promise<void>;
  respondToPermission(
    threadId: Id,
    requestId: string,
    response: RenAgentPermissionResponse,
  ): Promise<void>;
  sendAgentMessage(
    threadId: Id,
    text: string,
    options?: SendMessageOptions,
  ): Promise<AgentMessageReceipt>;
  listSkills(source: SkillSource<Id>): Promise<SkillEntry[]>;
  listProviderSubagents(threadId: Id): Promise<HarnessSubagentInfo[]>;
  subscribeProviderSubagents(
    handler: (event: HarnessSubagentUpdate) => void,
    onTimeline: (event: HarnessSubagentTimelineEvent) => void,
    lifecycle?: HostSubscriptionLifecycle,
  ): {
    ready: Promise<unknown>;
    release: () => void;
  };
  fetchProviderSubagentTimeline: WithFirstId<DaemonClient["fetchProviderSubagentTimeline"], Id>;
  setAgentModel(threadId: Id, modelId: string): Promise<void>;
  setAgentThinkingOption(threadId: Id, thinkingOptionId: string | null): Promise<void>;
  setAgentMode(threadId: Id, modeId: string): Promise<void>;
  setAgentOptions(
    threadId: Id,
    patch: Record<string, unknown>,
    expectedProvider: string,
  ): Promise<void>;
  applyAgentConfig(
    threadId: Id,
    config: {
      modelId?: string | null;
      modeId?: string;
      thinkingOptionId?: string | null;
      options?: Record<string, unknown>;
    },
    expectedProvider: string,
  ): Promise<void>;
  switchAgentProvider: WithFirstId<DaemonClient["switchAgentProvider"], Id>;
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
  fetchAgentPrompts: WithAgentId<DaemonClient["fetchAgentPrompts"], Id>;
  searchAgentTimeline: WithAgentId<DaemonClient["searchAgentTimeline"], Id>;
  uploadFile: DaemonClient["uploadFile"];
  readFile: DaemonClient["readFile"];
  listDirectory: DaemonClient["listDirectory"];
  startDictationStream: DaemonClient["startDictationStream"];
  sendDictationStreamChunk: DaemonClient["sendDictationStreamChunk"];
  finishDictationStream: DaemonClient["finishDictationStream"];
  cancelDictationStream: DaemonClient["cancelDictationStream"];
  subscribeDictationEvents(handlers: DictationEventHandlers): () => void;
  observeWorkspaceSetup(
    worktreeId: Id,
    onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void,
  ): () => void;
  runWorkspaceSetup(worktreeId: Id): Promise<void>;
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

export function isAgentProviderSwitchError(err: unknown): err is AgentProviderSwitchError {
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
    agents: { ref: (...args) => narrowThreadHandle(api.agents.ref(...args)) },
    providers: {
      ...api.providers,
      subscribe: (handler, options) =>
        subscribeRenewedEvent(
          daemon,
          api,
          "providers_snapshot_update",
          (message) => {
            if (message.type === "providers_snapshot_update") handler(message.payload);
          },
          { onRestored: options?.onRestored, restoreOnInitialConnect: true },
        ).release,
    },
    respondToPermission: async (threadId, requestId, response) => {
      await daemon.respondToPermissionAndWait(threadId, requestId, response);
    },
    cancelAgent: async (threadId) => {
      await daemon.cancelAgent(threadId);
    },
    sendAgentMessage: (...args) => daemon.sendAgentMessage(...args),
    listSkills: async (source) => {
      const { harnessId, ...target } = source;
      const res = await daemon.listCommands(
        "threadId" in target
          ? { agentId: target.threadId }
          : { draftConfig: { provider: harnessId, ...target } },
      );
      if (res.error) throw new Error(res.error);
      return res.commands;
    },
    listProviderSubagents: async (threadId) => {
      const { subagents } = await daemon.listProviderSubagents(threadId);
      return subagents.map((subagent) => toHarnessSubagentInfo(subagent));
    },
    subscribeProviderSubagents: (handler, onTimeline, lifecycle) =>
      subscribeProviderSubagentsForDaemon(daemon, api, handler, onTimeline, lifecycle),
    fetchProviderSubagentTimeline: (...args) => daemon.fetchProviderSubagentTimeline(...args),
    setAgentModel: (threadId, modelId) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentModel(threadId, modelId),
        () => ({ model: modelId }),
      ),
    setAgentThinkingOption: (threadId, thinkingOptionId) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentThinkingOption(threadId, thinkingOptionId),
        () => ({ thinkingOptionId }),
      ),
    setAgentMode: (threadId, modeId) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentMode(threadId, modeId),
        () => ({ currentModeId: modeId }),
      ),
    setAgentOptions: (threadId, patch, expectedProvider) =>
      confirmLocalThread(
        threadId,
        () => daemon.setAgentOptions(threadId, patch, { expectedProvider }),
        () => mergeLocalOptions(threadId, patch),
      ),
    applyAgentConfig: (threadId, config, expectedProvider) =>
      confirmLocalThread(
        threadId,
        () => daemon.applyAgentConfig(threadId, config, { expectedProvider }),
        () => ({
          ...(config.modelId !== undefined ? { model: config.modelId } : {}),
          ...(config.thinkingOptionId !== undefined
            ? { thinkingOptionId: config.thinkingOptionId }
            : {}),
          ...(config.modeId !== undefined ? { currentModeId: config.modeId } : {}),
          ...(config.options ? mergeLocalOptions(threadId, config.options) : {}),
        }),
      ),
    switchAgentProvider: async (threadId, switchOptions) => {
      try {
        const res = await daemon.switchAgentProvider(threadId, switchOptions);
        if (res.agent) upsertLocalThread(res.agent);
        return res;
      } catch (err) {
        if (isAgentProviderSwitchError(err) && err.agent) upsertLocalThread(err.agent);
        throw err;
      }
    },
    fetchAgent: (fetchOptions) => daemon.fetchAgent(fetchOptions),
    fetchAgentHistory: (historyOptions) => daemon.fetchAgentHistory(historyOptions),
    listArchivedWorkspaces: (listOptions) => daemon.listArchivedWorkspaces(listOptions),
    fetchRecentProviderSessions: (sessionOptions) =>
      daemon.fetchRecentProviderSessions(sessionOptions),
    listUsageReports: (listOptions, onReport) => daemon.listUsageReports(listOptions, onReport),
    observeDiff: (compare) => daemon.observeDiff(compare),
    fetchAgentPrompts: (options) => daemon.fetchAgentPrompts(options),
    searchAgentTimeline: (options) => daemon.searchAgentTimeline(options),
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
    observeWorkspaceSetup: (worktreeId, onSnapshot) =>
      observeWorktreeSetup(daemon, worktreeId, onSnapshot),
    runWorkspaceSetup: async (worktreeId) => {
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
  listPeerClients: () => ReadonlyArray<{ serverId: HostId; client: RenDaemonClient }>;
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
    agents: {
      ref: (thread) => {
        const { rawId, client } = route(typeof thread === "string" ? thread : thread.id);
        return client.agents.ref(typeof thread === "string" ? rawId : { ...thread, id: rawId });
      },
    },
    fetchAgent: async (fetchOptions) => {
      const { hostId, rawId, client } = route(fetchOptions.agentId);
      const res = await client.fetchAgent({ agentId: rawId });
      return res && { agent: scopeRemoteThread(res.agent, hostId) };
    },
    cancelAgent: routeById(route, "cancelAgent"),
    respondToPermission: routeById(route, "respondToPermission"),
    sendAgentMessage: routeById(route, "sendAgentMessage"),
    listSkills: (source) => {
      if ("threadId" in source) {
        const { rawId, client } = route(source.threadId);
        return client.listSkills({ ...source, threadId: rawId });
      }
      return base.listSkills(source);
    },
    listProviderSubagents: routeById(route, "listProviderSubagents"),
    subscribeProviderSubagents: (handler, onTimeline, lifecycle) => {
      const primarySub = deps.primary.subscribeProviderSubagents(handler, onTimeline, lifecycle);
      const primaryId = deps.resolvePrimaryHostId();
      const peerSubs = deps.listPeerClients().map(({ serverId, client }) => {
        const scoped = <T extends { parentAgentId: string }>(event: T) => ({
          ...event,
          parentAgentId: toHostKey(serverId, event.parentAgentId, primaryId),
        });
        return client.subscribeProviderSubagents(
          (update) => handler(scoped(update)),
          (event) => onTimeline(scoped(event)),
          lifecycle && {
            onRestored: () => lifecycle.onRestored(serverId),
            onFailed: () => lifecycle.onFailed(serverId),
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
    fetchProviderSubagentTimeline: routeById(route, "fetchProviderSubagentTimeline"),
    setAgentModel: routeById(route, "setAgentModel"),
    setAgentThinkingOption: routeById(route, "setAgentThinkingOption"),
    setAgentMode: routeById(route, "setAgentMode"),
    setAgentOptions: routeById(route, "setAgentOptions"),
    applyAgentConfig: routeById(route, "applyAgentConfig"),
    switchAgentProvider: async (threadId, switchOptions) => {
      const { hostId, rawId, client } = route(threadId);
      try {
        const res = await client.switchAgentProvider(rawId, switchOptions);
        return res.agent ? { ...res, agent: scopeRemoteThread(res.agent, hostId) } : res;
      } catch (err) {
        if (isAgentProviderSwitchError(err) && err.agent) {
          Object.assign(err, { agent: scopeRemoteThread(err.agent, hostId) });
        }
        throw err;
      }
    },
    subscribeBackgroundWork: routeById(route, "subscribeBackgroundWork"),
    fetchAgentPrompts: async (options) => {
      const { rawId, client } = route(options.agentId);
      return client.fetchAgentPrompts({ ...options, agentId: rawId });
    },
    searchAgentTimeline: (searchOptions) => {
      const { rawId, client } = route(searchOptions.agentId);
      return client.searchAgentTimeline({ ...searchOptions, agentId: rawId });
    },
    startDictationStream: deps.primary.startDictationStream,
    sendDictationStreamChunk: deps.primary.sendDictationStreamChunk,
    finishDictationStream: deps.primary.finishDictationStream,
    cancelDictationStream: deps.primary.cancelDictationStream,
    subscribeDictationEvents: (handlers) => deps.primary.subscribeDictationEvents(handlers),
    observeWorkspaceSetup: routeById(route, "observeWorkspaceSetup"),
    runWorkspaceSetup: routeById(route, "runWorkspaceSetup"),
  };
}
