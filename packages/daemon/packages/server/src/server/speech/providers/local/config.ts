import path from "node:path";

import { z } from "zod";

import type { PersistedConfig } from "../../../persisted-config.js";
import {
  DEFAULT_LOCAL_STT_MODEL,
  LocalSpeechModelIdSchema,
  type LocalSpeechModelId,
} from "./models.js";

export interface LocalSpeechProviderConfig {
  modelsDir: string;
  dictationSttModel: LocalSpeechModelId;
}

export type { LocalSpeechModelId };

const DEFAULT_LOCAL_MODELS_SUBDIR = path.join("models", "local-speech");

const LocalSpeechResolutionSchema = z.object({
  modelsDir: z.string().trim().min(1),
  dictationSttModel: LocalSpeechModelIdSchema,
});

export function resolveLocalSpeechConfig(params: {
  renHome: string;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
  dictationEnabled: boolean;
}): LocalSpeechProviderConfig {
  const { renHome, env, persisted, dictationEnabled } = params;
  return LocalSpeechResolutionSchema.parse({
    modelsDir:
      env.REN_DAEMON_LOCAL_MODELS_DIR ??
      persisted.providers?.local?.modelsDir ??
      path.join(renHome, DEFAULT_LOCAL_MODELS_SUBDIR),
    dictationSttModel:
      env.REN_DAEMON_DICTATION_LOCAL_STT_MODEL ??
      (dictationEnabled ? persisted.features?.dictation?.stt?.model : undefined) ??
      DEFAULT_LOCAL_STT_MODEL,
  });
}
