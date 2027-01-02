import type {
  OwnedSubscription,
  RenAgentBackgroundWorkItem,
  RenApi,
  SubscriptionObserver,
} from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import type {
  ProviderSubagentDescriptorPayload,
  SessionOutboundMessage,
  UsageReportChangedStatusPayload,
} from "@ren/protocol/messages";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { isRecord } from "@ren/protocol/ren/records";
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

export type HarnessSubagentStatus = ProviderSubagentDescriptorPayload["status"];

export interface HarnessSubagentInfo extends Pick<
  ProviderSubagentDescriptorPayload,
  "id" | "status" | "createdAt"
> {
  harnessId: string;
  model: string | null;
  title: string;
  subtitle: string | null;
  cwd: string | null;
  toolCallId?: string | null;
}

type SubagentUpdate = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.update" }
>["payload"];
type SubagentTimeline = Extract<SubagentUpdate, { kind: "timeline" }>;
interface HarnessSubagentRef {
  parentThreadId: string;
  subagentId: string;
}

export type HarnessSubagentRow = Pick<SubagentTimeline, "item" | "timestamp" | "epoch" | "seq"> & {
  seqStart: NonNullable<SubagentTimeline["seqStart"]>;
};

export interface HarnessSubagentTimelineEvent extends HarnessSubagentRef {
  row?: HarnessSubagentRow;
}

export type HarnessSubagentUpdate =
  | { kind: "upsert"; parentThreadId: string; subagent: HarnessSubagentInfo }
  | { kind: "remove"; parentThreadId: string; subagentId: string };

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
  onRestored: (hostId: HostIdInput | null) => void;
  onFailed: (hostId: HostIdInput | null) => void;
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
  raw: Pick<
    ProviderSubagentDescriptorPayload,
    "id" | "model" | "title" | "description" | "subtitle" | "status" | "cwd" | "createdAt"
  > & {
    provider?: string | undefined;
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
    harnessId: raw.provider ?? "",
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
    return { ...base, title: translator.t("locations.host.subagentFallback") };
  }
  return {
    ...base,
    get title() {
      return i18n().t("locations.host.subagentFallback");
    },
  };
}

export function subscribeScopedEvent(
  api: Pick<RenApi, "observeEvents">,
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
  daemon: Pick<DaemonClient, "subscribeConnectionStatus" | "isConnected">,
  api: Pick<RenApi, "observeEvents">,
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

export function subscribeHarnessSubagentsForDaemon(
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
          parentThreadId: payload.subagent.parentAgentId,
          subagent: toHarnessSubagentInfo(payload.subagent),
        });
      } else if (payload.kind === "remove") {
        handler({
          kind: "remove",
          parentThreadId: payload.parentAgentId,
          subagentId: payload.subagentId,
        });
      } else {
        const { parentAgentId, subagentId, item, timestamp, epoch, seqStart, seq } = payload;
        onTimeline({
          parentThreadId: parentAgentId,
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

function isUsageReportChange(payload: unknown): payload is UsageReportChangedStatusPayload {
  return isRecord(payload) && payload.status === "usage_report_changed" && isRecord(payload.report);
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
      if (msg.type === "status" && isUsageReportChange(msg.payload)) handler(msg.payload.report);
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
