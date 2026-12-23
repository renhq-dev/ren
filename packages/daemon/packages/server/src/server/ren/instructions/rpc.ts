import { defineRpc } from "@ren/plugin";
import { z } from "zod";

export const getRpc = defineRpc({ name: "get", input: z.object({}), output: z.unknown() });

export const updateRpc = defineRpc({ name: "update", input: z.unknown(), output: z.unknown() });

export const appliedRpc = defineRpc({
  name: "applied",
  input: z.object({ threadId: z.string().min(1) }),
  output: z.unknown(),
});
