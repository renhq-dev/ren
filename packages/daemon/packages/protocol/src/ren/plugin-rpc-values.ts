import { FORBIDDEN_RECORD_KEYS } from "./records.js";

export const WAKE_EVENTS = [
  "check_failed",
  "checks_finished",
  "review_or_comment",
  "ready_to_merge",
  "conflicts",
  "merged_or_closed",
  "workflow_finished",
  "after_merge",
] as const;

export const END_REASONS = [
  "merged",
  "closed",
  "workflow_finished",
  "after_merge",
  "stopped",
  "archived",
  "replaced",
  "error",
] as const;

export const MAX_FOLDER_ID_LEN = 64;
export const MAX_FOLDER_NAME_LEN = 48;

export const API_KEY_HARNESSES = ["antigravity", "claude"] as const;
export const HARNESS_KEY_MODES = ["subscription", "key"] as const;

const MAX_INSTRUCTION_KEY_LENGTH = 200;
export const MAX_INSTRUCTIONS = 4000;

export const isInstructionKey = (key: unknown): key is string =>
  typeof key === "string" &&
  key.trim().length > 0 &&
  key.length <= MAX_INSTRUCTION_KEY_LENGTH &&
  !FORBIDDEN_RECORD_KEYS.has(key);
