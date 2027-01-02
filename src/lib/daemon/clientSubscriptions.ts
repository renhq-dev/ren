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
  onEstablished?: (() => void) | undefined;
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
type DaemonStatusSource = Pick<DaemonClient, "subscribeConnectionStatus" | "isConnected">;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createReleasedError(): Error {
  if (typeof DOMException === "function") {
    return new DOMException("", "AbortError");
  }
  const error = new Error();
  error.name = "AbortError";
  return error;
}

function createDeferred<T>(): Deferred<T> {
  let resolve: (value: T | PromiseLike<T>) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type EventReadyState =
  | { kind: "pending" }
  | { kind: "fulfilled"; result: unknown }
  | { kind: "rejected"; cause: unknown };

interface EventListener {
  event: EventSubscriptionName;
  onUpdate: EventMessageHandler;
  onError: (() => void) | undefined;
  onSnapshot: (() => void) | undefined;
  disposed: boolean;
  notifiedInitialSnapshot: boolean;
  needsRestore: boolean;
  readySettled: boolean;
  resolveReady: (value: unknown) => void;
  rejectReady: (reason: unknown) => void;
  group: EventGroup | null;
  handingOffFrom: EventGroup | null;
}

interface EventGroup {
  events: Set<EventSubscriptionName>;
  listeners: Set<EventListener>;
  retiringGroups: EventGroup[];
  sub: ReturnType<RenApi["observeEvents"]> | null;
  off: (() => void) | null;
  established: boolean;
  acceptedSnapshot: { result: unknown } | null;
  retiring: boolean;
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
  if (state.kind === "fulfilled") listener.resolveReady(state.result);
  else listener.rejectReady(state.cause);
}

function createEventMux(api: EventApi) {
  const listenersByEvent = new Map<EventSubscriptionName, Set<EventListener>>();
  const groupByEvent = new Map<EventSubscriptionName, EventGroup>();
  const groups = new Set<EventGroup>();
  const pendingAdd = new Set<EventSubscriptionName>();
  const daemonWatchers = new Map<DaemonStatusSource, { count: number; off: () => void }>();
  let flushScheduled = false;
  let flushDeferred: Deferred<void> | null = null;

  const markEstablishedForRestore = () => {
    for (const set of listenersByEvent.values()) {
      for (const listener of set) {
        if (!listener.disposed && listener.notifiedInitialSnapshot) {
          listener.needsRestore = true;
        }
      }
    }
  };

  const retainDaemon = (daemon: DaemonStatusSource) => {
    const existing = daemonWatchers.get(daemon);
    if (existing) {
      existing.count += 1;
    } else {
      const off = daemon.subscribeConnectionStatus(({ status }) => {
        if (status !== "connected") markEstablishedForRestore();
      });
      daemonWatchers.set(daemon, { count: 1, off });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const entry = daemonWatchers.get(daemon);
      if (!entry) return;
      entry.count -= 1;
      if (entry.count === 0) {
        daemonWatchers.delete(daemon);
        entry.off();
      }
    };
  };

  const releaseGroup = (group: EventGroup) => {
    if (group.disposed) return;
    group.disposed = true;
    groups.delete(group);
    for (const ev of group.events) {
      if (groupByEvent.get(ev) === group) groupByEvent.delete(ev);
    }
    for (const listener of group.listeners) {
      if (listener.handingOffFrom === group) listener.handingOffFrom = null;
    }
    const retiring = group.retiringGroups;
    group.retiringGroups = [];
    for (const old of retiring) releaseGroup(old);
    const off = group.off;
    group.off = null;
    off?.();
    const sub = group.sub;
    group.sub = null;
    if (sub) void sub.release().catch(() => {});
  };

  const finishHandoff = (group: EventGroup) => {
    if (group.retiringGroups.length === 0) return;
    const retiring = group.retiringGroups;
    group.retiringGroups = [];
    for (const old of retiring) {
      for (const listener of old.listeners) {
        if (listener.handingOffFrom === old) listener.handingOffFrom = null;
      }
      releaseGroup(old);
    }
  };

  const openGroup = (events: EventSubscriptionName[], retiringGroups: EventGroup[] = []) => {
    const group: EventGroup = {
      events: new Set(events),
      listeners: new Set(),
      retiringGroups: [...retiringGroups],
      sub: null,
      off: null,
      established: false,
      acceptedSnapshot: null,
      retiring: false,
      failed: false,
      disposed: false,
      readyState: { kind: "pending" },
    };
    for (const ev of events) {
      groupByEvent.set(ev, group);
      for (const listener of listenersByEvent.get(ev) ?? []) {
        if (!listener.disposed) {
          const previous = listener.group;
          if (
            !listener.handingOffFrom &&
            previous &&
            previous !== group &&
            !previous.disposed &&
            !previous.failed
          ) {
            listener.handingOffFrom = previous;
          }
          listener.group = group;
          group.listeners.add(listener);
        }
      }
    }
    if (group.listeners.size === 0) {
      for (const ev of events) {
        if (groupByEvent.get(ev) === group) groupByEvent.delete(ev);
      }
      for (const old of group.retiringGroups) releaseGroup(old);
      group.retiringGroups = [];
      return;
    }
    groups.add(group);
    let sub: ReturnType<RenApi["observeEvents"]>;
    try {
      sub = api.observeEvents(events);
    } catch (cause) {
      group.failed = true;
      const listeners = Array.from(group.listeners);
      releaseGroup(group);
      group.readyState = { kind: "rejected", cause };
      for (const listener of listeners) {
        if (listener.group === group) settleListenerReady(listener, group.readyState);
        if (!listener.disposed && listener.group === group) listener.onError?.();
      }
      return;
    }
    group.sub = sub;
    void Promise.resolve(sub.ready).then(
      (result) => {
        group.readyState = { kind: "fulfilled", result };
        for (const listener of group.listeners) {
          if (listener.disposed) continue;
          if (listener.group === group || listener.handingOffFrom === group) {
            settleListenerReady(listener, group.readyState);
          }
        }
      },
      (cause: unknown) => {
        group.readyState = { kind: "rejected", cause };
        for (const listener of group.listeners) {
          if (listener.disposed || listener.group !== group) continue;
          settleListenerReady(listener, group.readyState);
        }
      },
    );
    const off = sub.subscribe({
      snapshot: (snap) => {
        if (group.disposed || group.failed) return;
        const wasEstablished = group.established;
        group.established = true;
        group.acceptedSnapshot = { result: snap };
        if (group.retiring) {
          for (const listener of Array.from(group.listeners)) {
            if (listener.disposed || listener.handingOffFrom !== group) continue;
            if (!listener.notifiedInitialSnapshot || wasEstablished || listener.needsRestore) {
              listener.notifiedInitialSnapshot = true;
              listener.needsRestore = false;
              listener.onSnapshot?.();
            }
            settleListenerReady(listener, { kind: "fulfilled", result: snap });
          }
          return;
        }
        finishHandoff(group);
        for (const listener of Array.from(group.listeners)) {
          if (listener.disposed || listener.group !== group) continue;
          if (!wasEstablished && listener.notifiedInitialSnapshot && !listener.needsRestore) {
            continue;
          }
          listener.notifiedInitialSnapshot = true;
          listener.needsRestore = false;
          listener.onSnapshot?.();
        }
      },
      update: (msg) => {
        if (group.disposed || group.failed) return;
        const name = eventNameForMessage(msg);
        if (!name) return;
        for (const listener of Array.from(group.listeners)) {
          if (
            listener.disposed ||
            (listener.group !== group && listener.handingOffFrom !== group) ||
            listener.event !== name
          ) {
            continue;
          }
          listener.onUpdate(msg);
        }
      },
      error: () => {
        if (group.disposed || group.failed) return;
        group.failed = true;
        const listeners = Array.from(group.listeners);
        if (group.retiring) {
          releaseGroup(group);
          for (const listener of listeners) {
            if (listener.disposed || listener.group === null) continue;
            listener.notifiedInitialSnapshot = false;
          }
          return;
        }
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

    const immediateRelease: EventGroup[] = [];
    const retiringGroups: EventGroup[] = [];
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
      if (stillNeeded.length === 0) {
        immediateRelease.push(group);
        continue;
      }
      for (const ev of stillNeeded) pendingAdd.add(ev);
      const anyDisconnected = Array.from(daemonWatchers.keys()).some((d) => !d.isConnected);
      if (anyDisconnected) {
        for (const listener of group.listeners) {
          if (!listener.disposed && listener.notifiedInitialSnapshot) {
            listener.needsRestore = true;
          }
        }
      }
      if (!group.established && group.retiringGroups.length > 0) {
        retiringGroups.push(...group.retiringGroups);
        group.retiringGroups = [];
        immediateRelease.push(group);
      } else {
        group.retiring = true;
        retiringGroups.push(group);
      }
    }

    const added = [...pendingAdd]
      .filter((ev) => (listenersByEvent.get(ev)?.size ?? 0) > 0 && !groupByEvent.has(ev))
      .sort();
    pendingAdd.clear();

    if (added.length > 0) {
      openGroup(added, retiringGroups);
    } else {
      for (const group of retiringGroups) releaseGroup(group);
    }
    for (const group of immediateRelease) releaseGroup(group);

    deferred?.resolve();
  };

  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    flushDeferred = createDeferred<void>();
    queueMicrotask(() => queueMicrotask(flush));
  };

  const subscribe = (
    event: EventSubscriptionName,
    onUpdate: EventMessageHandler,
    onError?: () => void,
    onSnapshot?: () => void,
  ): { ready: Promise<unknown>; release: () => void } => {
    const readyDeferred = createDeferred<unknown>();
    void readyDeferred.promise.catch(() => {});
    const listener: EventListener = {
      event,
      onUpdate,
      onError,
      onSnapshot,
      disposed: false,
      notifiedInitialSnapshot: false,
      needsRestore: false,
      readySettled: false,
      resolveReady: readyDeferred.resolve,
      rejectReady: readyDeferred.reject,
      group: null,
      handingOffFrom: null,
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
        const owner = listener.group;
        const handingOffFrom = listener.handingOffFrom;
        listener.group = null;
        listener.handingOffFrom = null;
        if (!listener.readySettled) {
          if (owner?.readyState.kind === "fulfilled" || owner?.readyState.kind === "rejected") {
            settleListenerReady(listener, owner.readyState);
          } else if (owner?.acceptedSnapshot) {
            settleListenerReady(listener, {
              kind: "fulfilled",
              result: owner.acceptedSnapshot.result,
            });
          } else if (handingOffFrom?.readyState.kind === "fulfilled") {
            settleListenerReady(listener, handingOffFrom.readyState);
          } else if (handingOffFrom?.acceptedSnapshot) {
            settleListenerReady(listener, {
              kind: "fulfilled",
              result: handingOffFrom.acceptedSnapshot.result,
            });
          } else {
            listener.readySettled = true;
            listener.rejectReady(createReleasedError());
          }
        }
        if (handingOffFrom) {
          handingOffFrom.listeners.delete(listener);
          if (handingOffFrom.listeners.size === 0) releaseGroup(handingOffFrom);
        }
        if (owner) {
          owner.listeners.delete(listener);
          if (owner.failed) {
            if (owner.listeners.size === 0) releaseGroup(owner);
          } else if (!owner.disposed && (listenersByEvent.get(event)?.size ?? 0) === 0) {
            scheduleFlush();
          }
        }
      },
    };
  };

  return {
    subscribe,
    retainDaemon,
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
  { onEstablished, onRestored, onFailed, restoreOnInitialConnect = false }: SubscriptionLifecycle,
): { ready: Promise<unknown>; release: () => void } {
  let disposed = false;
  let ready: Promise<unknown> = Promise.resolve();
  let disconnectedBeforeEstablish = restoreOnInitialConnect && !daemon.isConnected;
  const releaseDaemonWatch = getEventMux(api).retainDaemon(daemon);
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
        const shouldRestore = established || disconnectedBeforeEstablish;
        established = true;
        disconnectedBeforeEstablish = false;
        onEstablished?.();
        if (shouldRestore) onRestored?.();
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
      releaseDaemonWatch();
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
