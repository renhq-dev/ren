import path from "node:path";

import { describe, expect, test } from "vitest";

import { PersistedConfigSchema } from "../persisted-config.js";
import { resolveSpeechConfig } from "./speech-config-resolver.js";

describe("resolveSpeechConfig", () => {
  test("turns dictation on with the default local model", () => {
    expect(
      resolveSpeechConfig({
        renHome: "/tmp/ren-home",
        env: {},
        persisted: PersistedConfigSchema.parse({}),
      }),
    ).toEqual({
      dictationEnabled: true,
      local: {
        modelsDir: path.join("/tmp/ren-home", "models", "local-speech"),
        dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
      },
    });
  });

  test("environment settings win over the saved dictation settings", () => {
    const persisted = PersistedConfigSchema.parse({
      providers: { local: { modelsDir: "/tmp/saved-models" } },
      features: {
        dictation: {
          enabled: false,
          stt: { provider: "local", model: "parakeet-tdt-0.6b-v2-int8" },
        },
      },
    });

    expect(
      resolveSpeechConfig({
        renHome: "/tmp/ren-home",
        env: {
          REN_DAEMON_DICTATION_ENABLED: "1",
          REN_DAEMON_DICTATION_LOCAL_STT_MODEL: "parakeet-tdt-0.6b-v3-int8",
          REN_DAEMON_LOCAL_MODELS_DIR: "/tmp/models",
        },
        persisted,
      }),
    ).toEqual({
      dictationEnabled: true,
      local: { modelsDir: "/tmp/models", dictationSttModel: "parakeet-tdt-0.6b-v3-int8" },
    });
  });

  test("ignores the saved model while dictation is off", () => {
    const result = resolveSpeechConfig({
      renHome: "/tmp/ren-home",
      env: {},
      persisted: PersistedConfigSchema.parse({
        features: { dictation: { enabled: false, stt: { model: "not-in-the-catalog" } } },
      }),
    });

    expect(result.dictationEnabled).toBe(false);
    expect(result.local.dictationSttModel).toBe("parakeet-tdt-0.6b-v2-int8");
  });
});
