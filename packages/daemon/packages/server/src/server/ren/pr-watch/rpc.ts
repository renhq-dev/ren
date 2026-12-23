import { defineRpc, defineSubscription } from "@ren/plugin";
import { z } from "zod";

export const stopRpc = defineRpc({
  name: "stop",
  input: z.object({ watchId: z.string().min(1), pr: z.string().min(1).optional() }),
  output: z.unknown(),
});

export const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({ agentId: z.string().min(1).optional() }),
  event: z.unknown(),
});
