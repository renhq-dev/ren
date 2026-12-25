export const AUTO_MODEL_PLUGIN_ID = "ren-auto-model";
export const THREAD_TITLES_PLUGIN_ID = "ren-thread-titles";

export type AutoPick =
  | { kind: "model"; provider: string; model: string }
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "not-installed" };
