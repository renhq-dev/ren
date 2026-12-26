import type { z } from "zod";
import type { HarnessKeyChangeSchema, HarnessKeyViewSchema } from "./plugin-rpc-schemas.js";

export const CREDENTIALS_PLUGIN_ID = "ren-credentials";

export const API_KEY_HARNESSES = ["antigravity", "claude"] as const;

export type ApiKeyHarness = (typeof API_KEY_HARNESSES)[number];

export const HARNESS_KEY_MODES = ["subscription", "key"] as const;

export type HarnessKeyMode = (typeof HARNESS_KEY_MODES)[number];

export type HarnessKeyView = z.infer<typeof HarnessKeyViewSchema>;
export type HarnessKeyChange = z.infer<typeof HarnessKeyChangeSchema>;

const MAX_KEY_LENGTH = 512;

export function normalizeKey(value: string): string | null {
  const key = value.trim();
  return key.length <= MAX_KEY_LENGTH && /^[\x21-\x7e]+$/.test(key) ? key : null;
}
