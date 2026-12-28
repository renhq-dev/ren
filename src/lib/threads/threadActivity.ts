import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { createByteLru } from "../byteLru";
import type { RenAgentBackgroundWorkItem } from "@ren/client";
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

export interface ThreadRelations {
  subagents: Accessor<SidebarNode[]>;
  subagentTree?: Accessor<SubagentTreeModel>;
  waitingPeers: Accessor<WaitingPeer[]>;
  subscriptions: Accessor<SubscriptionRows>;
  harnessSubagents: Accessor<HarnessSubagentInfo[]>;
  runningHarnessSubagents: Accessor<HarnessSubagentInfo[]>;
}

export interface ThreadActivityStore extends ThreadRelations {
  bgItems: Accessor<RenAgentBackgroundWorkItem[]>;
  bgKnown: Accessor<boolean>;
  stoppingIds: Accessor<Record<string, boolean>>;
  stopWork: (threadId: HostKeyInput, item: RenAgentBackgroundWorkItem) => Promise<void>;
  stopError: Accessor<string | null>;
  clearStopError: () => void;
}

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
  const subagents = createMemo(() => sortSubagents(options.node()?.children ?? []));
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
  const subagentTree = createMemo(() =>
    buildSubagentTree({
      nodeById: tree.nodeById(),
      threadId: options.threadId(),
      quietSubagentIds: subscriptions().quietSubagentIds,
      harnessForThread: tree.harnessForThread,
      hostLabelFor: tree.hostLabelFor,
    }),
  );
  return { ...relations, subagentTree };
}

export function createThreadActivityStore(
  options: ThreadRelationsOptions & {
    client: Accessor<RoutedRenDaemonClient | null>;
    clientEpoch: Accessor<number>;
  },
): ThreadActivityStore {
  const bgWorkCache = createByteLru<RenAgentBackgroundWorkItem[]>({ maxEntries: 128 });
  const [bgItems, setBgItems] = createSignal<RenAgentBackgroundWorkItem[]>([]);
  const [bgKnownId, setBgKnownId] = createSignal<string | null>(null);
  const [stoppingIds, setStoppingIds] = createSignal<Record<string, boolean>>({});
  const [stopError, setStopError] = createSignal<string | null>(null);

  createEffect(() => {
    const client = options.client();
    void options.clientEpoch();
    const threadId = options.threadId();
    const node = untrack(options.node);
    let cached = threadId ? bgWorkCache.get(threadId) : undefined;
    if (threadId && cached?.length && node && !node.thread.backgroundWork?.count) {
      cached = [];
      bgWorkCache.set(threadId, cached);
    }
    batch(() => {
      setBgItems(cached ?? []);
      setBgKnownId(cached || !client ? threadId : null);
      setStoppingIds({});
      setStopError(null);
    });
    if (!client || !threadId) return;

    let active = true;
    let unsub: (() => void) | null = null;
    try {
      unsub = client.subscribeBackgroundWork(threadId, (list) => {
        if (!active) return;
        bgWorkCache.set(threadId, list);
        batch(() => {
          setBgItems(list);
          setBgKnownId(threadId);
        });
      });
    } catch {
      setBgKnownId(threadId);
    }

    onCleanup(() => {
      active = false;
      unsub?.();
    });
  });

  const relations = createThreadRelations(options);

  const stopWork = async (targetId: HostKeyInput, item: RenAgentBackgroundWorkItem) => {
    if (targetId !== options.threadId() || !item.canStop || stoppingIds()[item.id]) return;
    const client = options.client();
    if (!client) {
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
      await client.agents.ref(targetId).backgroundWork.stop(item);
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
    bgKnown: () => bgKnownId() === options.threadId(),
    stoppingIds,
    stopWork,
    stopError,
    clearStopError: () => setStopError(null),
  };
}
