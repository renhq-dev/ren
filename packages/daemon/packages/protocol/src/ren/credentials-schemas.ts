import { z } from "zod";
import { API_KEY_HARNESSES, HARNESS_KEY_MODES } from "./plugin-rpc-values.js";

export const ApiKeyHarnessSchema = z.enum(API_KEY_HARNESSES);
export const HarnessKeyModeSchema = z.enum(HARNESS_KEY_MODES);

export const HarnessKeyViewSchema = z.object({
  hasKey: z.boolean(),
  hint: z.string().nullable(),
  mode: HarnessKeyModeSchema,
  keySince: z.string().nullable(),
});

export const HarnessKeyChangeSchema = HarnessKeyViewSchema.extend({
  changed: z.boolean(),
});
