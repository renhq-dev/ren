import type { z } from "zod";
import type {
  PromptPredictionEntrySchema,
  PromptPredictionsEventSchema,
} from "./prompt-predictions-schemas.js";

export const PROMPT_PREDICTIONS_PLUGIN_ID = "ren-prompt-predictions";

export type PromptPredictionEntry = z.infer<typeof PromptPredictionEntrySchema>;
export type PromptPredictions = Record<string, PromptPredictionEntry>;
export type PromptPredictionsEvent = z.infer<typeof PromptPredictionsEventSchema>;
