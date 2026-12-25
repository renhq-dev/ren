import type { RenAgent } from "@ren/client";
import { parseHostKey, toHostKey } from "../daemon/hostRef";
import type { SidebarNode } from "../sidebar/sidebar";
import { threadDisplayName } from "../daemon/threads";

export type SubscribingThread = Pick<RenAgent, "id" | "title" | "subscribedTo">;

export interface WakeTarget {
  threadId: string;
  name: string;
}

export interface WakePill {
  label: string;
  tooltip: string;
}

export interface SubscriptionRows {
  peers: SidebarNode[];
  quietSubagentIds: ReadonlySet<string>;
}

const NO_ROWS: SubscriptionRows = { peers: [], quietSubagentIds: new Set() };

function subscribedThreadKeys(
  thread: SubscribingThread,
  primaryHostId: string | null,
): string[] | null {
  if (!thread.subscribedTo) return null;
  const ownHostId = parseHostKey(thread.id).hostId;
  return thread.subscribedTo.map(({ agentId, serverId }) =>
    toHostKey(serverId ?? ownHostId, agentId, primaryHostId),
  );
}

export function resolveWakeTargets(
  threadId: string,
  threads: readonly SubscribingThread[],
  primaryHostId: string | null,
): WakeTarget[] {
  const targets: WakeTarget[] = [];
  for (const thread of threads) {
    if (thread.id === threadId) continue;
    if (!subscribedThreadKeys(thread, primaryHostId)?.includes(threadId)) continue;
    targets.push({ threadId: thread.id, name: threadDisplayName(thread) });
  }
  return targets.sort(
    (a, b) => a.name.localeCompare(b.name) || a.threadId.localeCompare(b.threadId),
  );
}

export function describeWakePill(targets: readonly WakeTarget[]): WakePill | null {
  if (targets.length === 0) return null;
  const single = targets.length === 1 ? (targets[0]?.name ?? null) : null;
  const who = single ?? `${targets.length} threads`;
  return {
    label: `Wakes ${who}`,
    tooltip: single
      ? `When this finishes, ${single} gets the reply and starts a new turn`
      : `When this finishes, ${who} get the reply and start a new turn`,
  };
}

export function resolveSubscriptionRows(
  node: SidebarNode | null,
  findNode: (threadId: string) => SidebarNode | undefined,
  primaryHostId: string | null,
): SubscriptionRows {
  if (!node) return NO_ROWS;
  const keys = subscribedThreadKeys(node.thread, primaryHostId);
  if (!keys) return NO_ROWS;
  const subscribed = new Set(keys);
  const subagentIds = new Set(node.children.map((subagent) => subagent.thread.id));
  const peers: SidebarNode[] = [];
  for (const key of subscribed) {
    if (subagentIds.has(key)) continue;
    const peer = findNode(key);
    if (peer) peers.push(peer);
  }
  const quietSubagentIds = new Set([...subagentIds].filter((id) => !subscribed.has(id)));
  return { peers, quietSubagentIds };
}
