import type { SpeechSettings, SpeechSettingsPatch } from "@ren/protocol/speech/rpc-schemas";

import {
  PersistedConfigSchema,
  SpeechSttConfigSchema,
  type PersistedConfig,
} from "../persisted-config.js";
import { resolveDictationEnabled, resolveSpeechConfig } from "./speech-config-resolver.js";
import type { SpeechService } from "./speech-runtime.js";
import { LocalSpeechModelIdSchema } from "./providers/local/models.js";

interface SpeechRead {
  features: SpeechSettings;
  envOverrides: Record<string, string>;
}

// Owns the wire boundary for speech: env provenance and patch semantics.
export interface SpeechSettingsOwner {
  read(persisted: PersistedConfig): SpeechRead;
  /** Resolves once the speech services run with the new settings. */
  apply(persisted: PersistedConfig): Promise<void>;
}

export function createSpeechSettingsOwner(params: {
  renHome: string;
  env: NodeJS.ProcessEnv;
  speechService: Pick<SpeechService, "reconfigure">;
}): SpeechSettingsOwner {
  const { renHome, env, speechService } = params;
  return {
    read: (persisted) => readSpeechSettings(persisted, env),
    apply: async (persisted) => {
      await speechService.reconfigure({
        speechConfig: resolveSpeechConfig({ renHome, env, persisted }),
      });
    },
  };
}

export function readSpeechSettings(persisted: PersistedConfig, env: NodeJS.ProcessEnv): SpeechRead {
  const envOverrides: Record<string, string> = {};
  const recordOverride = (path: string, name: string) => {
    if (env[name]?.trim()) envOverrides[path] = name;
  };
  recordOverride("features.dictation.enabled", "REN_DAEMON_DICTATION_ENABLED");
  recordOverride("features.dictation.stt.model", "REN_DAEMON_DICTATION_LOCAL_STT_MODEL");

  const model = persisted.features?.dictation?.stt?.model;
  return {
    features: {
      dictation: {
        enabled: resolveDictationEnabled({ persisted, env }),
        stt: model === undefined ? {} : { model },
      },
    },
    envOverrides,
  };
}

function mergeFields(current: Record<string, unknown> | undefined, patch: Record<string, unknown>) {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) delete next[key];
    else next[key] = typeof value === "string" ? value.trim() : value;
  }
  return next;
}

function mergeSttSite(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
) {
  const site = SpeechSttConfigSchema.parse(mergeFields(current, patch));
  if (site.model !== undefined && !LocalSpeechModelIdSchema.safeParse(site.model).success) {
    throw new Error(`Unknown local speech-to-text model: ${site.model}`);
  }
  return site;
}

export function mergeSpeechSettingsPatch(
  persisted: PersistedConfig,
  patch: SpeechSettingsPatch,
): PersistedConfig {
  const features = { ...persisted.features };
  if (patch.dictation) {
    const { stt, ...rest } = patch.dictation;
    const next = mergeFields(features.dictation, rest);
    if (stt) next.stt = mergeSttSite(features.dictation?.stt, stt);
    features.dictation = PersistedConfigSchema.shape.features.unwrap().shape.dictation.parse(next);
  }
  return { ...persisted, features };
}
