import { t } from "../i18n/runtime";
import type { PeerState } from "./board";

export const swarmWakeId = (id?: string) => /^swarm:([^:\s]+):terminal$/.exec(id ?? "")?.[1];

export function swarmSummary(states: readonly PeerState[]) {
  const count = (kind: PeerState) => states.filter((state) => state === kind).length;
  const needed = count("needs_input");
  if (needed)
    return {
      kind: "needs_input" as const,
      text: t("timeline.swarm.needsInput", { count: needed }),
    };
  const failed = count("failed");
  if (failed)
    return { kind: "failed" as const, text: t("timeline.swarm.failedCount", { count: failed }) };
  const stalled = count("stalled");
  if (stalled)
    return {
      kind: "needs_input" as const,
      text: t("timeline.swarm.stalledCount", { count: stalled }),
    };
  const working = count("working");
  if (working)
    return {
      kind: "working" as const,
      text: t("rightSidebar.subagents.workingCount", { count: working }),
    };
  const waiting = count("waiting");
  if (waiting)
    return {
      kind: "waiting" as const,
      text: t("timeline.swarm.waitingCount", { count: waiting }),
    };
  const idle = count("idle");
  if (idle)
    return {
      kind: "idle" as const,
      text: t("timeline.swarm.idleCount", { count: idle }),
    };
  return {
    kind: "waiting" as const,
    text: t("timeline.swarm.waitingCount", { count: 0 }),
  };
}
