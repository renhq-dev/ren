import type { StoreAccessors } from "../storeAccessors";
import { createEffect, createMemo, type Accessor } from "solid-js";
import { createKeyedSignal } from "../interaction/reactive";
import { createByteLru } from "../byteLru";
import type { ThreadBackgroundWorkItem } from "../daemon/domain";
import { resolveWaitingPeers, selectRunningHarnessSubagents, type WaitingPeer } from "./activeWork";
import { errorText } from "../errorText";
import type { HarnessSubagentInfo, RoutedRenDaemonClient } from "../daemon/daemon";
import {
  isRemoteHostKey,
  type HostId,
  type HostKeyInput,
  type HostIdInput,
} from "../daemon/hostRef";
import { i18n } from "../i18n/runtime";
import { sortHarnessSubagents } from "./harnessSubagents";
import { sortSubagents, type SidebarNode } from "../sidebar/sidebar";
import { resolveSubscriptionRows, type SubscriptionRows } from "./subscriptions";
import { buildSubagentTree, type SubagentTreeModel } from "./subagentTree";

const NO_SUBAGENTS: SidebarNode[] = [];
const NO_BACKGROUND_WORK: ThreadBackgroundWorkItem[] = [];

export interface ThreadRelations {
  subagents: Accessor<SidebarNode[]>;
  subagentTree?: Accessor<SubagentTreeModel>;
  waitingPeers: Accessor<WaitingPeer[]>;
  subscriptions: Accessor<SubscriptionRows>;
  harnessSubagents: Accessor<HarnessSubagentInfo[]>;
  runningHarnessSubagents: Accessor<HarnessSubagentInfo[]>;
}

export type ThreadActivityStore = StoreAccessors<ReturnType<typeof createThreadActivityStore>>;

interface ThreadRelationsOptions {
  threadId: Accessor<HostKeyInput | null>;
  node: Accessor<SidebarNode | null>;
  findNode: (threadId: HostKeyInput) => SidebarNode | undefined;
  primaryHostId: Accessor<HostIdInput | null>;
  harnessSubagents: Accessor<readonly HarnessSubagentInfo[]>;
  tree?: {
    nodeById: Accessor<ReadonlyMap<string, SidebarNode>>;
    harnessForThread: (threadId: HostKeyInput) => readonly HarnessSubagentInfo[];
    hostLabelFor: (hostId: HostId | null) => string | null;
  };
}

export function createThreadRelations(options: ThreadRelationsOptions): ThreadRelations {
  const subagents = createMemo(() => {
    const children = options.node()?.children;
    return children?.length ? sortSubagents(children) : NO_SUBAGENTS;
  });
  const waitingPeers = createMemo(() =>
    resolveWaitingPeers(options.node(), options.findNode, options.primaryHostId()),
  );
  const subscriptions = createMemo(() =>
    resolveSubscriptionRows(options.node(), options.findNode, options.primaryHostId()),
  );
  const harnessSubagents = createMemo(() => sortHarnessSubagents(options.harnessSubagents()));
  const runningHarnessSubagents = createMemo(() =>
    selectRunningHarnessSubagents(harnessSubagents()),
  );
  const relations = {
    subagents,
    waitingPeers,
    subscriptions,
    harnessSubagents,
    runningHarnessSubagents,
  };
  const { tree } = options;
  if (!tree) return relations;
  const subagentTree = createMemo<SubagentTreeModel>((previous) => {
    const nodeById = tree.nodeById();
    const threadId = options.threadId();
    const root = previous?.activeEntries[0];
    if (threadId && previous && !previous.hasTree && root?.kind === "thread") {
      const node = nodeById.get(threadId);
      if (
        node &&
        !node.parentId &&
        !root.node.parentId &&
        !node.children.length &&
        node.thread === root.node.thread &&
        node.location === root.node.location &&
        node.ownStatus === root.node.ownStatus &&
        !tree.harnessForThread(threadId).length
      )
        return previous;
    }
    return buildSubagentTree({
      nodeById,
      threadId,
      quietSubagentIds: subscriptions().quietSubagentIds,
      harnessForThread: tree.harnessForThread,
      hostLabelFor: tree.hostLabelFor,
    });
  });
  return { ...relations, subagentTree };
}

export function createThreadActivityStore(
  options: ThreadRelationsOptions & {
    client: Accessor<RoutedRenDaemonClient | null>;
    clientEpoch: Accessor<number>;
  },
) {
  const bgWorkCache = createByteLru<ThreadBackgroundWorkItem[]>({ maxEntries: 128 });
  const source = createMemo(() => ({
    client: options.client(),
    threadId: options.threadId(),
    epoch: options.clientEpoch(),
  }));
  const [background, setBackground] = createKeyedSignal(source, ({ client, threadId }) => {
    if (!threadId) return NO_BACKGROUND_WORK;
    const cached = bgWorkCache.get(threadId);
    const node = options.node();
    if (cached?.length && node && !node.thread.backgroundWork?.count) {
      bgWorkCache.set(threadId, NO_BACKGROUND_WORK);
      return NO_BACKGROUND_WORK;
    }
    return cached ?? (client ? undefined : NO_BACKGROUND_WORK);
  });
  const bgItems = createMemo(() => background() ?? NO_BACKGROUND_WORK);
  const bgKnown = createMemo(() => background() !== undefined);
  const [stoppingIds, setStoppingIds] = createKeyedSignal(
    source,
    (): Record<string, boolean> => ({}),
  );
  const [stopError, setStopError] = createKeyedSignal(source, (): string | null => null);

  createEffect(source, ({ client, threadId }) => {
    if (!client || !threadId) return undefined;

    let active = true;
    let unsub: (() => void) | null = null;
    try {
      unsub = client.subscribeBackgroundWork(threadId, (list) => {
        if (!active) return;
        const items = list.length ? list : NO_BACKGROUND_WORK;
        bgWorkCache.set(threadId, items);
        setBackground(items);
      });
    } catch {
      setBackground((prev) => prev ?? NO_BACKGROUND_WORK);
    }

    return () => {
      active = false;
      unsub?.();
    };
  });

  const relations = createThreadRelations(options);

  const stopWork = async (
    targetId: HostKeyInput,
    item: ThreadBackgroundWorkItem,
    stopRun?: () => Promise<unknown>,
  ) => {
    if (targetId !== options.threadId() || !item.canStop || stoppingIds()[item.id]) return;
    const client = options.client();
    const stop =
      stopRun ?? (client && (() => client.threads.ref(targetId).backgroundWork.stop(item)));
    if (!stop) {
      setStopError(
        i18n().t(
          isRemoteHostKey(targetId) ? "errors.common.hostOffline" : "errors.common.notConnected",
        ),
      );
      return;
    }
    setStopError(null);
    setStoppingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      await stop();
    } catch (err) {
      if (options.threadId() === targetId) {
        setStopError(errorText(err));
      }
    } finally {
      if (options.threadId() === targetId) {
        setStoppingIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }
    }
  };

  return {
    ...relations,
    bgItems,
    bgKnown,
    stoppingIds,
    stopWork,
    stopError,
    clearStopError: () => {
      setStopError(null);
    },
  };
}
