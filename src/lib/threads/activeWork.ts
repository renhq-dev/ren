import type { RenAgent, RenAgentBackgroundWorkItem, RenWorkspace } from "@ren/client";
import { parseHostKey, toHostKey } from "../daemon/hostRef";
import { statusRank, threadDisplayName, type ThreadStatusKind } from "./threads";
import type { HarnessSubagentInfo, HarnessSubagentUpdate } from "../daemon/daemon";
import type { SidebarNode } from "../sidebar/sidebar";
import { ensureEllipsis, truncateText } from "../timeline/turns";

export interface RunningTurnCommand {
  key: string;
  command: string;
  rawCommand: string;
  startedAtMs: number | null;
}

export interface WaitingTargets {
  threadIds: readonly string[];
  harnessSubagentIds: readonly string[];
  bgItemIds: readonly string[];
  commands?: readonly RunningTurnCommand[];
}

type SingleWaitingTarget =
  | { kind: "thread"; threadId: string; name: string }
  | { kind: "harness"; subagentId: string; name: string };

type WaitingTarget = SingleWaitingTarget | { kind: "menu" };

export interface WaitingActivity {
  label: string;
  startedAtMs: number | null;
  targets: WaitingTargets;
  target: WaitingTarget | null;
}

export interface WaitingPeer {
  threadId: string;
  name: string;
  node: SidebarNode | null;
}

const WAITING_LABEL_MAX = 44;

const HARNESS_SUBAGENT_STATUS_LABELS: Record<string, string> = {
  running: "working",
  completed: "finished",
  failed: "failed",
  canceled: "canceled",
};

const HARNESS_SUBAGENT_KINDS: Record<string, ThreadStatusKind> = {
  running: "working",
  waiting: "waiting",
  failed: "failed",
};

export function harnessSubagentKind(status: string): ThreadStatusKind {
  return HARNESS_SUBAGENT_KINDS[status] ?? "idle";
}

export function activeHarnessSubagentLabel(status: string): string | null {
  return status === "completed" ? null : (HARNESS_SUBAGENT_STATUS_LABELS[status] ?? status);
}

export function harnessSubagentStatusSentence(status: string): string {
  const label = (HARNESS_SUBAGENT_STATUS_LABELS[status] ?? status).replace(/_/g, " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function isHeartbeatItem(item: Pick<RenAgentBackgroundWorkItem, "kind">): boolean {
  const k = item.kind.toLowerCase();
  return k === "heartbeat" || k === "schedule" || k === "cron";
}

export function backgroundWorkIconKind(
  item: Pick<RenAgentBackgroundWorkItem, "kind" | "command">,
): "heartbeat" | "terminal" | "wait" {
  if (isHeartbeatItem(item)) return "heartbeat";
  if (item.kind.toLowerCase() === "shell" || item.command?.trim()) return "terminal";
  return "wait";
}

const PR_WATCH_PREFIX = "daemon:change-request-watch:";
const PR_NUMBER = /\/(?:pull|pulls|merge_requests)\/(\d+)/;

function isPrWatchItem(item: Pick<RenAgentBackgroundWorkItem, "id">): boolean {
  return item.id.startsWith(PR_WATCH_PREFIX);
}

function prWatchNumber(item: Pick<RenAgentBackgroundWorkItem, "id">): string | null {
  return PR_NUMBER.exec(item.id)?.[1] ?? null;
}

export function sortSubagents(subagents: readonly SidebarNode[]): SidebarNode[] {
  return [...subagents]
    .slice()
    .sort((a, b) => b.thread.createdAt.localeCompare(a.thread.createdAt));
}

export function selectRunningHarnessSubagents(
  subs: readonly HarnessSubagentInfo[],
): HarnessSubagentInfo[] {
  return subs.filter((s) => s.status === "running");
}

export function applyHarnessSubagentDelta(
  list: readonly HarnessSubagentInfo[],
  ev: HarnessSubagentUpdate,
): HarnessSubagentInfo[] {
  if (ev.kind === "remove") {
    return list.filter((s) => s.id !== ev.subagentId);
  }
  const idx = list.findIndex((s) => s.id === ev.subagent.id);
  if (idx === -1) return [...list, ev.subagent];
  return list.map((s, i) => (i === idx ? ev.subagent : s));
}

export function formatBgWorkLabel(item: RenAgentBackgroundWorkItem): string {
  const fallback = isHeartbeatItem(item) ? "Heartbeat" : "Background task";
  return (item.description || item.command || fallback).trim();
}

export function formatBgWorkDetail(item: RenAgentBackgroundWorkItem): string {
  const label = formatBgWorkLabel(item);
  const command = item.command?.trim() ?? "";
  const distinct = command && command !== label ? command : "";
  if (!isHeartbeatItem(item)) return distinct;
  const kind = item.kind.toLowerCase() === "heartbeat" ? "Heartbeat" : "Schedule";
  return distinct ? `${kind}, ${distinct}` : kind;
}

export function formatBgWorkAge(startedAt: string, nowMs: number): string {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return "";
  const sec = Math.max(0, Math.floor((nowMs - started) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
  return `${Math.floor(sec / 86400)}d`;
}

function collapseSpace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function waitingLabel(text: string): string {
  const label = ensureEllipsis(collapseSpace(text));
  return label.length <= WAITING_LABEL_MAX
    ? label
    : ensureEllipsis(truncateText(label, WAITING_LABEL_MAX));
}

function countedNoun(count: number, noun: string): string {
  return count === 1 ? `a ${noun}` : `${count} ${noun}s`;
}

function taskParts(tasks: readonly RenAgentBackgroundWorkItem[]): string[] {
  const prs = tasks.filter(isPrWatchItem).length;
  const others = tasks.length - prs;
  return [
    ...(others > 0 ? [countedNoun(others, "background task")] : []),
    ...(prs > 0 ? [countedNoun(prs, "PR")] : []),
  ];
}

function onlyTaskLabel(tasks: readonly RenAgentBackgroundWorkItem[]): string {
  if (tasks.every(isPrWatchItem)) {
    if (tasks.length > 1) return `Watching ${tasks.length} PRs…`;
    const number = prWatchNumber(tasks[0]);
    return number ? `Watching #${number}…` : "Watching a PR…";
  }
  if (tasks.length === 1) return waitingLabel(`Waiting on ${formatBgWorkLabel(tasks[0])}`);
  return `Waiting on ${joinWaitingParts(taskParts(tasks))}…`;
}

function earliestMs(timestamps: readonly (string | null | undefined)[]): number | null {
  const times = timestamps.flatMap((t) => {
    const ms = t ? Date.parse(t) : Number.NaN;
    return Number.isFinite(ms) ? [ms] : [];
  });
  return times.length > 0 ? Math.min(...times) : null;
}

function threadWaitStart(thread: Pick<RenAgent, "activeTurn">): string | null {
  return thread.activeTurn?.startedAt ?? null;
}

function joinWaitingParts(parts: readonly string[]): string {
  return parts.length < 3
    ? parts.join(" and ")
    : `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
}

export function resolveWaitingPeers(
  node: SidebarNode | null,
  findNode: (threadId: string) => SidebarNode | undefined,
  primaryHostId: string | null,
): WaitingPeer[] {
  if (!node) return [];
  const ownHostId = parseHostKey(node.thread.id).hostId;
  return (node.thread.waitingPeers ?? []).map(({ agentId, title, serverId }) => {
    const threadId = toHostKey(serverId ?? ownHostId, agentId, primaryHostId);
    const peer = findNode(threadId) ?? null;
    return {
      threadId,
      name: collapseSpace(peer ? threadDisplayName(peer.thread) : (title ?? "")),
      node: peer,
    };
  });
}

function resolveWaitingTarget(
  awaitedCount: number,
  targets: WaitingTargets,
  single: SingleWaitingTarget | null,
): WaitingTarget | null {
  const total =
    targets.threadIds.length + targets.harnessSubagentIds.length + targets.bgItemIds.length;
  if (total === 0) return null;
  if (single && awaitedCount === 1 && targets.bgItemIds.length === 0) return single;
  return { kind: "menu" };
}

export function hasWaitingWork(activity: WaitingActivity | null | undefined): boolean {
  if (!activity) return false;
  const { threadIds, harnessSubagentIds, bgItemIds, commands } = activity.targets;
  return (
    threadIds.length + harnessSubagentIds.length + bgItemIds.length + (commands?.length ?? 0) > 0
  );
}

function appendWaitingCommands(label: string, commandCount: number, singleTarget: boolean): string {
  const cmdPart = `${commandCount} ${commandCount === 1 ? "command" : "commands"}`;
  const base = label.replace(/…$/, "");
  if (base.startsWith("Waiting on ")) {
    const body = base.slice("Waiting on ".length);
    if (!singleTarget) {
      const commaAnd = body.lastIndexOf(", and ");
      if (commaAnd !== -1) {
        return `Waiting on ${body.slice(0, commaAnd)}, ${body.slice(commaAnd + ", and ".length)}, and ${cmdPart}…`;
      }
      const bareAnd = body.lastIndexOf(" and ");
      if (bareAnd !== -1) {
        return `Waiting on ${body.slice(0, bareAnd)}, ${body.slice(bareAnd + " and ".length)}, and ${cmdPart}…`;
      }
    }
    return `Waiting on ${body} and ${cmdPart}…`;
  }
  if (base.startsWith("Watching ")) {
    return `Waiting on ${base.slice("Watching ".length)} and ${cmdPart}…`;
  }
  return `Waiting on ${cmdPart}…`;
}

export function withRunningCommands(
  activity: WaitingActivity | null,
  commands: readonly RunningTurnCommand[],
): WaitingActivity | null {
  if (!activity || !hasWaitingWork(activity) || commands.length === 0) return activity;
  const singleTarget =
    activity.target?.kind === "thread" ||
    activity.target?.kind === "harness" ||
    (activity.targets.threadIds.length + activity.targets.harnessSubagentIds.length === 0 &&
      activity.targets.bgItemIds.length === 1);
  const commandStarts = commands
    .map((cmd) => cmd.startedAtMs)
    .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms));
  const earliestCommand = commandStarts.length > 0 ? Math.min(...commandStarts) : null;
  const startedAtMs =
    activity.startedAtMs !== null && earliestCommand !== null
      ? Math.min(activity.startedAtMs, earliestCommand)
      : (activity.startedAtMs ?? earliestCommand);
  return {
    label: appendWaitingCommands(activity.label, commands.length, singleTarget),
    startedAtMs,
    targets: { ...activity.targets, commands },
    target: { kind: "menu" },
  };
}

export function resolveWaitingActivity(
  node: SidebarNode | null,
  runningHarnessSubagents: readonly (Pick<HarnessSubagentInfo, "id" | "title"> & {
    createdAt?: string;
  })[],
  bgItems: readonly RenAgentBackgroundWorkItem[],
  waitingPeers: readonly WaitingPeer[] = [],
): WaitingActivity | null {
  if (!node || node.ownStatus === "needs_input" || node.ownStatus === "failed") return null;
  const counted = node.ownStatus === "waiting" || node.ownStatus === "working";
  const tasks = counted
    ? bgItems.filter(
        (item) => !isHeartbeatItem(item) && (node.ownStatus === "waiting" || !isPrWatchItem(item)),
      )
    : [];
  const runningBgCount = counted ? bgItems.filter((item) => !isHeartbeatItem(item)).length : 0;
  const awaitedIds = new Set(waitingPeers.map((peer) => peer.threadId));
  const runningSubagents = node.children.filter(
    (c) => (c.ownStatus === "working" || c.ownStatus === "waiting") && awaitedIds.has(c.thread.id),
  );
  const runningSubagentIds = new Set(runningSubagents.map((c) => c.thread.id));
  const peers = counted
    ? waitingPeers.filter((peer) => !runningSubagentIds.has(peer.threadId))
    : [];
  const subagentIds = new Set(node.children.map((c) => c.thread.id));
  const threadCount = peers.filter((peer) => !subagentIds.has(peer.threadId)).length;
  const directCount = runningSubagents.length + peers.length + runningHarnessSubagents.length;
  const awaitedCount =
    counted && directCount > 0
      ? Math.max(directCount, (node.thread.waitingOn ?? 0) - runningBgCount)
      : directCount;
  const subagentCount = awaitedCount - threadCount;
  if (node.ownStatus !== "waiting" && awaitedCount === 0 && tasks.length === 0) return null;

  const targets: WaitingTargets = {
    threadIds: [
      ...runningSubagentIds,
      ...peers.flatMap((peer) => (peer.node ? peer.threadId : [])),
    ],
    harnessSubagentIds: runningHarnessSubagents.map((s) => s.id),
    bgItemIds: tasks.map((item) => item.id),
  };
  const [onlyThread] = [
    ...runningSubagents.map((c) => ({
      threadId: c.thread.id,
      name: collapseSpace(threadDisplayName(c.thread)),
    })),
    ...peers,
  ];
  const [onlyHarness] = runningHarnessSubagents;
  const single: SingleWaitingTarget | null =
    directCount !== 1
      ? null
      : onlyThread
        ? { kind: "thread", threadId: onlyThread.threadId, name: onlyThread.name }
        : { kind: "harness", subagentId: onlyHarness.id, name: collapseSpace(onlyHarness.title) };
  const target = resolveWaitingTarget(awaitedCount, targets, single);

  const startedAtMs = earliestMs([
    ...tasks.map((item) => item.startedAt),
    ...runningHarnessSubagents.map((s) => s.createdAt),
    ...runningSubagents.map((c) => threadWaitStart(c.thread)),
    ...peers.map((peer) => (peer.node ? threadWaitStart(peer.node.thread) : null)),
  ]);

  if (awaitedCount === 0 && tasks.length > 0) {
    return { label: onlyTaskLabel(tasks), startedAtMs, targets, target };
  }

  const name = awaitedCount === 1 && single?.name ? single.name : null;
  if (name && tasks.length === 0) {
    return { label: waitingLabel(`Waiting on ${name}`), startedAtMs, targets, target };
  }
  const namedWithTasks = name
    ? `Waiting on ${name} and ${joinWaitingParts(taskParts(tasks))}…`
    : null;
  if (namedWithTasks && namedWithTasks.length <= WAITING_LABEL_MAX) {
    return { label: namedWithTasks, startedAtMs, targets, target };
  }

  const parts: string[] = [];
  if (subagentCount > 0) parts.push(countedNoun(subagentCount, "subagent"));
  if (threadCount > 0) parts.push(countedNoun(threadCount, "thread"));
  parts.push(...taskParts(tasks));
  return {
    label: parts.length > 0 ? `Waiting on ${joinWaitingParts(parts)}…` : "Waiting…",
    startedAtMs,
    targets,
    target,
  };
}

export function formatStopConfirmLabel(item: RenAgentBackgroundWorkItem): string {
  const raw = formatBgWorkLabel(item);
  const short = raw.length > 22 ? `${raw.slice(0, 21).trimEnd()}…` : raw;
  return `Stop ${short}?`;
}

export function stopConfirmKey(item: Pick<RenAgentBackgroundWorkItem, "id" | "stopToken">): string {
  return JSON.stringify([item.id, item.stopToken ?? null]);
}

interface ContextUsageInfo {
  percent: number;
  tone: "normal" | "warn" | "danger";
  usedLabel: string;
  maxLabel: string;
}

export function formatTokenCount(tokens: number): string {
  const n = Math.max(0, tokens);
  if (n < 1_000) return `${Math.round(n)}`;
  if (n < 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 999_500) return `${Math.round(n / 1_000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function resolveContextUsage(
  lastUsage: RenAgent["lastUsage"] | null | undefined,
): ContextUsageInfo | null {
  if (!lastUsage) return null;
  const max = lastUsage.contextWindowMaxTokens;
  const used = lastUsage.contextWindowUsedTokens;
  if (
    typeof max !== "number" ||
    typeof used !== "number" ||
    !Number.isFinite(max) ||
    !Number.isFinite(used) ||
    max <= 0 ||
    used < 0
  ) {
    return null;
  }
  const ratio = used / max;
  const percent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
  const tone = ratio >= 0.9 ? "danger" : ratio >= 0.75 ? "warn" : "normal";
  return {
    percent,
    tone,
    usedLabel: formatTokenCount(used),
    maxLabel: formatTokenCount(max),
  };
}

export function selectWaitingThreads(
  subagents: readonly SidebarNode[],
  peers: readonly WaitingPeer[],
  threadIds: ReadonlySet<string>,
): SidebarNode[] {
  const nodes = [...subagents, ...peers.flatMap((peer) => peer.node ?? [])];
  return [...new Map(nodes.map((node) => [node.thread.id, node])).values()].filter((node) =>
    threadIds.has(node.thread.id),
  );
}

export function waitingPopupRole(input: {
  hasThreads: boolean;
  tasks: readonly RenAgentBackgroundWorkItem[];
  commands?: readonly RunningTurnCommand[];
  stopError: string | null;
}): "menu" | "dialog" {
  return !input.stopError &&
    (input.commands?.length ?? 0) === 0 &&
    !input.tasks.some((item) => isPrWatchItem(item) || !item.canStop) &&
    (input.hasThreads || input.tasks.length > 0)
    ? "menu"
    : "dialog";
}

export function selectSameWorktreeThreads(
  excludedIds: ReadonlySet<string>,
  location: Pick<RenWorkspace, "id" | "workspaceKind"> | null,
  nodes: Iterable<SidebarNode>,
): SidebarNode[] {
  if (!location || location.workspaceKind !== "worktree") return [];
  const siblings: SidebarNode[] = [];
  for (const node of nodes) {
    if (
      node.parentId === null &&
      node.thread.workspaceId === location.id &&
      !excludedIds.has(node.thread.id)
    ) {
      siblings.push(node);
    }
  }
  return siblings.slice().sort((a, b) => {
    const rankDiff = statusRank(a.effectiveStatus) - statusRank(b.effectiveStatus);
    if (rankDiff !== 0) return rankDiff;
    return b.latestActivityAt.localeCompare(a.latestActivityAt);
  });
}
