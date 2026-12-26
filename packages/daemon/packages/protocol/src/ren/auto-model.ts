import type { z } from "zod";
import type { AutoPickSchema } from "./plugin-rpc-schemas.js";

export const AUTO_MODEL_PLUGIN_ID = "ren-auto-model";
export const THREAD_TITLES_PLUGIN_ID = "ren-thread-titles";

export type AutoPick = z.infer<typeof AutoPickSchema>;
