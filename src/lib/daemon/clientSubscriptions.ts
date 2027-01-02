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
type EventApi = Pick<RenApi, "observeEvents">;

type EventReadyState =
  | { kind: "pending" }
  | { kind: "fulfilled"; value: unknown }
  | { kind: "rejected"; reason: unknown };

interface EventListener {
  event: EventSubscriptionName;
  onUpdate: EventMessageHandler;
  onError: (() => void) | undefined;
  onSnapshot: (() => void) | undefined;
  disposed: boolean;
  notifiedInitialSnapshot: boolean;
  readySettled: boolean;
  resolveReady: (value: unknown) => void;
  rejectReady: (reason: unknown) => void;
  group: EventGroup | null;
}

interface EventGroup {
  events: Set<EventSubscriptionName>;
  listeners: Set<EventListener>;
  sub: ReturnType<RenApi["observeEvents"]> | null;
  off: (() => void) | null;
  established: boolean;
  failed: boolean;
  disposed: boolean;
  readyState: EventReadyState;
}

function eventNameForMessage(msg: Parameters<EventMessageHandler>[0]): string | null {
  if (msg.type === "status") {
    if (!isRecord(msg.payload) || typeof msg.payload.status !== "string") return null;
    return `status.${msg.payload.status}`;
  }
  return msg.type;
}

function settleListenerReady(listener: EventListener, state: EventReadyState): void {
  if (listener.readySettled || state.kind === "pending") return;
  listener.readySettled = true;
  if (state.kind === "fulfilled") listener.resolveReady(state.value);
  else listener.rejectReady(state.reason);
}

function createEventMux(api: EventApi) {
  const listenersByEvent = new Map<EventSubscriptionName, Set<EventListener>>();
  const groupByEvent = new Map<EventSubscriptionName, EventGroup>();
  const groups = new Set<EventGroup>();
  const pendingAdd = new Set<EventSubscriptionName>();
  let flushScheduled = false;
  let flushDeferred: PromiseWithResolvers<void> | null = null;

  const releaseGroup = (group: EventGroup) => {
    if (group.disposed) return;
    group.disposed = true;
    groups.delete(group);
    for (const ev of group.events) {
      if (groupByEvent.get(ev) === group) groupByEvent.delete(ev);
    }
    const off = group.off;
    group.off = null;
    off?.();
    const sub = group.sub;
    group.sub = null;
    if (sub) void sub.release().catch(() => {});
  };

  const openGroup = (events: EventSubscriptionName[]) => {
    const group: EventGroup = {
      events: new Set(events),
      listeners: new Set(),
      sub: null,
      off: null,
      established: false,
      failed: false,
      disposed: false,
      readyState: { kind: "pending" },
    };
    for (const ev of events) {
      groupByEvent.set(ev, group);
      for (const listener of listenersByEvent.get(ev) ?? []) {
        if (!listener.disposed) {
          listener.group = group;
          group.listeners.add(listener);
        }
      }
    }
    if (group.listeners.size === 0) {
      for (const ev of events) {
        if (groupByEvent.get(ev) === group) groupByEvent.delete(ev);
      }
      return;
    }
    groups.add(group);
    let sub: ReturnType<RenApi["observeEvents"]>;
    try {
      sub = api.observeEvents(events);
    } catch (reason) {
      group.failed = true;
      groups.delete(group);
      for (const ev of group.events) {
        if (groupByEvent.get(ev) === group) groupByEvent.delete(ev);
      }
      group.readyState = { kind: "rejected", reason };
      for (const listener of Array.from(group.listeners)) {
        settleListenerReady(listener, group.readyState);
        if (!listener.disposed && listener.group === group) listener.onError?.();
      }
      return;
    }
    group.sub = sub;
    void Promise.resolve(sub.ready).then(
      (value) => {
        group.readyState = { kind: "fulfilled", value };
        for (const listener of group.listeners) {
          settleListenerReady(listener, group.readyState);
        }
      },
      (reason: unknown) => {
        group.readyState = { kind: "rejected", reason };
        for (const listener of group.listeners) {
          settleListenerReady(listener, group.readyState);
        }
      },
    );
    const off = sub.subscribe({
      snapshot: () => {
        if (group.disposed || group.failed) return;
        const wasEstablished = group.established;
        group.established = true;
        for (const listener of Array.from(group.listeners)) {
          if (listener.disposed || listener.group !== group) continue;
          if (!wasEstablished && listener.notifiedInitialSnapshot) continue;
          listener.notifiedInitialSnapshot = true;
          listener.onSnapshot?.();
        }
      },
      update: (msg) => {
        if (group.disposed || group.failed) return;
        const name = eventNameForMessage(msg);
        if (!name) return;
        for (const listener of Array.from(group.listeners)) {
          if (listener.disposed || listener.group !== group || listener.event !== name) continue;
          listener.onUpdate(msg);
        }
      },
      error: () => {
        if (group.disposed || group.failed) return;
        group.failed = true;
        const listeners = [...group.listeners];
        releaseGroup(group);
        for (const listener of listeners) {
          if (listener.disposed || listener.group !== group) continue;
          listener.onError?.();
        }
      },
    });
    if (group.disposed) {
      off();
      return;
    }
    group.off = off;
    if (group.listeners.size === 0) {
      releaseGroup(group);
    }
  };

  const flush = () => {
    flushScheduled = false;
    const deferred = flushDeferred;
    flushDeferred = null;

    const toRelease: EventGroup[] = [];
    for (const group of Array.from(groups)) {
      if (group.disposed || group.failed) continue;
      let hasUnused = false;
      const stillNeeded: EventSubscriptionName[] = [];
      for (const ev of group.events) {
        if ((listenersByEvent.get(ev)?.size ?? 0) > 0) stillNeeded.push(ev);
        else hasUnused = true;
      }
      if (!hasUnused) continue;
      groups.delete(group);
      for (const ev of group.events) {
        if (groupByEvent.get(ev) === group) groupByEvent.delete(ev);
      }
      for (const ev of stillNeeded) pendingAdd.add(ev);
      toRelease.push(group);
    }

    const added = [...pendingAdd]
      .filter((ev) => (listenersByEvent.get(ev)?.size ?? 0) > 0 && !groupByEvent.has(ev))
      .sort();
    pendingAdd.clear();

    if (added.length > 0) openGroup(added);
    for (const group of toRelease) releaseGroup(group);

    deferred?.resolve();
  };

  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    flushDeferred = Promise.withResolvers<void>();
    queueMicrotask(() => queueMicrotask(flush));
  };

  const subscribe = (
    event: EventSubscriptionName,
    onUpdate: EventMessageHandler,
    onError?: () => void,
    onSnapshot?: () => void,
  ): { ready: Promise<unknown>; release: () => void } => {
    const readyDeferred = Promise.withResolvers<unknown>();
    void readyDeferred.promise.catch(() => {});
    const listener: EventListener = {
      event,
      onUpdate,
      onError,
      onSnapshot,
      disposed: false,
      notifiedInitialSnapshot: false,
      readySettled: false,
      resolveReady: readyDeferred.resolve,
      rejectReady: readyDeferred.reject,
      group: null,
    };
    let set = listenersByEvent.get(event);
    if (!set) {
      set = new Set();
      listenersByEvent.set(event, set);
    }
    set.add(listener);

    const existingGroup = groupByEvent.get(event);
    if (existingGroup && !existingGroup.disposed && !existingGroup.failed) {
      listener.group = existingGroup;
      existingGroup.listeners.add(listener);
      settleListenerReady(listener, existingGroup.readyState);
      if (existingGroup.established) {
        queueMicrotask(() => {
          if (
            listener.disposed ||
            listener.group !== existingGroup ||
            listener.notifiedInitialSnapshot
          ) {
            return;
          }
          listener.notifiedInitialSnapshot = true;
          listener.onSnapshot?.();
        });
      }
    } else {
      pendingAdd.add(event);
      scheduleFlush();
    }

    return {
      ready: readyDeferred.promise,
      release: () => {
        if (listener.disposed) return;
        listener.disposed = true;
        const current = listenersByEvent.get(event);
        current?.delete(listener);
        if (current?.size === 0) {
          listenersByEvent.delete(event);
          pendingAdd.delete(event);
        }
        const group = listener.group;
        listener.group = null;
        if (group) {
          group.listeners.delete(listener);
          if (group.failed) {
            if (group.listeners.size === 0) releaseGroup(group);
          } else if (!group.disposed && (listenersByEvent.get(event)?.size ?? 0) === 0) {
            scheduleFlush();
          }
        } else if (!listener.readySettled) {
          listener.readySettled = true;
          listener.resolveReady(undefined);
        }
      },
    };
  };

  return {
    subscribe,
    flushPromise: () => flushDeferred?.promise,
  };
}

const eventMuxes = new WeakMap<EventApi, ReturnType<typeof createEventMux>>();

function getEventMux(api: EventApi) {
  let mux = eventMuxes.get(api);
  if (!mux) {
    mux = createEventMux(api);
    eventMuxes.set(api, mux);
  }
  return mux;
}

export function waitForEventFlush(api: EventApi): Promise<void> | undefined {
  return eventMuxes.get(api)?.flushPromise();
}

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
  return getEventMux(api).subscribe(event, onUpdate, onError, onSnapshot);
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
