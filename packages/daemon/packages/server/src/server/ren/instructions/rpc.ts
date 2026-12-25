import { INSTRUCTIONS_PLUGIN_ID } from "@ren/protocol/ren/instructions";
import { z } from "zod";
import { defineRenRpc } from "../rpc.js";

export const getRpc = defineRenRpc(INSTRUCTIONS_PLUGIN_ID, {
  name: "get",
  input: z.object({}),
  output: z.unknown(),
});

export const updateRpc = defineRenRpc(INSTRUCTIONS_PLUGIN_ID, {
  name: "update",
  input: z.unknown(),
  output: z.unknown(),
});

export const appliedRpc = defineRenRpc(INSTRUCTIONS_PLUGIN_ID, {
  name: "applied",
  input: z.object({ threadId: z.string().min(1) }),
  output: z.unknown(),
});
