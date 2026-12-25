import { SKILLS_PLUGIN_ID } from "@ren/protocol/ren/skills";
import { z } from "zod";
import { defineRenRpc } from "../rpc.js";

export const listRpc = defineRenRpc(SKILLS_PLUGIN_ID, {
  name: "list",
  input: z.object({}),
  output: z.unknown(),
});

export const readRpc = defineRenRpc(SKILLS_PLUGIN_ID, {
  name: "read",
  input: z.object({ name: z.string().min(1) }),
  output: z.object({ body: z.string() }),
});

export const setRpc = defineRenRpc(SKILLS_PLUGIN_ID, {
  name: "set",
  input: z.object({
    names: z.array(z.string().min(1)).min(1),
    on: z.boolean(),
    confirmed: z.array(z.string()),
  }),
  output: z.unknown(),
});
