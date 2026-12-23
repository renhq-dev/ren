export const PROMPT_PREDICTIONS_PLUGIN_ID = "ren-prompt-predictions";

export interface PromptPredictionEntry {
  turnKey: string;
  predictions: string[];
  updatedAt: string;
}

export type PromptPredictions = Record<string, PromptPredictionEntry>;

export type PromptPredictionsEvent =
  | { type: "snapshot"; entries: PromptPredictions }
  | { type: "update"; changes: Record<string, PromptPredictionEntry | null> };
