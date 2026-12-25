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
