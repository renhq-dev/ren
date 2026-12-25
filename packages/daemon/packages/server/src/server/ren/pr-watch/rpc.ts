import { defineSubscription } from "@ren/plugin";
import { PR_WATCH_PLUGIN_ID } from "@ren/protocol/ren/pr-watch";
import { z } from "zod";
import { defineRenRpc } from "../rpc.js";

export const stopRpc = defineRenRpc(PR_WATCH_PLUGIN_ID, {
  name: "stop",
  input: z.object({ watchId: z.string().min(1), pr: z.string().min(1).optional() }),
  output: z.unknown(),
});

export const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({ agentId: z.string().min(1).optional() }),
  event: z.unknown(),
});
