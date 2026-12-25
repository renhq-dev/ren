import type { PROMPT_PREDICTIONS_PLUGIN_ID } from "./prompt-predictions.js";

export const AUTO_MODEL_PLUGIN_ID = "ren-auto-model";
export const THREAD_TITLES_PLUGIN_ID = "ren-thread-titles";

export type AutoModelPluginId =
  | typeof AUTO_MODEL_PLUGIN_ID
  | typeof THREAD_TITLES_PLUGIN_ID
  | typeof PROMPT_PREDICTIONS_PLUGIN_ID;

export type AutoPick =
  | { kind: "model"; provider: string; model: string }
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "not-installed" };
