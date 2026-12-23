import { defineRpc } from "@ren/plugin";
import { z } from "zod";

export const listRpc = defineRpc({ name: "list", input: z.object({}), output: z.unknown() });

export const readRpc = defineRpc({
  name: "read",
  input: z.object({ name: z.string().min(1) }),
  output: z.object({ body: z.string() }),
});

export const setRpc = defineRpc({
  name: "set",
  input: z.object({
    names: z.array(z.string().min(1)).min(1),
    on: z.boolean(),
    confirmed: z.array(z.string()),
  }),
  output: z.unknown(),
});
