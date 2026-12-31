import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import type { RenAgentQueueItem } from "@ren/client";
import { PROMOTE_HANDOFF_DELAY_MS, queueNotFoundError, type OptimisticStore } from "./optimistic";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { subscribeWithRenewal } from "../daemon/subscriptionRenewal";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { prefersReducedMotion } from "../platform/media";
import { haptic } from "../platform/platform";
import { canRoundTripEdit, landsAsUserMessage, sameQueue, type QueueAttachment } from "./queue";
import { createQueueIntents, type QueueExit } from "./queueRows";

type ThreadQueueClient = Pick<RoutedRenDaemonClient, "agents"> &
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
  onEdit: (threadId: string, item: RenAgentQueueItem) => void;
  onError: (threadId: string, message: string) => void;
  onEngage: (threadId: string) => void;
}

type QueueAction = "sendNow" | "edit" | "remove";

export type ThreadQueue = StoreAccessors<ReturnType<typeof createThreadQueue>>;

function reuseQueueItems(
  prev: readonly RenAgentQueueItem[],
  next: readonly RenAgentQueueItem[],
): RenAgentQueueItem[] {
  const byId = new Map(prev.map((it) => [it.id, it]));
  return next.map((it) => {
    const old = byId.get(it.id);
    return old && sameQueue([old], [it]) ? old : it;
  });
}

export function keyQueueAttachments(
  attachments: readonly QueueAttachment[] | undefined,
): { key: string; attachment: QueueAttachment }[] {
  const seen = new Map<string, number>();
  return (attachments ?? []).map((attachment, index) => {
    const base =
      attachment.type === "uploaded_file"
        ? `file:${attachment.id || attachment.path}`
        : `${attachment.type}:${index}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}:${count}`, attachment };
  });
}

export function createThreadQueue(options: ThreadQueueOptions) {
  const { threadId, optimistic } = options;
  const [serverByThread, setServerByThread] = createSignal<Record<string, RenAgentQueueItem[]>>({});
  const [serverFilled, setServerFilled] = createSignal(false);
  const [hydratedId, setHydratedId] = createSignal<string | null>(null);
  const [actions, setActions] = createSignal(new Map<string, QueueAction>());
  const intents = createQueueIntents();

  const sourceId = createMemo(() => options.upcoming?.()?.threadId ?? threadId());
  const sourceClient = createMemo(() => {
    const upcoming = options.upcoming?.();
    return upcoming ? upcoming.client : options.client();
  });
  const sourceEpoch = createMemo(() => options.upcoming?.()?.clientEpoch ?? options.clientEpoch());

  const serverItemsFor = (id: string | null) => serverByThread()[id ?? ""] ?? [];
  const pendingItemsFor = (id: string | null) => {
    const known = new Set(serverItemsFor(id).map((it) => it.id));
    return optimistic.queueFor(id).filter((it) => !known.has(it.id));
  };
  const serverItems = createMemo(() => serverItemsFor(threadId()));
  const sendingNowIds = createMemo(() => optimistic.sendingNowMaskFor(threadId()));
  const pendingItems = createMemo(() => pendingItemsFor(threadId()));
  const allItems = createMemo(() => [...serverItems(), ...pendingItems()]);
  const items = createMemo(() => {
    const masked = sendingNowIds();
    const all = allItems();
    return masked.size === 0 ? all : all.filter((it) => !masked.has(it.id));
  });
  const localFill = createMemo(
    (prev: { empty: boolean; filled: boolean } = { empty: false, filled: false }) => {
      if (hydratedId() !== threadId()) return { empty: false, filled: false };
      if (items().length === 0) return { empty: true, filled: false };
      const visibleServer = serverItems().some((it) => !sendingNowIds().has(it.id));
      return { empty: false, filled: prev.filled || (prev.empty && !visibleServer) };
    },
  );
  const animateIn = createMemo(() => serverFilled() || localFill().filled);
  const queuedSwitch = createMemo(
    () => allItems().findLast((it) => it.providerSwitch)?.providerSwitch ?? null,
  );

  createEffect(
    () => ({
      client: sourceClient(),
      epoch: sourceEpoch(),
      id: sourceId(),
    }),
    ({ client, id }) => {
      setServerFilled(false);
      setHydratedId(null);
      if (!client || !id) return undefined;

      let active = true;
      let hydrated = false;
      const onState = (state: { items: RenAgentQueueItem[] }) => {
        if (!active) return;
        untrack(() => {
          const known = serverItemsFor(id);
          const same = sameQueue(known, state.items);
          const wasMasked = optimistic.sendingNowMaskFor(id);
          const wasEmpty = [...known, ...pendingItemsFor(id)].every((it) => wasMasked.has(it.id));
          const wasHydrated = hydrated;
          hydrated = true;
          const masked = optimistic.syncQueueSnapshot(id, state.items);
          const visibleCount = state.items.filter((it) => !masked.has(it.id)).length;
          const shouldAnimate = threadId() === id && wasHydrated && wasEmpty && visibleCount > 0;
          setHydratedId(id);
          optimistic.confirmQueueIds(
            id,
            state.items.map((it) => it.id),
          );
          if (!same) {
            setServerFilled(shouldAnimate);
            setServerByThread((prev) => ({
              ...prev,
              [id]: reuseQueueItems(prev[id] ?? [], state.items),
            }));
          }
        });
      };

      const attach = (lost?: () => void) => {
        try {
          return client.agents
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
    },
  );

  const serverItem = (id: string, messageId: string): RenAgentQueueItem | null =>
    (serverByThread()[id] ?? []).find((it) => it.id === messageId) ?? null;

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
    const queue = client.agents.ref(id).queue;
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

  const sendNow = async (row: RenAgentQueueItem) => {
    const target = beginAction(row.id, "sendNow");
    if (!target) return;
    const { id, item, queue, finish } = target;
    haptic("commit");
    options.onEngage(id);
    intents.intend(item.id, "launch");
    const handoff = optimistic.startSendNow({
      threadId: id,
      item,
      serverItem: item,
      landsAsUserMessage: landsAsUserMessage(item),
      delayMs: prefersReducedMotion() ? 0 : PROMOTE_HANDOFF_DELAY_MS,
      startWorking: !options.running(),
    });
    const settle = (receipt: Parameters<typeof handoff.settle>[0]) => {
      const outcome = handoff.settle(receipt);
      if (!outcome.rolledBack) return;
      if (threadId() === id) intents.forget(item.id);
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

  const takeBack = async (
    messageId: string,
    action: QueueAction,
    exit: QueueExit,
    onWithdrawn?: (threadId: string, item: RenAgentQueueItem) => void,
  ) => {
    const target = beginAction(messageId, action);
    if (!target) return;
    const { id, queue, finish } = target;
    const fail = (message: string) => {
      if (threadId() === id) intents.forget(messageId);
      options.onError(id, message);
    };
    intents.intend(messageId, exit);
    try {
      const res = await queue.withdraw(messageId);
      if (res.withdrawn) {
        setServerByThread((prev) => ({
          ...prev,
          [id]: (prev[id] ?? []).filter((it) => it.id !== messageId),
        }));
        onWithdrawn?.(id, res.item);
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
    editItem: (item: RenAgentQueueItem) => takeBack(item.id, "edit", "withdraw", options.onEdit),
    withdraw: (messageId: string) => takeBack(messageId, "remove", "remove"),
  };
}
