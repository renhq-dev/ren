import type { z } from "zod";
import type { HarnessKeyChangeSchema, HarnessKeyViewSchema } from "./credentials-schemas.js";
import { API_KEY_HARNESSES, HARNESS_KEY_MODES } from "./plugin-rpc-values.js";

export { API_KEY_HARNESSES, HARNESS_KEY_MODES };

export const CREDENTIALS_PLUGIN_ID = "ren-credentials";

export type ApiKeyHarness = (typeof API_KEY_HARNESSES)[number];

export type HarnessKeyMode = (typeof HARNESS_KEY_MODES)[number];

export type HarnessKeyView = z.infer<typeof HarnessKeyViewSchema>;
export type HarnessKeyChange = z.infer<typeof HarnessKeyChangeSchema>;

const MAX_KEY_LENGTH = 512;

export function normalizeKey(value: string): string | null {
  const key = value.trim();
  return key.length <= MAX_KEY_LENGTH && /^[\x21-\x7e]+$/.test(key) ? key : null;
}
