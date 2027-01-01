import type { SwarmRun } from "@ren/protocol/ren/swarm";
import { t } from "../i18n/runtime";

export const swarmWakeId = (id?: string) => /^swarm:([^:\s]+):terminal$/.exec(id ?? "")?.[1];

export const swarmProgress = (run: SwarmRun) =>
  t("timeline.swarm.progress", {
    signed: run.signedOffCount,
    total: run.peers.length,
  });
