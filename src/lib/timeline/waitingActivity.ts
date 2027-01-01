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
  | { kind: "harness"; subagentId: string; name: string }
  | { kind: "swarm"; runId: string; name: string }
  | { kind: "workflow"; runId: string; name: string };

export type WaitingTarget = SingleWaitingTarget | { kind: "menu" };

export interface WaitingActivity {
  label: string;
  parts: readonly string[];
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

function appendWaitingCommands(
  parts: readonly string[],
  commandCount: number,
): { label: string; parts: readonly string[] } {
  const tr = i18n();
  const cmdPart = tr.t("timeline.waiting.commands", { count: commandCount });
  const items = [...parts, cmdPart];
  const formatted = tr.format.list(items, { style: "long", type: "conjunction" });
  return { label: tr.t("timeline.waiting.label", { items: formatted }), parts: items };
}

export function withRunningCommands(
  activity: WaitingActivity | null,
  commands: readonly RunningTurnCommand[],
): WaitingActivity | null {
  if (!activity || !hasWaitingWork(activity) || commands.length === 0) return activity;
  const commandStarts = commands
    .map((cmd) => cmd.startedAtMs)
    .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms));
  const earliestCommand = commandStarts.length > 0 ? Math.min(...commandStarts) : null;
  const startedAtMs =
    activity.startedAtMs !== null && earliestCommand !== null
      ? Math.min(activity.startedAtMs, earliestCommand)
      : (activity.startedAtMs ?? earliestCommand);
  const next = appendWaitingCommands(activity.parts, commands.length);
  return {
    label: next.label,
    parts: next.parts,
    startedAtMs,
    targets: { ...activity.targets, commands },
    target: { kind: "menu" },
  };
}
