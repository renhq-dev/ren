export const CREDENTIALS_PLUGIN_ID = "ren-credentials";

export const API_KEY_HARNESSES = ["antigravity", "claude"] as const;

export type ApiKeyHarness = (typeof API_KEY_HARNESSES)[number];

export const HARNESS_KEY_MODES = ["subscription", "key"] as const;

export type HarnessKeyMode = (typeof HARNESS_KEY_MODES)[number];

export interface HarnessKeyView {
  hasKey: boolean;
  hint: string | null;
  mode: HarnessKeyMode;
  keySince: string | null;
}

export type HarnessKeyChange = HarnessKeyView & { changed: boolean };

const MAX_KEY_LENGTH = 512;

export function normalizeKey(value: string): string | null {
  const key = value.trim();
  return key.length <= MAX_KEY_LENGTH && /^[\x21-\x7e]+$/.test(key) ? key : null;
}
