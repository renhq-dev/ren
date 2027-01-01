import { z } from "zod";
import { MAX_INSTRUCTIONS, isInstructionKey } from "./plugin-rpc-values.js";

export const InstructionsScopeSchema = z.enum(["harness", "family", "model"]);

const InstructionKeySchema = z.string().refine(isInstructionKey);

export const InstructionsEntrySchema = z.object({
  text: z.string(),
  updatedAt: z.string(),
});

export const InstructionsFileSchema = z.object({
  harnesses: z.record(z.string(), InstructionsEntrySchema),
  families: z.record(z.string(), InstructionsEntrySchema),
  models: z.record(z.string(), InstructionsEntrySchema),
});

export const InstructionsChangeSchema = z.union(
  [
    z.object({
      scope: InstructionsScopeSchema,
      key: InstructionKeySchema,
      remove: z.literal(true),
    }),
    z.object({
      scope: InstructionsScopeSchema,
      key: InstructionKeySchema,
      text: z.string().max(MAX_INSTRUCTIONS),
    }),
  ],
  { error: "Invalid instructions change" },
);

export const AppliedOpenSchema = z.object({
  provider: z.string(),
  at: z.string(),
});
