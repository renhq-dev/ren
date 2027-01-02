import type { Thread, ThreadBackgroundWorkItem, Location } from "../daemon/domain";
import { parseHostKey, toHostKey } from "../daemon/hostRef";
import { statusRank, threadDisplayName, type ThreadStatusKind } from "../daemon/threads";
import type {
  HarnessSubagentInfo,
  HarnessSubagentStatus,
  HarnessSubagentUpdate,
} from "../daemon/daemon";
import { i18n, t } from "../i18n/runtime";
import type { SidebarNode } from "../sidebar/sidebar";
import { ensureEllipsis, truncateText } from "../timeFormat";
import type {
  RunningTurnCommand,
  SingleWaitingTarget,
  WaitingActivity,
  WaitingTarget,
  WaitingTargets,
} from "../timeline/waitingActivity";

export type { RunningTurnCommand, WaitingActivity, WaitingTargets };

export interface WaitingPeer {
  threadId: string;
  name: string;
  node: SidebarNode | null;
}

const NO_WAITING_PEERS: WaitingPeer[] = [];
const NO_RUNNING_SUBAGENTS: HarnessSubagentInfo[] = [];
const WAITING_LABEL_MAX = 44;

type HarnessSubagentStatusKey =
  | "timeline.waiting.status.working"
  | "timeline.waiting.status.finished"
  | "timeline.waiting.status.failed"
  | "timeline.waiting.status.canceled";

const HARNESS_SUBAGENT_STATUS_KEYS: Record<HarnessSubagentStatus, HarnessSubagentStatusKey> = {
  running: "timeline.waiting.status.working",
  completed: "timeline.waiting.status.finished",
  failed: "timeline.waiting.status.failed",
  canceled: "timeline.waiting.status.canceled",
};

export function harnessSubagentKind(
  status: HarnessSubagentStatus,
  settled = false,
): ThreadStatusKind {
  switch (status) {
    case "running":
      return settled ? "idle" : "working";
    case "failed":
      return "failed";
    case "completed":
    case "canceled":
      return "idle";
  }
}

function harnessSubagentStatusLabel(status: HarnessSubagentStatus): string {
  return t(HARNESS_SUBAGENT_STATUS_KEYS[status]);
}

export function activeHarnessSubagentLabel(status: HarnessSubagentStatus): string | null {
  return status === "completed" ? null : harnessSubagentStatusLabel(status);
}

export function harnessSubagentStatusSentence(status: HarnessSubagentStatus): string {
  const label = harnessSubagentStatusLabel(status);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function isHeartbeatItem(item: Pick<ThreadBackgroundWorkItem, "kind">): boolean {
  const k = item.kind.toLowerCase();
  return k === "heartbeat" || k === "schedule" || k === "cron";
}

const WORKFLOW_KIND = "workflow";
const WORKFLOW_PREFIX = `daemon:${WORKFLOW_KIND}:`;
export const workflowWorkItemId = (runId: string) => WORKFLOW_PREFIX + runId;
const isWorkflowItem = (item: { id: string }) => item.id.startsWith(WORKFLOW_PREFIX);
export const workflowWorkRunId = (item: { id: string }) =>
  isWorkflowItem(item) ? item.id.slice(WORKFLOW_PREFIX.length) : null;

const SWARM_KIND = "swarm";
const SWARM_PREFIX = `daemon:${SWARM_KIND}:`;
export const swarmWorkItemId = (runId: string) => SWARM_PREFIX + runId;
const isSwarmItem = (item: { id: string }) => item.id.startsWith(SWARM_PREFIX);
export const swarmWorkRunId = (item: { id: string }) =>
  isSwarmItem(item) ? item.id.slice(SWARM_PREFIX.length) : null;

export function backgroundWorkIconKind(
  item: Pick<ThreadBackgroundWorkItem, "id" | "kind" | "command">,
): "workflow" | "swarm" | "heartbeat" | "terminal" | "wait" {
  if (isWorkflowItem(item)) return WORKFLOW_KIND;
  if (isSwarmItem(item)) return SWARM_KIND;
  if (isHeartbeatItem(item)) return "heartbeat";
  if (item.kind.toLowerCase() === "shell" || item.command?.trim()) return "terminal";
  return "wait";
}

const PR_WATCH_PREFIX = "daemon:change-request-watch:";
const PR_NUMBER = /\/(?:pull|pulls|merge_requests)\/(\d+)/;

function isPrWatchItem(item: Pick<ThreadBackgroundWorkItem, "id">): boolean {
  return item.id.startsWith(PR_WATCH_PREFIX);
}

function prWatchNumber(item: Pick<ThreadBackgroundWorkItem, "id">): string | null {
  return PR_NUMBER.exec(item.id)?.[1] ?? null;
}

export function selectRunningHarnessSubagents(
  subs: readonly HarnessSubagentInfo[],
): HarnessSubagentInfo[] {
  if (!subs.length) return NO_RUNNING_SUBAGENTS;
  const running = subs.filter((s) => s.status === "running");
  return running.length ? running : NO_RUNNING_SUBAGENTS;
}

export function settleWaitingThread(node: SidebarNode): SidebarNode {
  return node.effectiveStatus === "working" || node.effectiveStatus === "waiting"
    ? { ...node, effectiveStatus: "idle" }
    : node;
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

export function heartbeatScheduleId(item: ThreadBackgroundWorkItem): string | null {
  const prefix = "heartbeat:";
  return item.id.startsWith(prefix) ? item.id.slice(prefix.length) || null : null;
}

export function formatHeartbeatCountdown(nextRunAt: string, nowMs: number): string {
  const minutes = Math.ceil((Date.parse(nextRunAt) - nowMs) / 60_000);
  if (minutes <= 0) return t("schedules.timeUntil.dueNow");
  const format = i18n().format;
  if (minutes < 60) return format.relativeTime(minutes, "minute", { style: "narrow" });
  if (minutes < 1440)
    return format.relativeTime(Math.floor(minutes / 60), "hour", { style: "narrow" });
  return format.relativeTime(Math.floor(minutes / 1440), "day", { style: "narrow" });
}

export function formatBgWorkLabel(item: ThreadBackgroundWorkItem): string {
  if (heartbeatScheduleId(item)) return item.description?.trim() || t("timeline.waiting.heartbeat");
  const fallback = isHeartbeatItem(item)
    ? t("timeline.waiting.heartbeat")
    : t("timeline.waiting.backgroundTask");
  return (item.description || item.command || fallback).trim();
}

export function formatBgWorkDetail(item: ThreadBackgroundWorkItem): string {
  if (isWorkflowItem(item)) return t("timeline.workflow.single");
  if (isSwarmItem(item)) return t("timeline.swarm.title");
  const label = formatBgWorkLabel(item);
  const command = item.command?.trim() ?? "";
  const distinct = command && command !== label ? command : "";
  if (!isHeartbeatItem(item)) return distinct;
  const kind =
    item.kind.toLowerCase() === "heartbeat"
      ? t("timeline.waiting.heartbeat")
      : t("timeline.waiting.schedule");
  return distinct ? t("timeline.waiting.detailPair", { kind, command: distinct }) : kind;
}

export function formatBgWorkAge(startedAt: string, nowMs: number): string {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return "";
  const sec = Math.max(0, Math.floor((nowMs - started) / 1000));
  const fmt = (value: number, unit: "second" | "minute" | "hour" | "day") =>
    i18n().format.number(value, { style: "unit", unit, unitDisplay: "narrow" });
  if (sec < 60) return fmt(sec, "second");
  if (sec < 3600) return fmt(Math.floor(sec / 60), "minute");
  if (sec < 86400) return fmt(Math.floor(sec / 3600), "hour");
  return fmt(Math.floor(sec / 86400), "day");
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

function taskParts(tasks: readonly ThreadBackgroundWorkItem[]): string[] {
  const prs = tasks.filter(isPrWatchItem).length;
  const flows = tasks.filter(isWorkflowItem).length;
  const swarms = tasks.filter(isSwarmItem).length;
  const others = tasks.length - prs - flows - swarms;
  return [
    ...(flows > 0 ? [t("timeline.waiting.workflows", { count: flows })] : []),
    ...(swarms > 0 ? [t("timeline.waiting.swarms", { count: swarms })] : []),
    ...(others > 0 ? [t("timeline.waiting.backgroundTasks", { count: others })] : []),
    ...(prs > 0 ? [t("timeline.waiting.prs", { count: prs })] : []),
  ];
}

function formatWaitingParts(parts: readonly string[]): string {
  const tr = i18n();
  const items = tr.format.list(parts, { style: "long", type: "conjunction" });
  return tr.t("timeline.waiting.label", { items });
}

function onlyTaskSummary(tasks: readonly ThreadBackgroundWorkItem[]): {
  label: string;
  parts: readonly string[];
} {
  const firstTask = tasks[0];
  if (!firstTask) return { label: "", parts: [] };
  if (tasks.every(isPrWatchItem)) {
    if (tasks.length > 1) {
      return {
        label: t("timeline.waiting.watchingPrs", { count: tasks.length }),
        parts: [t("timeline.waiting.prs", { count: tasks.length })],
      };
    }
    const number = prWatchNumber(firstTask);
    if (number) {
      return {
        label: t("timeline.waiting.watchingPrNumber", { number }),
        parts: [`#${number}`],
      };
    }
    return {
      label: t("timeline.waiting.watchingPr"),
      parts: [t("timeline.waiting.prs", { count: 1 })],
    };
  }
  if (tasks.length === 1) {
    const taskLabel = formatBgWorkLabel(firstTask);
    return {
      label: waitingLabel(formatWaitingParts([taskLabel])),
      parts: isSwarmItem(firstTask) || isWorkflowItem(firstTask) ? taskParts(tasks) : [taskLabel],
    };
  }
  const parts = taskParts(tasks);
  return { label: formatWaitingParts(parts), parts };
}

function earliestMs(timestamps: readonly (string | null | undefined)[]): number | null {
  const times = timestamps.flatMap((t) => {
    const ms = t ? Date.parse(t) : Number.NaN;
    return Number.isFinite(ms) ? [ms] : [];
  });
  return times.length > 0 ? Math.min(...times) : null;
}

function threadWaitStart(thread: Pick<Thread, "activeTurn">): string | null {
  return thread.activeTurn?.startedAt ?? null;
}

export function resolveWaitingPeers(
  node: SidebarNode | null,
  findNode: (threadId: string) => SidebarNode | undefined,
  primaryHostId: string | null,
): WaitingPeer[] {
  if (!node?.thread.waitingPeers?.length) return NO_WAITING_PEERS;
  const ownHostId = parseHostKey(node.thread.id).hostId;
  return node.thread.waitingPeers.map(({ agentId, title, serverId }) => {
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
  tasks: readonly ThreadBackgroundWorkItem[],
): WaitingTarget | null {
  const total =
    targets.threadIds.length + targets.harnessSubagentIds.length + targets.bgItemIds.length;
  if (total === 0) return null;
  if (single && awaitedCount === 1 && tasks.length === 0) return single;
  const [task] = tasks;
  if (awaitedCount === 0 && tasks.length === 1 && task) {
    const name = formatBgWorkLabel(task);
    const swarmRunId = swarmWorkRunId(task);
    if (swarmRunId !== null) return { kind: "swarm", runId: swarmRunId, name };
    const workflowRunId = workflowWorkRunId(task);
    if (workflowRunId !== null) return { kind: "workflow", runId: workflowRunId, name };
  }
  return { kind: "menu" };
}

export function resolveWaitingActivity(
  node: SidebarNode | null,
  runningHarnessSubagents: readonly (Pick<HarnessSubagentInfo, "id" | "title"> & {
    createdAt?: string;
  })[],
  bgItems: readonly ThreadBackgroundWorkItem[],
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
  const onlyThread = [
    ...runningSubagents.map((c) => ({
      threadId: c.thread.id,
      name: collapseSpace(threadDisplayName(c.thread)),
    })),
    ...peers,
  ].at(0);
  const [onlyHarness] = runningHarnessSubagents;
  const single: SingleWaitingTarget | null =
    directCount !== 1
      ? null
      : onlyThread
        ? { kind: "thread", threadId: onlyThread.threadId, name: onlyThread.name }
        : onlyHarness
          ? { kind: "harness", subagentId: onlyHarness.id, name: collapseSpace(onlyHarness.title) }
          : null;
  const target = resolveWaitingTarget(awaitedCount, targets, single, tasks);

  const startedAtMs = earliestMs([
    ...tasks.map((item) => item.startedAt),
    ...runningHarnessSubagents.map((s) => s.createdAt),
    ...runningSubagents.map((c) => threadWaitStart(c.thread)),
    ...peers.map((peer) => (peer.node ? threadWaitStart(peer.node.thread) : null)),
  ]);

  if (awaitedCount === 0 && tasks.length > 0) {
    const { label, parts } = onlyTaskSummary(tasks);
    return { label, parts, startedAtMs, targets, target };
  }

  const name = awaitedCount === 1 && single?.name ? single.name : null;
  if (name && tasks.length === 0) {
    return {
      label: waitingLabel(formatWaitingParts([name])),
      parts: [name],
      startedAtMs,
      targets,
      target,
    };
  }
  const namedParts = name ? [name, ...taskParts(tasks)] : null;
  const namedWithTasks = namedParts ? formatWaitingParts(namedParts) : null;
  if (namedParts && namedWithTasks && namedWithTasks.length <= WAITING_LABEL_MAX) {
    return { label: namedWithTasks, parts: namedParts, startedAtMs, targets, target };
  }

  const parts: string[] = [];
  if (subagentCount > 0) parts.push(t("timeline.waiting.subagents", { count: subagentCount }));
  if (threadCount > 0) parts.push(t("timeline.waiting.threads", { count: threadCount }));
  parts.push(...taskParts(tasks));
  return {
    label: parts.length > 0 ? formatWaitingParts(parts) : t("timeline.waiting.idle"),
    parts,
    startedAtMs,
    targets,
    target,
  };
}

export function formatStopConfirmLabel(item: ThreadBackgroundWorkItem): string {
  const raw = formatBgWorkLabel(item);
  const short = raw.length > 22 ? `${raw.slice(0, 21).trimEnd()}…` : raw;
  return t("timeline.waiting.stopConfirm", { label: short });
}

export function stopConfirmKey(item: Pick<ThreadBackgroundWorkItem, "id" | "stopToken">): string {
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
  lastUsage: Thread["lastUsage"] | null | undefined,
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
  tasks: readonly ThreadBackgroundWorkItem[];
  commands?: readonly RunningTurnCommand[] | undefined;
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
  location: Pick<Location, "id" | "workspaceKind"> | null,
  nodes: Iterable<SidebarNode>,
): SidebarNode[] {
  if (location?.workspaceKind !== "worktree") return [];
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
  return siblings.sort((a, b) => {
    const rankDiff = statusRank(a.effectiveStatus) - statusRank(b.effectiveStatus);
    if (rankDiff !== 0) return rankDiff;
    return (
      b.latestActivityAt.localeCompare(a.latestActivityAt) || a.thread.id.localeCompare(b.thread.id)
    );
  });
}
