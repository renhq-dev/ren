import type {
  RenAgent,
  RenAgentBackgroundWorkItem,
  RenAgentHandle,
  RenAgentPermissionResponse,
  RenApi,
} from "@ren/client";
import {
  AgentProviderSwitchError,
  type AgentMessageReceipt,
  type DaemonClient,
  type SendMessageOptions,
} from "@ren/client/internal/daemon-client";
import type { AgentTimelineItem } from "@ren/protocol/agent-types";
import type { HistoryClient } from "../threads/archiveHistory";
import type { GitHistoryClient } from "../git/gitHistory";
import {
  parseHostKey,
  scopeRemoteThread,
  toHostKey,
  type HostId,
  type HostIdInput,
  type HostKeyInput,
  type RawId,
} from "./hostRef";
import type { SchedulesClient } from "../settings/schedules";
import type { SkillEntry, SkillSource } from "../composer/skills";
import type { UsageReportEntry } from "../usage/usageReconcile";
import { normalizeFsPath } from "../locations/locationCatalog";
import { observeWorktreeSetup, type WorktreeSetupSnapshot } from "../locations/worktreeSetup";
import { isRecord, readRecord } from "../records";
import type { ProjectsHost } from "./projects";
import { subscribeWithRenewal } from "./subscriptionRenewal";

export interface HarnessSubagentInfo {
  id: string;
  provider: string;
  model: string | null;
  title: string;
  subtitle: string | null;
  status: string;
  cwd: string | null;
  createdAt: string;
  toolCallId?: string | null;
}

interface HarnessSubagentRef {
  parentAgentId: string;
  subagentId: string;
}

export interface HarnessSubagentRow {
  item: AgentTimelineItem;
  timestamp: string;
  epoch: string;
  seqStart: number;
  seq: number;
}

export interface HarnessSubagentTimelineEvent extends HarnessSubagentRef {
  row?: HarnessSubagentRow;
}

export type HarnessSubagentUpdate =
  | { kind: "upsert"; parentAgentId: string; subagent: HarnessSubagentInfo }
  | { kind: "remove"; parentAgentId: string; subagentId: string };

interface ArchivedThreadsHandlers {
  onSnapshot: (hostKey: string, threads: RenAgent[]) => void;
  onUpsert: (hostKey: string, thread: RenAgent) => void;
  onRemove: (hostKey: string, threadId: string) => void;
}

function toHarnessSubagentInfo(raw: {
  id: string;
  provider?: string;
  model?: string | null;
  title: string | null;
  description: string | null;
  subtitle?: string | null;
  status: string;
  cwd?: string | null;
  createdAt: string;
  toolCallId?: string | null;
}): HarnessSubagentInfo {
  const type = raw.title?.trim() ?? "";
  const title = raw.description?.trim() || type || "Subagent";
  const subtitle = raw.subtitle?.trim().replace(/\s*\u00b7\s*/g, ", ") || type;
  const model = raw.model?.trim() || null;
  return {
    id: raw.id,
    provider: raw.provider ?? "",
    model,
    title,
    subtitle: subtitle && subtitle !== title ? subtitle : null,
    status: raw.status,
    cwd: raw.cwd ?? null,
    createdAt: raw.createdAt,
    toolCallId: raw.toolCallId ?? null,
  };
}

export interface DictationEventHandlers {
  onPartial?: (payload: { dictationId: string; text: string }) => void;
  onError?: (payload: {
    dictationId: string;
    error: string;
    retryable: boolean;
    reasonCode?: string;
  }) => void;
}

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

export interface RenDaemonClient extends HistoryClient {
  admin: AdminClient;
  projects: ProjectsHost;
  config: RenApi["config"];
  git: GitHistoryClient;
  schedules: SchedulesClient;
  agents: {
    ref(thread: Parameters<RenApi["agents"]["ref"]>[0]): RenThreadHandle;
  };
  providers: Pick<
    RenApi["providers"],
    | "snapshot"
    | "refresh"
    | "diagnostic"
    | "listModels"
    | "listModes"
    | "listControls"
    | "waitForReady"
  > & {
    subscribe(
      handler: Parameters<RenApi["providers"]["subscribe"]>[0],
      options?: { onRestored?: () => void },
    ): () => void;
  };
  fetchAgent(options: { agentId: string }): Promise<{ agent: RenAgent } | null>;
  cancelAgent(threadId: string): Promise<void>;
  respondToPermission(
    threadId: string,
    requestId: string,
    response: RenAgentPermissionResponse,
  ): Promise<void>;
  sendAgentMessage(
    threadId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<AgentMessageReceipt>;
  listCommands(source: SkillSource): Promise<SkillEntry[]>;
  listProviderSubagents(threadId: string): Promise<HarnessSubagentInfo[]>;
  subscribeProviderSubagents(
    handler: (event: HarnessSubagentUpdate) => void,
    onTimeline: (event: HarnessSubagentTimelineEvent) => void,
    lifecycle?: HostSubscriptionLifecycle,
  ): {
    ready: Promise<unknown>;
    release: () => void;
  };
  subscribeArchivedThreads(handlers: ArchivedThreadsHandlers): {
    hostKeys: readonly string[];
    release: () => void;
  };
  fetchProviderSubagentTimeline: DaemonClient["fetchProviderSubagentTimeline"];
  setAgentModel(threadId: string, modelId: string): Promise<void>;
  setAgentThinkingOption(threadId: string, thinkingOptionId: string | null): Promise<void>;
  setAgentMode(threadId: string, modeId: string): Promise<void>;
  setAgentOptions(
    threadId: string,
    patch: Record<string, unknown>,
    expectedProvider: string,
  ): Promise<void>;
  applyAgentConfig(
    threadId: string,
    config: {
      modelId?: string | null;
      modeId?: string;
      thinkingOptionId?: string | null;
      options?: Record<string, unknown>;
    },
    expectedProvider: string,
  ): Promise<void>;
  switchAgentProvider: DaemonClient["switchAgentProvider"];
  listUsageReports: DaemonClient["listUsageReports"];
  subscribeUsageReportChanges(
    handler: (report: UsageReportEntry) => void,
    onRestored?: () => void,
  ): () => void;
  subscribeBackgroundWork(
    threadId: string,
    handler: (items: RenAgentBackgroundWorkItem[]) => void,
  ): () => void;
  observeDiff: DaemonClient["observeDiff"];
  searchAgentTimeline: DaemonClient["searchAgentTimeline"];
  uploadFile: DaemonClient["uploadFile"];
  readFile: DaemonClient["readFile"];
  listDirectory: DaemonClient["listDirectory"];
  startDictationStream: DaemonClient["startDictationStream"];
  sendDictationStreamChunk: DaemonClient["sendDictationStreamChunk"];
  finishDictationStream: DaemonClient["finishDictationStream"];
  cancelDictationStream: DaemonClient["cancelDictationStream"];
  subscribeDictationEvents(handlers: DictationEventHandlers): () => void;
  observeWorkspaceSetup(
    worktreeId: string,
    onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void,
  ): () => void;
  runWorkspaceSetup(worktreeId: string): Promise<void>;
  observeTerminals: DaemonClient["observeTerminals"];
  createTerminal: DaemonClient["createTerminal"];
  killTerminal: DaemonClient["killTerminal"];
  renameTerminal: DaemonClient["renameTerminal"];
  observeTerminal: DaemonClient["observeTerminal"];
  sendTerminalInput: DaemonClient["sendTerminalInput"];
}

type EventSubscriptionName = Parameters<RenApi["observeEvents"]>[0][number];
type EventMessageHandler = Parameters<
  ReturnType<RenApi["observeEvents"]>["subscribe"]
>[0]["update"];

export interface ManagedSub {
  release: () => void;
}

interface SubscriptionLifecycle {
  onRestored?: (() => void) | undefined;
  onFailed?: (() => void) | undefined;
  restoreOnInitialConnect?: boolean | undefined;
}

interface HostSubscriptionLifecycle {
  onRestored: (serverId: HostIdInput | null) => void;
  onFailed: (serverId: HostIdInput | null) => void;
}

export function subscribeScopedEvent(
  api: RenApi,
  event: EventSubscriptionName,
  onUpdate: EventMessageHandler,
  onError?: () => void,
  onSnapshot?: () => void,
): { ready: Promise<unknown>; release: () => void } {
  const obs = api.observeEvents([event]);
  const off = obs.subscribe({
    snapshot: () => onSnapshot?.(),
    update: onUpdate,
    error: () => {
      onError?.();
    },
  });
  return {
    ready: obs.ready,
    release: () => {
      off();
      void obs.release().catch(() => {});
    },
  };
}

function subscribeRenewedEvent(
  daemon: DaemonClient,
  api: RenApi,
  event: EventSubscriptionName,
  onUpdate: EventMessageHandler,
  { onRestored, onFailed, restoreOnInitialConnect = false }: SubscriptionLifecycle,
): { ready: Promise<unknown>; release: () => void } {
  let ready: Promise<unknown> = Promise.resolve();
  let disconnectedBeforeEstablish = restoreOnInitialConnect && !daemon.isConnected;
  const offStatus = restoreOnInitialConnect
    ? daemon.subscribeConnectionStatus(({ status }) => {
        if (status !== "connected") disconnectedBeforeEstablish = true;
      })
    : null;
  const releaseRenewal = subscribeWithRenewal(daemon, (lost, renewed) => {
    let established = renewed;
    const sub = subscribeScopedEvent(
      api,
      event,
      onUpdate,
      () => {
        lost();
        onFailed?.();
      },
      () => {
        if (established || disconnectedBeforeEstablish) onRestored?.();
        established = true;
        disconnectedBeforeEstablish = false;
      },
    );
    if (!renewed) ready = sub.ready;
    return sub.release;
  });
  return {
    ready,
    release: () => {
      offStatus?.();
      releaseRenewal();
    },
  };
}

function isOptionalNullableNumber(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "number";
}

function isUsageWindow(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    isOptionalNullableNumber(value.usedPct) &&
    isOptionalNullableNumber(value.remainingPct) &&
    isOptionalNullableNumber(value.shortfallPct)
  );
}

function isUsageBalance(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    typeof value.unit === "string" &&
    isOptionalNullableNumber(value.used) &&
    isOptionalNullableNumber(value.remaining) &&
    isOptionalNullableNumber(value.limit)
  );
}

function isUsageDetail(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    typeof value.value === "string"
  );
}

function isUsageProblem(value: unknown): boolean {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "expired":
      return typeof value.expiresAt === "string";
    case "rejected":
      return typeof value.status === "number";
    case "no_quota":
      return typeof value.detail === "string";
    default:
      return false;
  }
}

function isAvailableUsageReport(report: Record<string, unknown>): boolean {
  return (
    report.status === "available" &&
    Array.isArray(report.windows) &&
    report.windows.every(isUsageWindow) &&
    (report.balances === undefined ||
      (Array.isArray(report.balances) && report.balances.every(isUsageBalance))) &&
    (report.details === undefined ||
      (Array.isArray(report.details) && report.details.every(isUsageDetail)))
  );
}

function isUsageReportStatus(report: Record<string, unknown>): boolean {
  switch (report.status) {
    case "available":
      return isAvailableUsageReport(report);
    case "unavailable":
      return isUsageProblem(report.problem);
    case "error":
      return typeof report.error === "string";
    case "not_fetched":
      return true;
    default:
      return false;
  }
}

function isUsageReportEntry(value: unknown): value is UsageReportEntry {
  const entry = readRecord(value);
  if (!entry) return false;
  const report = readRecord(entry.report);
  return (
    typeof entry.id === "string" &&
    typeof entry.fetchedAt === "string" &&
    typeof entry.sourceId === "string" &&
    typeof entry.sourceLabel === "string" &&
    isRecord(entry.account) &&
    report !== null &&
    isUsageReportStatus(report) &&
    (entry.lastSuccessful === undefined ||
      (isRecord(entry.lastSuccessful) &&
        typeof entry.lastSuccessful.fetchedAt === "string" &&
        isRecord(entry.lastSuccessful.report) &&
        isAvailableUsageReport(entry.lastSuccessful.report))) &&
    (entry.unresolved === undefined ||
      (isRecord(entry.unresolved) &&
        typeof entry.unresolved.tier === "string" &&
        typeof entry.unresolved.reason === "string" &&
        typeof entry.unresolved.title === "string" &&
        typeof entry.unresolved.detail === "string")) &&
    (entry.loginErrors === undefined ||
      (Array.isArray(entry.loginErrors) &&
        entry.loginErrors.every(
          (item) =>
            isRecord(item) &&
            typeof item.harness === "string" &&
            isRecord(item.report) &&
            (item.report.status === "unavailable" || item.report.status === "error") &&
            isUsageReportStatus(item.report),
        )))
  );
}

interface ClientDeps {
  daemon: DaemonClient;
  api: RenApi;
  projectsHost: ProjectsHost;
  confirmLocalThread: (
    threadId: string,
    send: () => Promise<unknown>,
    patch: () => Partial<RenAgent>,
  ) => Promise<void>;
  mergeLocalOptions: (
    threadId: string,
    patch: Record<string, unknown>,
  ) => { options: Record<string, unknown> };
  upsertLocalThread: (thread: RenAgent) => void;
}

export function hostHomeDir(client: Pick<RenDaemonClient, "admin">): string | null {
  return normalizeFsPath(client.admin.getLastServerInfoMessage()?.homeDir) || null;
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
    admin: daemon,
    projects: projectsHost,
    config: api.config,
    git: daemon,
    schedules: daemon,
    agents: { ref: (...args) => narrowThreadHandle(api.agents.ref(...args)) },
    providers: {
      snapshot: (...args) => api.providers.snapshot(...args),
      refresh: (...args) => api.providers.refresh(...args),
      diagnostic: (...args) => api.providers.diagnostic(...args),
      listModels: (...args) => api.providers.listModels(...args),
      listModes: (...args) => api.providers.listModes(...args),
      listControls: (...args) => api.providers.listControls(...args),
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
      waitForReady: (...args) => api.providers.waitForReady(...args),
    },
    respondToPermission: async (threadId, requestId, response) => {
      await daemon.respondToPermissionAndWait(threadId, requestId, response);
    },
    cancelAgent: async (threadId) => {
      await daemon.cancelAgent(threadId);
    },
    sendAgentMessage: (threadId, text, sendOptions) =>
      daemon.sendAgentMessage(threadId, text, sendOptions),
    listCommands: async (source) => {
      const res = await daemon.listCommands(
        "threadId" in source
          ? { agentId: source.threadId }
          : { draftConfig: { provider: source.harnessId, model: source.model, cwd: source.cwd } },
      );
      if (res.error) throw new Error(res.error);
      return res.commands;
    },
    listProviderSubagents: async (threadId) => {
      const { subagents } = await daemon.listProviderSubagents(threadId);
      return subagents.map(toHarnessSubagentInfo);
    },
    subscribeProviderSubagents: (handler, onTimeline, lifecycle) =>
      subscribeRenewedEvent(
        daemon,
        api,
        "agent.provider_subagents.update",
        (msg) => {
          if (msg.type !== "agent.provider_subagents.update") return;
          const payload = msg.payload;
          if (payload.kind === "upsert") {
            handler({
              kind: "upsert",
              parentAgentId: payload.subagent.parentAgentId,
              subagent: toHarnessSubagentInfo(payload.subagent),
            });
          } else if (payload.kind === "remove") {
            handler({
              kind: "remove",
              parentAgentId: payload.parentAgentId,
              subagentId: payload.subagentId,
            });
          } else {
            const { parentAgentId, subagentId, item, timestamp, epoch, seqStart, seq } = payload;
            onTimeline({
              parentAgentId,
              subagentId,
              ...(seqStart === undefined ? {} : { row: { item, timestamp, epoch, seqStart, seq } }),
            });
          }
        },
        {
          onRestored: () => lifecycle?.onRestored(null),
          onFailed: () => lifecycle?.onFailed(null),
        },
      ),
    subscribeArchivedThreads: (handlers) => {
      const release = subscribeWithRenewal(daemon, (lost) => {
        let disposed = false;
        let snapshotGeneration = 0;
        let byId = new Map<string, RenAgent>();
        let dirtyIds = new Set<string>();
        const sub = daemon.observeAgents({
          filter: { archivedOnly: true },
          page: { limit: 200 },
        });
        const isCurrent = (gen: number) => !disposed && gen === snapshotGeneration;
        const loadRemaining = async (gen: number, initialCursor: string) => {
          let cursor: string | null = initialCursor;
          const seenCursors = new Set<string>([initialCursor]);
          let changed = false;
          while (cursor) {
            if (!isCurrent(gen)) return;
            let page: Awaited<ReturnType<typeof daemon.fetchAgents>>;
            try {
              page = await daemon.fetchAgents({
                filter: { archivedOnly: true },
                page: { limit: 200, cursor },
              });
            } catch {
              break;
            }
            if (!isCurrent(gen)) return;
            for (const entry of page.entries) {
              if (!entry.agent.archivedAt || dirtyIds.has(entry.agent.id)) continue;
              byId.set(entry.agent.id, entry.agent);
              changed = true;
            }
            const nextCursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
            if (!nextCursor || seenCursors.has(nextCursor)) break;
            seenCursors.add(nextCursor);
            cursor = nextCursor;
          }
          if (changed && isCurrent(gen)) {
            handlers.onSnapshot("", [...byId.values()]);
          }
        };
        const off = sub.subscribe({
          snapshot: (snap) => {
            if (disposed) return;
            const gen = ++snapshotGeneration;
            byId = new Map<string, RenAgent>();
            dirtyIds = new Set<string>();
            for (const entry of snap.entries) {
              if (entry.agent.archivedAt) byId.set(entry.agent.id, entry.agent);
            }
            handlers.onSnapshot("", [...byId.values()]);
            if (snap.pageInfo.hasMore && snap.pageInfo.nextCursor) {
              void loadRemaining(gen, snap.pageInfo.nextCursor);
            }
          },
          update: (msg) => {
            if (disposed || msg.type !== "agent_update") return;
            if (msg.payload.kind === "upsert") {
              const agent = msg.payload.agent;
              dirtyIds.add(agent.id);
              if (agent.archivedAt) {
                byId.set(agent.id, agent);
                handlers.onUpsert("", agent);
              } else if (byId.delete(agent.id)) {
                handlers.onRemove("", agent.id);
              }
            } else {
              dirtyIds.add(msg.payload.agentId);
              byId.delete(msg.payload.agentId);
              handlers.onRemove("", msg.payload.agentId);
            }
          },
          error: () => {
            if (!disposed) lost();
          },
        });
        return () => {
          disposed = true;
          off();
          void sub.release().catch(() => {});
        };
      });
      return {
        hostKeys: [""],
        release,
      };
    },
    fetchProviderSubagentTimeline: (parentThreadId, subagentId, fetchOptions) =>
      daemon.fetchProviderSubagentTimeline(parentThreadId, subagentId, fetchOptions),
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
        if (err instanceof AgentProviderSwitchError && err.agent) upsertLocalThread(err.agent);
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
    subscribeDictationEvents: (handlers) => {
      const offPartial = daemon.on("dictation_stream_partial", (msg) =>
        handlers.onPartial?.(msg.payload),
      );
      const offError = daemon.on("dictation_stream_error", (msg) =>
        handlers.onError?.(msg.payload),
      );
      return () => {
        offPartial();
        offError();
      };
    },
    observeWorkspaceSetup: (worktreeId, onSnapshot) =>
      observeWorktreeSetup(daemon, worktreeId, onSnapshot),
    runWorkspaceSetup: async (worktreeId) => {
      const res = await daemon.runWorkspaceSetup(worktreeId);
      if (res.error) throw new Error(res.error);
      if (!res.started) {
        throw new Error("Setup didn't start. Only setup that was blocked can rerun.");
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
      subscribeRenewedEvent(
        daemon,
        api,
        "status.usage_report_changed",
        (msg) => {
          if (msg.type !== "status") return;
          const payload = readRecord(msg.payload);
          if (payload?.status !== "usage_report_changed") return;
          if (!isUsageReportEntry(payload.report)) return;
          handler(payload.report);
        },
        { onRestored },
      ).release,
    subscribeBackgroundWork: (threadId, handler) =>
      subscribeWithRenewal(daemon, (lost) => {
        try {
          return api.agents.ref(threadId).backgroundWork.subscribe(handler, { onError: lost });
        } catch {
          lost();
          return () => {};
        }
      }),
  };
}

interface RoutedClientDeps {
  primary: RenDaemonClient;
  defaultClient?: RenDaemonClient;
  resolveHostClient: (serverId: HostId | null) => RenDaemonClient;
  resolvePrimaryHostId: () => HostId | null;
  listPeerClients: () => ReadonlyArray<{ serverId: HostId; client: RenDaemonClient }>;
}

type WithHostKeyFirstArg<F> = F extends (id: string, ...args: infer A) => infer R
  ? (id: HostKeyInput, ...args: A) => R
  : F;

type RoutedSkillSource =
  | (Exclude<SkillSource, { threadId: string }> & { threadId?: never })
  | (Omit<Extract<SkillSource, { threadId: string }>, "threadId"> & { threadId: HostKeyInput });

type RoutedAgentRefInput =
  | HostKeyInput
  | (Omit<Exclude<Parameters<RenApi["agents"]["ref"]>[0], string>, "id"> & { id: HostKeyInput });

type RoutedIdFirstMethod =
  | "cancelAgent"
  | "respondToPermission"
  | "sendAgentMessage"
  | "listProviderSubagents"
  | "fetchProviderSubagentTimeline"
  | "setAgentModel"
  | "setAgentThinkingOption"
  | "setAgentMode"
  | "setAgentOptions"
  | "applyAgentConfig"
  | "switchAgentProvider"
  | "subscribeBackgroundWork"
  | "observeWorkspaceSetup"
  | "runWorkspaceSetup";

export type RoutedRenDaemonClient = Omit<
  RenDaemonClient,
  RoutedIdFirstMethod | "agents" | "fetchAgent" | "listCommands" | "searchAgentTimeline"
> & {
  [K in RoutedIdFirstMethod]: WithHostKeyFirstArg<RenDaemonClient[K]>;
} & {
  agents: {
    ref(thread: RoutedAgentRefInput): RenThreadHandle;
  };
  fetchAgent(options: { agentId: HostKeyInput }): Promise<{ agent: RenAgent } | null>;
  listCommands(source: RoutedSkillSource): Promise<SkillEntry[]>;
  searchAgentTimeline(
    options: Omit<Parameters<DaemonClient["searchAgentTimeline"]>[0], "agentId"> & {
      agentId: HostKeyInput;
    },
  ): ReturnType<DaemonClient["searchAgentTimeline"]>;
};

export function createRoutedRenDaemonClient(deps: RoutedClientDeps): RoutedRenDaemonClient {
  const base = deps.defaultClient ?? deps.primary;
  const route = (
    key: HostKeyInput,
  ): { serverId: HostId | null; rawId: RawId; client: RenDaemonClient } => {
    const parsed = parseHostKey(key);
    return {
      serverId: parsed.hostId,
      rawId: parsed.rawId,
      client: deps.resolveHostClient(parsed.hostId),
    };
  };
  const routed = <K extends RoutedIdFirstMethod>(method: K) =>
    ((id: HostKeyInput, ...args: unknown[]) => {
      const { rawId, client } = route(id);
      return (client[method] as (id: RawId, ...args: unknown[]) => unknown)(rawId, ...args);
    }) as RoutedRenDaemonClient[K];

  return {
    admin: base.admin,
    projects: base.projects,
    config: base.config,
    git: base.git,
    schedules: base.schedules,
    providers: base.providers,
    agents: {
      ref: (thread) => {
        if (typeof thread === "string") {
          const { rawId, client } = route(thread);
          return narrowThreadHandle(client.agents.ref(rawId));
        }
        const { rawId, client } = route(thread.id);
        return narrowThreadHandle(client.agents.ref({ ...thread, id: rawId }));
      },
    },
    fetchAgent: async (fetchOptions) => {
      const { serverId, rawId, client } = route(fetchOptions.agentId);
      const res = await client.fetchAgent({ agentId: rawId });
      if (!res) return null;
      return {
        agent: scopeRemoteThread(res.agent, serverId, deps.resolvePrimaryHostId()),
      };
    },
    cancelAgent: routed("cancelAgent"),
    respondToPermission: routed("respondToPermission"),
    sendAgentMessage: routed("sendAgentMessage"),
    listCommands: (source) => {
      if ("threadId" in source && source.threadId !== undefined) {
        const { rawId, client } = route(source.threadId);
        return client.listCommands({ ...source, threadId: rawId });
      }
      return base.listCommands(source);
    },
    listProviderSubagents: routed("listProviderSubagents"),
    subscribeProviderSubagents: (handler, onTimeline, lifecycle) => {
      const primarySub = deps.primary.subscribeProviderSubagents(handler, onTimeline, lifecycle);
      const primaryId = deps.resolvePrimaryHostId();
      const peerSubs = deps.listPeerClients().map(({ serverId, client }) =>
        client.subscribeProviderSubagents(
          (update) => {
            handler({
              ...update,
              parentAgentId: toHostKey(serverId, update.parentAgentId, primaryId),
            });
          },
          (event) => {
            onTimeline({
              ...event,
              parentAgentId: toHostKey(serverId, event.parentAgentId, primaryId),
            });
          },
          lifecycle && {
            onRestored: () => lifecycle.onRestored(serverId),
            onFailed: () => lifecycle.onFailed(serverId),
          },
        ),
      );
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
    subscribeArchivedThreads: (handlers) => {
      const primarySub = deps.primary.subscribeArchivedThreads(handlers);
      const primaryId = deps.resolvePrimaryHostId();
      const peers = deps.listPeerClients();
      const peerSubs = peers.map(({ serverId, client }) =>
        client.subscribeArchivedThreads({
          onSnapshot: (_hostKey, threads) =>
            handlers.onSnapshot(
              serverId,
              threads.map((thread) => scopeRemoteThread(thread, serverId, primaryId)),
            ),
          onUpsert: (_hostKey, thread) =>
            handlers.onUpsert(serverId, scopeRemoteThread(thread, serverId, primaryId)),
          onRemove: (_hostKey, threadId) =>
            handlers.onRemove(serverId, toHostKey(serverId, threadId, primaryId)),
        }),
      );
      return {
        hostKeys: ["", ...peers.map((peer) => peer.serverId)],
        release: () => {
          primarySub.release();
          for (const sub of peerSubs) sub.release();
        },
      };
    },
    fetchProviderSubagentTimeline: routed("fetchProviderSubagentTimeline"),
    setAgentModel: routed("setAgentModel"),
    setAgentThinkingOption: routed("setAgentThinkingOption"),
    setAgentMode: routed("setAgentMode"),
    setAgentOptions: routed("setAgentOptions"),
    applyAgentConfig: routed("applyAgentConfig"),
    switchAgentProvider: async (threadId, switchOptions) => {
      const { serverId, rawId, client } = route(threadId);
      try {
        const res = await client.switchAgentProvider(rawId, switchOptions);
        if (res.agent) {
          return {
            ...res,
            agent: scopeRemoteThread(res.agent, serverId, deps.resolvePrimaryHostId()),
          };
        }
        return res;
      } catch (err) {
        if (err instanceof AgentProviderSwitchError && err.agent) {
          Object.assign(err as { agent?: RenAgent }, {
            agent: scopeRemoteThread(err.agent, serverId, deps.resolvePrimaryHostId()),
          });
        }
        throw err;
      }
    },
    fetchAgentHistory: (historyOptions) => base.fetchAgentHistory(historyOptions),
    listArchivedWorkspaces: (listOptions) => base.listArchivedWorkspaces(listOptions),
    fetchRecentProviderSessions: (sessionOptions) =>
      base.fetchRecentProviderSessions(sessionOptions),
    listUsageReports: (listOptions, onReport) => base.listUsageReports(listOptions, onReport),
    subscribeUsageReportChanges: (handler, onRestored) =>
      base.subscribeUsageReportChanges(handler, onRestored),
    subscribeBackgroundWork: routed("subscribeBackgroundWork"),
    observeDiff: (compare) => base.observeDiff(compare),
    searchAgentTimeline: (searchOptions) => {
      const { rawId, client } = route(searchOptions.agentId);
      return client.searchAgentTimeline({ ...searchOptions, agentId: rawId });
    },
    uploadFile: (input) => base.uploadFile(input),
    readFile: (cwd, filePath, requestId, maxBytes, timeout) =>
      base.readFile(cwd, filePath, requestId, maxBytes, timeout),
    listDirectory: (cwd, directoryPath, requestId) =>
      base.listDirectory(cwd, directoryPath, requestId),
    startDictationStream: (dictationId, format) =>
      deps.primary.startDictationStream(dictationId, format),
    sendDictationStreamChunk: (dictationId, seq, audio, format) =>
      deps.primary.sendDictationStreamChunk(dictationId, seq, audio, format),
    finishDictationStream: (dictationId, finalSeq) =>
      deps.primary.finishDictationStream(dictationId, finalSeq),
    cancelDictationStream: (dictationId) => deps.primary.cancelDictationStream(dictationId),
    subscribeDictationEvents: (handlers) => deps.primary.subscribeDictationEvents(handlers),
    observeWorkspaceSetup: routed("observeWorkspaceSetup"),
    runWorkspaceSetup: routed("runWorkspaceSetup"),
    observeTerminals: (input) => base.observeTerminals(input),
    createTerminal: (cwd, name, requestId, createOptions) =>
      base.createTerminal(cwd, name, requestId, createOptions),
    killTerminal: (terminalId, requestId) => base.killTerminal(terminalId, requestId),
    renameTerminal: (input) => base.renameTerminal(input),
    observeTerminal: (terminalId, receive, observeOptions) =>
      base.observeTerminal(terminalId, receive, observeOptions),
    sendTerminalInput: (terminalId, message) => base.sendTerminalInput(terminalId, message),
  };
}
