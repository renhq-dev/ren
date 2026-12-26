import type {
  OwnedSubscription,
  RenAgent,
  RenAgentBackgroundWorkItem,
  RenApi,
  SubscriptionObserver,
} from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import type { AgentTimelineItem } from "@ren/protocol/agent-types";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { isRecord, readRecord } from "../records";
import type { HostIdInput } from "./hostRef";
import { subscribeWithRenewal } from "./subscriptionRenewal";

type UsageListReportsResult = Awaited<ReturnType<DaemonClient["listUsageReports"]>>;

export type UsageReportEntry = UsageListReportsResult["reports"][number] & {
  hostId?: string | null;
  hostLabel?: string | null;
  rawReportId?: string;
};

type SetupObservation = ReturnType<DaemonClient["observeWorkspaceSetup"]>;
export type WorktreeSetupSnapshot = NonNullable<Awaited<SetupObservation["ready"]>["snapshot"]>;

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

export interface ArchivedThreadsHandlers {
  onSnapshot: (hostKey: string, threads: RenAgent[]) => void;
  onUpsert: (hostKey: string, thread: RenAgent) => void;
  onRemove: (hostKey: string, threadId: string) => void;
}

export interface DictationEventHandlers {
  onPartial?: (payload: { dictationId: string; text: string }) => void;
  onError?: (payload: {
    dictationId: string;
    error: string;
    retryable: boolean;
    reasonCode?: string | undefined;
  }) => void;
}

export interface ManagedSub {
  release: () => void;
}

interface SubscriptionLifecycle {
  onRestored?: (() => void) | undefined;
  onFailed?: (() => void) | undefined;
  restoreOnInitialConnect?: boolean | undefined;
}

export interface HostSubscriptionLifecycle {
  onRestored: (serverId: HostIdInput | null) => void;
  onFailed: (serverId: HostIdInput | null) => void;
}

type EventSubscriptionName = Parameters<RenApi["observeEvents"]>[0][number];
type EventMessageHandler = Parameters<
  ReturnType<RenApi["observeEvents"]>["subscribe"]
>[0]["update"];

function bindOwnedSub<T>(
  sub: Pick<OwnedSubscription<T>, "ready" | "subscribe" | "release">,
  observer: SubscriptionObserver<T & { subscriptionId: string }>,
): { ready: Promise<unknown>; release: () => void } {
  let disposed = false;
  void Promise.resolve(sub.ready).catch(() => {});
  const off = sub.subscribe({
    snapshot: (snap) => {
      if (!disposed) observer.snapshot(snap);
    },
    update: (msg) => {
      if (!disposed) observer.update(msg);
    },
    ...(observer.binary
      ? {
          binary: (payload: Uint8Array) => {
            if (!disposed) observer.binary?.(payload);
          },
        }
      : {}),
    error: (err) => {
      if (!disposed) observer.error?.(err);
    },
  });
  return {
    ready: sub.ready,
    release: () => {
      if (disposed) return;
      disposed = true;
      off();
      void sub.release().catch(() => {});
    },
  };
}

export function observeWorktreeSetup(
  daemon: Pick<DaemonClient, "observeWorkspaceSetup" | "subscribeConnectionStatus">,
  worktreeId: string,
  onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void,
): () => void {
  return subscribeWithRenewal(
    daemon,
    (lost) =>
      bindOwnedSub(daemon.observeWorkspaceSetup(worktreeId), {
        snapshot: (res) => onSnapshot(res.snapshot),
        update: (msg) => {
          if (msg.type === "workspace_setup_progress" && msg.payload.workspaceId === worktreeId) {
            onSnapshot(msg.payload);
          }
        },
        error: () => lost(),
      }).release,
  );
}

export function toHarnessSubagentInfo(
  raw: {
    id: string;
    provider?: string | undefined;
    model?: string | null | undefined;
    title: string | null;
    description: string | null;
    subtitle?: string | null | undefined;
    status: string;
    cwd?: string | null | undefined;
    createdAt: string;
    toolCallId?: string | null | undefined;
  },
  translator?: Translator,
): HarnessSubagentInfo {
  const type = raw.title?.trim() ?? "";
  const explicitTitle = raw.description?.trim() || type;
  const subtitle = raw.subtitle?.trim().replace(/\s*\u00b7\s*/g, ", ") || type;
  const model = raw.model?.trim() || null;
  const base = {
    id: raw.id,
    provider: raw.provider ?? "",
    model,
    subtitle: subtitle && subtitle !== explicitTitle ? subtitle : null,
    status: raw.status,
    cwd: raw.cwd ?? null,
    createdAt: raw.createdAt,
    toolCallId: raw.toolCallId ?? null,
  };
  if (explicitTitle) {
    return { ...base, title: explicitTitle };
  }
  if (translator) {
    return { ...base, title: translator.t("locations.daemon.subagentFallback") };
  }
  return {
    ...base,
    get title() {
      return i18n().t("locations.daemon.subagentFallback");
    },
  };
}

export function subscribeScopedEvent(
  api: RenApi,
  event: EventSubscriptionName,
  onUpdate: EventMessageHandler,
  onError?: () => void,
  onSnapshot?: () => void,
): { ready: Promise<unknown>; release: () => void } {
  return bindOwnedSub(api.observeEvents([event]), {
    snapshot: () => onSnapshot?.(),
    update: onUpdate,
    error: () => onError?.(),
  });
}

export function subscribeRenewedEvent(
  daemon: DaemonClient,
  api: RenApi,
  event: EventSubscriptionName,
  onUpdate: EventMessageHandler,
  { onRestored, onFailed, restoreOnInitialConnect = false }: SubscriptionLifecycle,
): { ready: Promise<unknown>; release: () => void } {
  let disposed = false;
  let ready: Promise<unknown> = Promise.resolve();
  let disconnectedBeforeEstablish = restoreOnInitialConnect && !daemon.isConnected;
  const offStatus = restoreOnInitialConnect
    ? daemon.subscribeConnectionStatus(({ status }) => {
        if (!disposed && status !== "connected") disconnectedBeforeEstablish = true;
      })
    : null;
  const releaseRenewal = subscribeWithRenewal(daemon, (lost, renewed) => {
    let established = renewed;
    const sub = subscribeScopedEvent(
      api,
      event,
      (msg) => {
        if (!disposed) onUpdate(msg);
      },
      () => {
        if (disposed) return;
        lost();
        onFailed?.();
      },
      () => {
        if (disposed) return;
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
      if (disposed) return;
      disposed = true;
      offStatus?.();
      releaseRenewal();
    },
  };
}

export function subscribeProviderSubagentsForDaemon(
  daemon: DaemonClient,
  api: RenApi,
  handler: (event: HarnessSubagentUpdate) => void,
  onTimeline: (event: HarnessSubagentTimelineEvent) => void,
  lifecycle?: HostSubscriptionLifecycle,
): { ready: Promise<unknown>; release: () => void } {
  return subscribeRenewedEvent(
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
  );
}

export function subscribeArchivedThreadsForDaemon(
  daemon: DaemonClient,
  handlers: ArchivedThreadsHandlers,
): { hostKeys: readonly string[]; release: () => void } {
  const release = subscribeWithRenewal(daemon, (lost) => {
    let disposed = false;
    let snapshotGeneration = 0;
    let byId = new Map<string, RenAgent>();
    let dirtyIds = new Set<string>();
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
    const bound = bindOwnedSub(
      daemon.observeAgents({
        filter: { archivedOnly: true },
        page: { limit: 200 },
      }),
      {
        snapshot: (snap) => {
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
          if (msg.type !== "agent_update") return;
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
        error: () => lost(),
      },
    );
    return () => {
      disposed = true;
      bound.release();
    };
  });
  return {
    hostKeys: [""],
    release,
  };
}

export function subscribeDictationEventsForDaemon(
  daemon: DaemonClient,
  handlers: DictationEventHandlers,
): () => void {
  const offPartial = daemon.on("dictation_stream_partial", (msg) =>
    handlers.onPartial?.(msg.payload),
  );
  const offError = daemon.on("dictation_stream_error", (msg) => handlers.onError?.(msg.payload));
  return () => {
    offPartial();
    offError();
  };
}

export function subscribeUsageReportChangesForDaemon(
  daemon: DaemonClient,
  api: RenApi,
  handler: (report: UsageReportEntry) => void,
  onRestored?: () => void,
): () => void {
  return subscribeRenewedEvent(
    daemon,
    api,
    "status.usage_report_changed",
    (msg) => {
      if (msg.type !== "status") return;
      const payload = readRecord(msg.payload);
      if (payload?.status !== "usage_report_changed") return;
      if (!isRecord(payload.report)) return;
      handler(payload.report as UsageReportEntry);
    },
    { onRestored },
  ).release;
}

export function subscribeBackgroundWorkForDaemon(
  daemon: DaemonClient,
  api: RenApi,
  threadId: string,
  handler: (items: RenAgentBackgroundWorkItem[]) => void,
): () => void {
  return subscribeWithRenewal(daemon, (lost) => {
    let disposed = false;
    try {
      const off = api.agents.ref(threadId).backgroundWork.subscribe(
        (items) => {
          if (!disposed) handler(items);
        },
        {
          onError: () => {
            if (!disposed) lost();
          },
        },
      );
      return () => {
        if (disposed) return;
        disposed = true;
        off();
      };
    } catch {
      lost();
      return () => {
        disposed = true;
      };
    }
  });
}
