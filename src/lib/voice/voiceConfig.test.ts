import { describe, expect, it } from "vitest";
import {
  applyVoiceConfigUpdate,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_VOICE_CONFIG_VIEW,
  describeVoiceKey,
  editGeminiFields,
  geminiKeyStatus,
  NO_VOICE_EDIT,
  normalizeStoredVoiceConfig,
  parseVoiceConfigUpdate,
  parseVoiceConfigView,
  parseVoiceTestRequest,
  redactVoiceConfig,
  resolveVoiceTarget,
  usesGemini,
  voiceDraft,
  voiceDraftProblem,
  voiceDraftProblems,
  voiceKeyHint,
  voiceTestRequest,
  voiceUpdateFrom,
  type StoredVoiceConfig,
} from "./voiceConfig";

const KEY = "AIzaSyTESTKEY000000SUMA";

describe("normalizeStoredVoiceConfig", () => {
  it("defaults to ren", () => {
    expect(normalizeStoredVoiceConfig(null)).toEqual({ engine: "host" });
    expect(normalizeStoredVoiceConfig("nope")).toEqual({ engine: "host" });
  });

  it("keeps valid Gemini fields and drops engines and fields it doesn't know", () => {
    expect(
      normalizeStoredVoiceConfig({
        engine: "gemini",
        gemini: { apiKey: ` ${KEY} `, model: "gemini-3.5-flash", extra: 1 },
        openai: { apiKey: "sk-old" },
      }),
    ).toEqual({ engine: "gemini", gemini: { apiKey: KEY, model: "gemini-3.5-flash" } });
    expect(
      normalizeStoredVoiceConfig({ engine: "openai", gemini: { apiKey: "has space" } }),
    ).toEqual({
      engine: "host",
    });
  });
});

describe("parseVoiceConfigUpdate", () => {
  it("accepts engine and Gemini fields, where empty strings clear", () => {
    expect(
      parseVoiceConfigUpdate({ engine: "gemini", gemini: { apiKey: KEY, model: "" } }),
    ).toEqual({
      engine: "gemini",
      gemini: { apiKey: KEY, model: "" },
    });
    expect(parseVoiceConfigUpdate({ gemini: { apiKey: "  " } })).toEqual({
      gemini: { apiKey: "" },
    });
  });

  it("rejects unknown engines, keys, and malformed values", () => {
    expect(parseVoiceConfigUpdate({ engine: "openai" })).toBeNull();
    expect(parseVoiceConfigUpdate({ custom: {} })).toBeNull();
    expect(parseVoiceConfigUpdate({ gemini: { baseUrl: "https://x" } })).toBeNull();
    expect(parseVoiceConfigUpdate({ gemini: { apiKey: "two words" } })).toBeNull();
    expect(parseVoiceConfigUpdate({ gemini: { model: "bad model" } })).toBeNull();
    expect(parseVoiceConfigUpdate([])).toBeNull();
  });
});

describe("applyVoiceConfigUpdate", () => {
  const current: StoredVoiceConfig = { engine: "gemini", gemini: { apiKey: KEY } };

  it("keeps the saved key when the update omits it", () => {
    expect(applyVoiceConfigUpdate(current, { gemini: { model: "gemini-3.5-flash" } })).toEqual({
      engine: "gemini",
      gemini: { apiKey: KEY, model: "gemini-3.5-flash" },
    });
  });

  it("clears the stored model when the update names the default one", () => {
    const update = { gemini: { model: DEFAULT_GEMINI_MODEL } };
    const custom = { apiKey: KEY, model: "gemini-3.5-flash" };
    expect(applyVoiceConfigUpdate({ engine: "gemini", gemini: custom }, update)).toEqual(current);
    expect(
      applyVoiceConfigUpdate({ engine: "gemini", gemini: { model: custom.model } }, update),
    ).toEqual({
      engine: "gemini",
    });
  });

  it("clears a field on an empty string and drops an empty Gemini block", () => {
    expect(applyVoiceConfigUpdate(current, { engine: "host", gemini: { apiKey: "" } })).toEqual({
      engine: "host",
    });
  });
});

describe("redactVoiceConfig", () => {
  it("shows only the last four characters of a saved key", () => {
    const view = redactVoiceConfig({ engine: "gemini", gemini: { apiKey: KEY } });
    expect(view.gemini).toEqual({
      configured: true,
      source: "saved",
      hint: "…SUMA",
      model: DEFAULT_GEMINI_MODEL,
    });
    expect(JSON.stringify(view)).not.toContain(KEY);
  });

  it("falls back to GEMINI_API_KEY and prefers a saved key over it", () => {
    const env = { GEMINI_API_KEY: "AIzaENVKEY0000ABCD" };
    expect(redactVoiceConfig({ engine: "gemini" }, env).gemini).toMatchObject({
      configured: true,
      source: "env",
      hint: "…ABCD",
    });
    expect(redactVoiceConfig({ engine: "gemini", gemini: { apiKey: KEY } }, env).gemini.hint).toBe(
      "…SUMA",
    );
  });

  it("hides the hint of a short key", () => {
    expect(voiceKeyHint("abc1234")).toBeUndefined();
    expect(voiceKeyHint("abcd12345")).toBe("…2345");
  });
});

describe("parseVoiceConfigView", () => {
  it("carries the out-of-credit flag only for a key that is set", () => {
    const flagged = redactVoiceConfig({ engine: "gemini", gemini: { apiKey: KEY } }, {}, true);
    expect(flagged.gemini.outOfCredit).toBe(true);
    expect(parseVoiceConfigView(JSON.parse(JSON.stringify(flagged)))).toEqual(flagged);
    expect(redactVoiceConfig({ engine: "gemini" }, {}, true).gemini.outOfCredit).toBeUndefined();
  });

  it("round-trips a view and rejects other engines", () => {
    const view = redactVoiceConfig({ engine: "gemini", gemini: { apiKey: KEY } });
    expect(parseVoiceConfigView(JSON.parse(JSON.stringify(view)))).toEqual(view);
    expect(parseVoiceConfigView({ ...view, engine: "custom" })).toBeNull();
    expect(parseVoiceConfigView({ engine: "host" })).toBeNull();
  });
});

describe("usesGemini", () => {
  it("needs the Gemini engine and a key", () => {
    const view = redactVoiceConfig({ engine: "gemini", gemini: { apiKey: KEY } });
    expect(usesGemini(view)).toBe(true);
    expect(usesGemini({ ...view, engine: "host" })).toBe(false);
    expect(usesGemini(redactVoiceConfig({ engine: "gemini" }))).toBe(false);
  });
});

describe("resolveVoiceTarget", () => {
  const stored: StoredVoiceConfig = { engine: "gemini", gemini: { apiKey: KEY } };

  it("uses the saved key and default model", () => {
    expect(resolveVoiceTarget(stored, {})).toEqual({ apiKey: KEY, model: DEFAULT_GEMINI_MODEL });
  });

  it("lets a test override the key and model, and treats an empty key as cleared", () => {
    expect(
      resolveVoiceTarget(stored, {}, { apiKey: "AIzaOTHER00000", model: "gemini-3.5-flash" }),
    ).toEqual({
      apiKey: "AIzaOTHER00000",
      model: "gemini-3.5-flash",
    });
    expect(resolveVoiceTarget(stored, {}, { apiKey: "" })).toEqual({
      error: "Add a Gemini API key first.",
    });
    expect(resolveVoiceTarget(stored, { GEMINI_API_KEY: "AIzaENV000000" }, { apiKey: "" })).toEqual(
      {
        apiKey: "AIzaENV000000",
        model: DEFAULT_GEMINI_MODEL,
      },
    );
  });
});

describe("parseVoiceTestRequest", () => {
  it("accepts only a key and model", () => {
    expect(parseVoiceTestRequest({ apiKey: KEY, model: "gemini-3.5-flash" })).toEqual({
      apiKey: KEY,
      model: "gemini-3.5-flash",
    });
    expect(parseVoiceTestRequest({})).toEqual({});
    expect(parseVoiceTestRequest({ engine: "gemini" })).toBeNull();
    expect(parseVoiceTestRequest({ apiKey: "bad key" })).toBeNull();
  });
});

describe("Settings edits", () => {
  const view = redactVoiceConfig({ engine: "host", gemini: { apiKey: KEY } });

  it("is clean until something differs from the saved settings", () => {
    expect(voiceUpdateFrom(view, NO_VOICE_EDIT)).toEqual({});
    expect(voiceUpdateFrom(view, { engine: "host", model: DEFAULT_GEMINI_MODEL })).toEqual({});
    expect(voiceUpdateFrom(view, { engine: "gemini" })).toEqual({ engine: "gemini" });
  });

  it("sends a key only when typed, or empty when clearing a saved one", () => {
    expect(voiceUpdateFrom(view, { engine: "gemini", apiKey: " AIzaNEW000000 " })).toEqual({
      engine: "gemini",
      gemini: { apiKey: "AIzaNEW000000" },
    });
    expect(voiceUpdateFrom(view, { clearKey: true })).toEqual({ gemini: { apiKey: "" } });
    expect(voiceUpdateFrom(DEFAULT_VOICE_CONFIG_VIEW, { clearKey: true })).toEqual({});
  });

  it("drops a field when its patch value is undefined", () => {
    const edit = editGeminiFields(
      { engine: "gemini", clearKey: true },
      { apiKey: "AIzaX", clearKey: undefined },
    );
    expect(edit).toEqual({ engine: "gemini", apiKey: "AIzaX" });
  });

  it("explains the key state and validates fields", () => {
    const draft = voiceDraft(view, { engine: "gemini" });
    expect(describeVoiceKey(view, draft)).toBe("Saved (…SUMA)");
    expect(describeVoiceKey(view, { ...draft, clearKey: true })).toBe("Removed when you save");
    expect(describeVoiceKey(view, { ...draft, apiKey: "AIza" })).toBeNull();
    expect(describeVoiceKey(DEFAULT_VOICE_CONFIG_VIEW, draft)).toBeNull();
    expect(
      describeVoiceKey(redactVoiceConfig({ engine: "gemini" }, { GEMINI_API_KEY: KEY }), draft),
    ).toBe("Using GEMINI_API_KEY from the environment");
    expect(voiceDraftProblem({ ...draft, model: "bad model" })).toMatch(/^Model/);
    expect(voiceDraftProblem({ ...draft, apiKey: "two words" })).toMatch(/^API keys/);
    expect(voiceDraftProblems({ ...draft, model: "bad model", apiKey: "two words" })).toEqual({
      model: "Model names use letters, numbers, and . _ : / - only.",
      apiKey: "API keys can't contain spaces.",
    });
    expect(voiceDraftProblems({ ...draft, engine: "host", model: "bad model" })).toEqual({
      model: null,
      apiKey: null,
    });
    expect(voiceTestRequest({ ...draft, clearKey: true })).toEqual({
      apiKey: "",
      model: DEFAULT_GEMINI_MODEL,
    });
  });

  it("tests the default model once a custom model is cleared", () => {
    const custom = redactVoiceConfig({
      engine: "gemini",
      gemini: { apiKey: KEY, model: "gemini-3.5-pro" },
    });
    const draft = voiceDraft(custom, { model: "" });
    expect(voiceTestRequest(draft)).toEqual({ model: DEFAULT_GEMINI_MODEL });
    expect(voiceUpdateFrom(custom, { model: "" })).toEqual({ gemini: { model: "" } });
  });
});

describe("geminiKeyStatus", () => {
  const none = redactVoiceConfig({ engine: "gemini" });
  const saved = redactVoiceConfig({ engine: "gemini", gemini: { apiKey: KEY } });
  const depleted = redactVoiceConfig({ engine: "gemini", gemini: { apiKey: KEY } }, {}, true);
  const draft = (view: typeof none, edit = {}) => voiceDraft(view, edit);

  it("flags Gemini with no typed, saved, or environment key as falling back to the host", () => {
    expect(geminiKeyStatus(none, draft(none))).toBe("no-key");
    expect(geminiKeyStatus(none, draft(none, { apiKey: "AIzaNEW000000" }))).toBeNull();
    expect(geminiKeyStatus(saved, draft(saved))).toBeNull();
    const env = redactVoiceConfig({ engine: "gemini" }, { GEMINI_API_KEY: KEY });
    expect(geminiKeyStatus(env, draft(env))).toBeNull();
  });

  it("leaves a pending clear to its own hint, since an environment key may still answer", () => {
    expect(geminiKeyStatus(saved, draft(saved, { clearKey: true }))).toBeNull();
  });

  it("keeps out of credit and no key apart", () => {
    expect(geminiKeyStatus(depleted, draft(depleted))).toBe("out-of-credit");
    expect(geminiKeyStatus(depleted, draft(depleted, { apiKey: "AIzaNEW000000" }))).toBeNull();
    expect(geminiKeyStatus(depleted, draft(depleted, { clearKey: true }))).toBeNull();
  });
});
