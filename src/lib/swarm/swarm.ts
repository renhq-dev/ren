import type { SwarmPeer } from "@ren/protocol/ren/swarm";
import { t } from "../i18n/runtime";

export const swarmWakeId = (id?: string) => /^swarm:([^:\s]+):terminal$/.exec(id ?? "")?.[1];

type Activity = NonNullable<SwarmPeer["activity"]>;

export function swarmSummary(states: readonly (Activity | "stopped" | "signed_off")[]) {
  const count = (kind: Activity) => states.filter((state) => state === kind).length;
  const needed = count("needs_input");
  if (needed)
    return {
      kind: "needs_input" as const,
      text: t("timeline.swarm.needsInput", { count: needed }),
    };
  const failed = count("failed");
  if (failed)
    return { kind: "failed" as const, text: t("timeline.swarm.failedCount", { count: failed }) };
  const working = count("working");
  if (working)
    return {
      kind: "working" as const,
      text: t("rightSidebar.subagents.workingCount", { count: working }),
    };
  return {
    kind: "waiting" as const,
    text: t("timeline.swarm.waitingCount", { count: count("waiting") }),
  };
}
