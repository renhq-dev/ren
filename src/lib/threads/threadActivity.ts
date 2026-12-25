import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import type { RenAgent, RenAgentBackgroundWorkItem, RenWorkspace } from "@ren/client";
import {
  resolveWaitingPeers,
  selectRunningHarnessSubagents,
  sortSubagents,
  type WaitingPeer,
} from "./activeWork";
import { errorText } from "../errorText";
import { crossHostLabel } from "../daemon/hostRef";
import type { HarnessSubagentInfo, RenDaemonClient } from "../daemon/daemon";
import { sortHarnessSubagents } from "./harnessSubagents";
import type { SidebarNode } from "../sidebar/sidebar";
import { resolveSubscriptionRows, type SubscriptionRows } from "./subscriptions";
import { buildSubagentTree, type SubagentTreeModel } from "./subagentTree";

export interface ThreadRelations {
  subagents: Accessor<SidebarNode[]>;
  subagentHostLabel: (threadId: string) => string | null;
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
  stopWork: (threadId: string, item: RenAgentBackgroundWorkItem) => Promise<void>;
  stopError: Accessor<string | null>;
  clearStopError: () => void;
}

interface ThreadRelationsOptions {
  threadId: Accessor<string | null>;
  node: Accessor<SidebarNode | null>;
  nodeById?: Accessor<ReadonlyMap<string, SidebarNode>>;
  threads?: Accessor<readonly RenAgent[]>;
  locations?: Accessor<readonly RenWorkspace[]>;
  findNode: (threadId: string) => SidebarNode | undefined;
  primaryHostId: Accessor<string | null>;
  hostLabelFor: (hostId: string | null) => string | null;
  harnessSubagents: Accessor<readonly HarnessSubagentInfo[]>;
  harnessSubagentsFor?: (threadId: string) => readonly HarnessSubagentInfo[];
}

export function createThreadRelations(options: ThreadRelationsOptions): ThreadRelations {
  const subagents = createMemo(() => sortSubagents(options.node()?.children ?? []));
  const subagentHostLabel = (threadId: string) =>
    crossHostLabel(threadId, options.threadId(), options.hostLabelFor);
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
  let subagentTree: Accessor<SubagentTreeModel> | undefined;
  if (options.nodeById || options.harnessSubagentsFor) {
    let fallbackNodeMap: Accessor<ReadonlyMap<string, SidebarNode>> | undefined;
    if (!options.nodeById) {
      const builtMap = createMemo(() => {
        const map = new Map<string, SidebarNode>();
        const current = options.node();
        const visit = (n: SidebarNode) => {
          map.set(n.thread.id, n);
          for (const child of n.children) visit(child);
        };
        if (current) visit(current);
        return map;
      });
      fallbackNodeMap = builtMap;
    }
    const tree = createMemo(() => {
      const id = options.threadId();
      const nodes = options.nodeById
        ? options.nodeById()
        : (fallbackNodeMap?.() ?? new Map<string, SidebarNode>());
      const currentHarness = harnessSubagents();
      const harnessFor =
        options.harnessSubagentsFor ??
        ((targetId: string) => (targetId === id ? currentHarness : []));
      return buildSubagentTree({
        nodeById: nodes,
        threadId: id,
        threads: options.threads?.(),
        locations: options.locations?.(),
        primaryHostId: options.primaryHostId(),
        quietSubagentIds: subscriptions().quietSubagentIds,
        harnessForThread: harnessFor,
        hostLabelFor: options.hostLabelFor,
      });
    });
    subagentTree = tree;
  }
  return {
    subagents,
    subagentHostLabel,
    ...(subagentTree ? { subagentTree } : {}),
    waitingPeers,
    subscriptions,
    harnessSubagents,
    runningHarnessSubagents,
  };
}

export function createThreadActivityStore(
  options: ThreadRelationsOptions & {
    client: Accessor<RenDaemonClient | null>;
    clientEpoch: Accessor<number>;
  },
): ThreadActivityStore {
  const bgWorkCache = new Map<string, RenAgentBackgroundWorkItem[]>();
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

  const stopWork = async (targetId: string, item: RenAgentBackgroundWorkItem) => {
    const client = options.client();
    if (!client || targetId !== options.threadId() || !item.canStop || stoppingIds()[item.id])
      return;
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

export function createArchivedThreadsStore(options: {
  client: Accessor<RenDaemonClient | null>;
  clientEpoch: Accessor<number>;
}): Accessor<readonly RenAgent[]> {
  const [byHost, setByHost] = createSignal<ReadonlyMap<string, ReadonlyMap<string, RenAgent>>>(
    new Map(),
  );

  createEffect(() => {
    void options.clientEpoch();
    const client = options.client();
    if (!client) {
      setByHost(new Map());
      return;
    }

    const sub = client.subscribeArchivedThreads({
      onSnapshot: (hostKey, threads) => {
        const hostMap = new Map<string, RenAgent>();
        for (const thread of threads) {
          if (thread.archivedAt) hostMap.set(thread.id, thread);
        }
        setByHost((prev) => {
          const next = new Map(prev);
          next.set(hostKey, hostMap);
          return next;
        });
      },
      onUpsert: (hostKey, thread) => {
        if (!thread.archivedAt) return;
        setByHost((prev) => {
          const next = new Map(prev);
          const hostMap = new Map(prev.get(hostKey));
          hostMap.set(thread.id, thread);
          next.set(hostKey, hostMap);
          return next;
        });
      },
      onRemove: (hostKey, threadId) => {
        setByHost((prev) => {
          const existing = prev.get(hostKey);
          if (!existing?.has(threadId)) return prev;
          const next = new Map(prev);
          const hostMap = new Map(existing);
          hostMap.delete(threadId);
          next.set(hostKey, hostMap);
          return next;
        });
      },
    });

    const allowedHosts = new Set(sub.hostKeys);
    setByHost((prev) => {
      let pruned = false;
      for (const key of prev.keys()) {
        if (!allowedHosts.has(key)) {
          pruned = true;
          break;
        }
      }
      if (!pruned) return prev;
      const next = new Map<string, ReadonlyMap<string, RenAgent>>();
      for (const [key, value] of prev) {
        if (allowedHosts.has(key)) next.set(key, value);
      }
      return next;
    });

    onCleanup(() => {
      sub.release();
    });
  });

  return createMemo(() => {
    const out: RenAgent[] = [];
    for (const hostMap of byHost().values()) {
      for (const thread of hostMap.values()) out.push(thread);
    }
    return out;
  });
}
