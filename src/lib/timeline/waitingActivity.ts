import { i18n } from "../i18n/runtime";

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

export type SingleWaitingTarget =
  | { kind: "thread"; threadId: string; name: string }
  | { kind: "harness"; subagentId: string; name: string };

export type WaitingTarget = SingleWaitingTarget | { kind: "menu" };

export interface WaitingActivity {
  label: string;
  parts?: readonly string[];
  startedAtMs: number | null;
  targets: WaitingTargets;
  target: WaitingTarget | null;
}

export function hasWaitingWork(activity: WaitingActivity | null | undefined): boolean {
  if (!activity) return false;
  const { threadIds, harnessSubagentIds, bgItemIds, commands } = activity.targets;
  return (
    threadIds.length + harnessSubagentIds.length + bgItemIds.length + (commands?.length ?? 0) > 0
  );
}

const WAITING_PREFIX_RE = /^Waiting on /;
const WATCHING_PREFIX_RE = /^Watching /;
const COMMA_AND_RE = /^(.*),\s+and\s+(.+)$/;
const BARE_AND_RE = /^(.*)\s+and\s+(.+)$/;

function extractWaitingItems(
  label: string,
  parts: readonly string[] | undefined,
  singleTarget: boolean,
): string[] {
  if (parts && parts.length > 0) return [...parts];
  const base = label.replace(/…$/, "");
  if (WATCHING_PREFIX_RE.test(base)) {
    const body = base.replace(WATCHING_PREFIX_RE, "");
    return body ? [body] : [];
  }
  if (!WAITING_PREFIX_RE.test(base)) return [];
  const body = base.replace(WAITING_PREFIX_RE, "");
  if (!body) return [];
  if (singleTarget) return [body];
  const commaAnd = COMMA_AND_RE.exec(body);
  if (commaAnd?.[1] && commaAnd[2]) {
    return [...commaAnd[1].split(", "), commaAnd[2]];
  }
  const bareAnd = BARE_AND_RE.exec(body);
  if (bareAnd?.[1] && bareAnd[2]) {
    return [bareAnd[1], bareAnd[2]];
  }
  return [body];
}

function appendWaitingCommands(
  label: string,
  parts: readonly string[] | undefined,
  commandCount: number,
  singleTarget: boolean,
): { label: string; parts: readonly string[] } {
  const tr = i18n();
  const cmdPart = tr.t("timeline.waiting.commands", { count: commandCount });
  const items = [...extractWaitingItems(label, parts, singleTarget), cmdPart];
  const formatted = tr.format.list(items, { style: "long", type: "conjunction" });
  return { label: tr.t("timeline.waiting.label", { items: formatted }), parts: items };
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
  const next = appendWaitingCommands(activity.label, activity.parts, commands.length, singleTarget);
  return {
    label: next.label,
    parts: next.parts,
    startedAtMs,
    targets: { ...activity.targets, commands },
    target: { kind: "menu" },
  };
}
