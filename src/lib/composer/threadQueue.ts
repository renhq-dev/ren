import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import type { ThreadQueueItem } from "../daemon/domain";
import { createKeyedSignal } from "../interaction/reactive";
import {
  EMPTY_QUEUE,
  PROMOTE_HANDOFF_DELAY_MS,
  queueNotFoundError,
  type OptimisticStore,
} from "./optimistic";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { subscribeWithRenewal } from "../daemon/subscriptionRenewal";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { prefersReducedMotion } from "../platform/media";
import { haptic } from "../platform/platform";
import { canRoundTripEdit, sameQueue, sameQueueItem } from "./queue";
import type { FileAttachmentEntry } from "./fileAttachments";
import type { QueueExit } from "./queueRows";

type ThreadQueueClient = Pick<RoutedRenDaemonClient, "threads"> &
  Partial<Pick<RoutedRenDaemonClient, "admin">>;

export interface ThreadQueueSource {
  threadId: string;
  client: ThreadQueueClient | null;
  clientEpoch: number;
}

interface ThreadQueueOptions {
  client: () => ThreadQueueClient | null;
  clientEpoch: () => number;
  connState: () => DaemonConnState;
  threadId: () => string | null;
  upcoming?: () => ThreadQueueSource | null;
  optimistic: OptimisticStore;
  running: () => boolean;
  onEdit: (threadId: string, item: ThreadQueueItem) => void;
  onError: (threadId: string, message: string) => void;
  onEngage: (threadId: string) => void;
}

type QueueAction = "sendNow" | "edit" | "remove";

export type ThreadQueue = StoreAccessors<ReturnType<typeof createThreadQueue>>;

function reuseQueueItems(
  prev: readonly ThreadQueueItem[],
  next: readonly ThreadQueueItem[],
): ThreadQueueItem[] {
  const byId = new Map(prev.map((it) => [it.id, it]));
  return next.map((it) => {
    const old = byId.get(it.id);
    return old && sameQueueItem(it, old) ? old : it;
  });
}

export function keyQueueAttachments<T extends FileAttachmentEntry>(
  attachments: readonly T[] | undefined,
): { key: string; attachment: T }[] {
  const seen = new Map<string, number>();
  return (attachments ?? []).map((attachment, index) => {
    const base =
      attachment.type === "uploaded_file"
        ? `file:${attachment.id || attachment.path}`
        : attachment.type === "upload"
          ? `upload:${attachment.id}`
          : `${attachment.type}:${index}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}:${count}`, attachment };
  });
}

export function createThreadQueue(options: ThreadQueueOptions) {
  const { threadId, optimistic } = options;
  const [serverByThread, setServerByThread] = createSignal<Record<string, ThreadQueueItem[]>>({});
  const [actions, setActions] = createSignal(new Map<string, QueueAction>());
  const intents = new Map<string, QueueExit>();

  const sourceId = createMemo(() => options.upcoming?.()?.threadId ?? threadId());
  const sourceClient = createMemo(() => {
    const upcoming = options.upcoming?.();
    return upcoming ? upcoming.client : options.client();
  });
  const sourceEpoch = createMemo(() => options.upcoming?.()?.clientEpoch ?? options.clientEpoch());

  const source = createMemo(() => ({
    client: sourceClient(),
    epoch: sourceEpoch(),
    id: sourceId(),
  }));
  const [serverFilled, setServerFilled] = createKeyedSignal(source, () => false);
  const [hydratedId, setHydratedId] = createKeyedSignal(source, (): string | null => null);

  const serverItemsFor = (id: string | null) => {
    const rows = id ? serverByThread()[id] : undefined;
    return rows?.length ? rows : EMPTY_QUEUE;
  };
  const pendingItemsFor = (id: string | null) => {
    const pending = optimistic.queueFor(id);
    if (!pending.length) return EMPTY_QUEUE;
    const server = serverItemsFor(id);
    if (!server.length) return pending;
    const known = new Set(server.map((it) => it.id));
    const rows = pending.filter((it) => !known.has(it.id));
    return rows.length ? rows : EMPTY_QUEUE;
  };
  const serverItems = createMemo(() => serverItemsFor(threadId()));
  const sendingNowIds = createMemo(() => optimistic.sendingNowMaskFor(threadId()));
  const pendingItems = createMemo(() => pendingItemsFor(threadId()));
  const allItems = createMemo(() => {
    const server = serverItems();
    const pending = pendingItems();
    if (!pending.length) return server;
    return server.length ? [...server, ...pending] : pending;
  });
  const items = createMemo(() => {
    const masked = sendingNowIds();
    const all = allItems();
    return !all.length || !masked.size ? all : all.filter((it) => !masked.has(it.id));
  });
  const localFill = createMemo<"empty" | "filled" | null>((prev) => {
    if (hydratedId() !== threadId()) return null;
    if (!items().length) return "empty";
    if (prev !== "empty") return prev ?? null;
    return serverItems().some((it) => !sendingNowIds().has(it.id)) ? null : "filled";
  });
  const animateIn = createMemo(() => serverFilled() || localFill() === "filled");
  const queuedSwitch = createMemo(
    () => allItems().findLast((it) => it.providerSwitch)?.providerSwitch ?? null,
  );

  createEffect(source, ({ client, id }) => {
    if (!client || !id) return undefined;

    let active = true;
    let hydrated = false;
    const onState = (state: { items: ThreadQueueItem[] }) => {
      if (!active) return;
      untrack(() => {
        const known = serverItemsFor(id);
        const same = sameQueue(known, state.items);
        const wasMasked = optimistic.sendingNowMaskFor(id);
        const wasEmpty =
          known.every((it) => wasMasked.has(it.id)) &&
          pendingItemsFor(id).every((it) => wasMasked.has(it.id));
        const wasHydrated = hydrated;
        hydrated = true;
        const masked = optimistic.syncQueueSnapshot(id, state.items);
        const shouldAnimate =
          threadId() === id &&
          wasHydrated &&
          wasEmpty &&
          state.items.some((item) => !masked.has(item.id));
        setHydratedId(id);
        optimistic.confirmQueueIds(
          id,
          state.items.map((it) => it.id),
        );
        if (!same) {
          setServerFilled(shouldAnimate);
          setServerByThread((prev) => ({
            ...prev,
            [id]: reuseQueueItems(prev[id] ?? EMPTY_QUEUE, state.items),
          }));
        }
      });
    };

    const attach = (lost?: () => void) => {
      try {
        return client.threads
          .ref(id)
          .queue.subscribe(onState, lost ? { onError: lost } : undefined);
      } catch {
        lost?.();
        return () => {};
      }
    };
    const statusSource = client.admin;
    const unsub =
      statusSource && typeof statusSource.subscribeConnectionStatus === "function"
        ? subscribeWithRenewal(statusSource, (lost) => attach(lost))
        : attach();

    return () => {
      active = false;
      unsub();
    };
  });

  const serverItem = (id: string, messageId: string): ThreadQueueItem | null =>
    serverItemsFor(id).find((it) => it.id === messageId) ?? null;

  const actionKey = (id: string | null, messageId: string) => [id, messageId].join("\0");
  const actionFor = (messageId: string) => actions().get(actionKey(threadId(), messageId)) ?? null;

  const beginAction = (messageId: string, action: QueueAction) => {
    const client = options.client();
    const id = threadId();
    if (
      !client ||
      !id ||
      sourceId() !== id ||
      options.connState() !== "connected" ||
      actionFor(messageId)
    )
      return null;
    const item = serverItem(id, messageId);
    if (item?.state !== "queued" || sendingNowIds().has(messageId)) return null;
    if (action === "edit" && !canRoundTripEdit(item)) return null;
    if (action === "sendNow" && items()[0] !== item) return null;
    const queue = client.threads.ref(id).queue;
    const key = actionKey(id, messageId);
    setActions((prev) => new Map(prev).set(key, action));
    const finish = () =>
      setActions((prev) => {
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    return { id, item, queue, finish };
  };

  const sendNow = async (row: ThreadQueueItem) => {
    const target = beginAction(row.id, "sendNow");
    if (!target) return;
    const { id, item, queue, finish } = target;
    haptic("commit");
    options.onEngage(id);
    intents.set(item.id, "launch");
    const handoff = optimistic.startSendNow({
      threadId: id,
      item,
      delayMs: prefersReducedMotion() ? 0 : PROMOTE_HANDOFF_DELAY_MS,
      startWorking: !options.running(),
    });
    const settle = (receipt: Parameters<typeof handoff.settle>[0]) => {
      const outcome = handoff.settle(receipt);
      if (outcome.kind !== "rolledBack") return;
      if (threadId() === id) intents.delete(item.id);
      if (outcome.error) options.onError(id, outcome.error);
    };
    try {
      const result = await queue.promote(item.id, "steer");
      settle({ kind: "result", result, serverItemState: serverItem(id, item.id)?.state ?? null });
    } catch (err) {
      settle({ kind: "error", message: errorText(err) });
    } finally {
      finish();
    }
  };

  const takeBack = async (messageId: string, action: "edit" | "remove") => {
    const target = beginAction(messageId, action);
    if (!target) return;
    const { id, queue, finish } = target;
    const fail = (message: string) => {
      if (threadId() === id) intents.delete(messageId);
      options.onError(id, message);
    };
    intents.set(messageId, action === "edit" ? "withdraw" : "remove");
    try {
      const res = await queue.withdraw(messageId);
      if (res.withdrawn) {
        setServerByThread((prev) => ({
          ...prev,
          [id]: (prev[id] ?? []).filter((it) => it.id !== messageId),
        }));
        if (action === "edit") options.onEdit(id, res.item);
      } else {
        fail(
          res.reason === "already_dispatching"
            ? t("composer.queue.alreadySending")
            : queueNotFoundError(),
        );
      }
    } catch (err) {
      fail(errorText(err));
    } finally {
      finish();
    }
  };

  return {
    items,
    queuedSwitch,
    animateIn,
    intents,
    isPending: (messageId: string) => pendingItems().some((it) => it.id === messageId),
    actionFor,
    sendNow,
    editItem: (item: ThreadQueueItem) => takeBack(item.id, "edit"),
    withdraw: (messageId: string) => takeBack(messageId, "remove"),
  };
}
