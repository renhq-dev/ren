import { z } from "zod";

export const PromptPredictionEntrySchema = z.object({
  turnKey: z.string(),
  predictions: z.array(z.string()),
  updatedAt: z.string(),
});

export const PromptPredictionsEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    entries: z.record(z.string(), PromptPredictionEntrySchema),
  }),
  z.object({
    type: z.literal("update"),
    changes: z.record(z.string(), PromptPredictionEntrySchema.nullable()),
  }),
]);
