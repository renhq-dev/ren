import { z } from "zod";

import type { PersistedConfig } from "../persisted-config.js";
import type { RenSpeechConfig } from "../bootstrap.js";
import { resolveLocalSpeechConfig } from "./providers/local/config.js";

const OptionalBooleanFlagSchema = z
  .union([z.boolean(), z.string().trim().toLowerCase()])
  .optional()
  .transform((value) => {
    if (typeof value === "boolean") {
      return value;
    }
    if (value === undefined) {
      return undefined;
    }
    if (["1", "true", "yes", "y", "on"].includes(value)) {
      return true;
    }
    if (["0", "false", "no", "n", "off"].includes(value)) {
      return false;
    }
    return undefined;
  });

export const DICTATION_ENABLED_BY_DEFAULT = true;

export function resolveDictationEnabled(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): boolean {
  const configured =
    params.env.REN_DAEMON_DICTATION_ENABLED ?? params.persisted.features?.dictation?.enabled;
  return OptionalBooleanFlagSchema.parse(configured) ?? DICTATION_ENABLED_BY_DEFAULT;
}

export function resolveSpeechConfig(params: {
  renHome: string;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): RenSpeechConfig {
  const dictationEnabled = resolveDictationEnabled(params);
  return {
    dictationEnabled,
    local: resolveLocalSpeechConfig({ ...params, dictationEnabled }),
  };
}
