import { z } from "zod";

export const AutoPickSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("model"), provider: z.string(), model: z.string() }),
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("loading") }),
  z.object({ kind: z.literal("not-installed") }),
]);
