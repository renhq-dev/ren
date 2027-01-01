import type { RenAgent } from "@ren/client";
import {
  crossHostLabel,
  parseHostKey,
  toHostKey,
  asHostKey,
  type HostId,
  type HostIdInput,
  type HostKey,
  type HostKeyInput,
} from "../daemon/hostRef";
import type { SidebarNode } from "../sidebar/sidebar";
import { threadDisplayName } from "../daemon/threads";
import { i18n } from "../i18n/runtime";

export type SubscribingThread = Pick<RenAgent, "id" | "title" | "subscribedTo">;

export interface WakeTarget {
  threadId: HostKey;
  name: string;
}

export interface WakePill {
  label: string;
  tooltip: string;
}

export interface SubscriptionRows {
  peers: SidebarNode[];
  quietSubagentIds: ReadonlySet<HostKey>;
}

const NO_ROWS: SubscriptionRows = { peers: [], quietSubagentIds: new Set() };

function subscribedThreadKeys(
  thread: SubscribingThread,
  primaryHostId: HostIdInput | null,
): HostKey[] | null {
  if (!thread.subscribedTo) return null;
  const ownHostId = parseHostKey(thread.id).hostId;
  return thread.subscribedTo.flatMap(({ agentId, serverId }) =>
    serverId && !primaryHostId ? [] : [toHostKey(serverId ?? ownHostId, agentId, primaryHostId)],
  );
}

export function resolveWakeTargets(
  threadId: HostKeyInput,
  threads: readonly SubscribingThread[],
  primaryHostId: HostIdInput | null,
): WakeTarget[] {
  const targets: WakeTarget[] = [];
  const key = asHostKey(threadId);
  for (const thread of threads) {
    if (thread.id === threadId) continue;
    if (!subscribedThreadKeys(thread, primaryHostId)?.includes(key)) continue;
    targets.push({ threadId: asHostKey(thread.id), name: threadDisplayName(thread) });
  }
  return targets.sort(
    (a, b) => a.name.localeCompare(b.name) || a.threadId.localeCompare(b.threadId),
  );
}

export function describeWakePill(
  targets: readonly WakeTarget[],
  threadId?: HostKeyInput | null,
  hostLabelFor?: (hostId: HostId | null) => string | null,
): WakePill | null {
  if (targets.length === 0) return null;
  const translator = i18n();
  const single = targets.length === 1 ? targets[0] : null;
  let crossHost = false;
  const names: string[] = [];
  for (const { threadId: id, name } of targets) {
    const host = hostLabelFor && crossHostLabel(id, threadId, hostLabelFor);
    if (host) crossHost = true;
    names.push(host ? translator.t("threads.nameOnHost", { name, host }) : name);
  }
  return {
    label: single
      ? translator.t("threads.wake.labelSingle", { name: single.name })
      : translator.t("threads.wake.labelCount", { count: targets.length }),
    tooltip: crossHost
      ? translator.t("threads.wake.tooltipHosts", { targets: translator.format.list(names) })
      : single
        ? translator.t("threads.wake.tooltipSingle", { name: single.name })
        : translator.t("threads.wake.tooltipCount", { count: targets.length }),
  };
}

export function resolveSubscriptionRows(
  node: SidebarNode | null,
  findNode: (threadId: HostKey) => SidebarNode | undefined,
  primaryHostId: HostIdInput | null,
): SubscriptionRows {
  if (!node || (!node.children.length && !node.thread.subscribedTo?.length)) return NO_ROWS;
  const keys = subscribedThreadKeys(node.thread, primaryHostId);
  if (!keys) return NO_ROWS;
  const subscribed = new Set(keys);
  const subagentIds = new Set(node.children.map((subagent) => asHostKey(subagent.thread.id)));
  const peers: SidebarNode[] = [];
  for (const key of subscribed) {
    if (subagentIds.has(key)) continue;
    const peer = findNode(key);
    if (peer) peers.push(peer);
  }
  const quietSubagentIds = new Set([...subagentIds].filter((id) => !subscribed.has(id)));
  return { peers, quietSubagentIds };
}
