import { describe, expect, it } from "vitest";
import {
  applyDictationConfigUpdate,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_DICTATION_CONFIG_VIEW,
  describeDictationKey,
  editGeminiFields,
  geminiKeyStatus,
  NO_DICTATION_EDIT,
  normalizeStoredDictationConfig,
  parseDictationConfigUpdate,
  parseDictationConfigView,
  parseDictationTestRequest,
  redactDictationConfig,
  resolveDictationTarget,
  usesGemini,
  dictationDraft,
  dictationDraftProblem,
  dictationDraftProblems,
  dictationKeyHint,
  dictationTestRequest,
  dictationUpdateFrom,
  type StoredDictationConfig,
} from "./dictationConfig";

const KEY = "AIzaSyTESTKEY000000SUMA";

describe("normalizeStoredDictationConfig", () => {
  it("defaults to ren", () => {
    expect(normalizeStoredDictationConfig(null)).toEqual({ engine: "host" });
    expect(normalizeStoredDictationConfig("nope")).toEqual({ engine: "host" });
  });

  it("keeps valid Gemini fields and drops engines and fields it doesn't know", () => {
    expect(
      normalizeStoredDictationConfig({
        engine: "gemini",
        gemini: { apiKey: ` ${KEY} `, model: "gemini-3.5-flash", extra: 1 },
        openai: { apiKey: "sk-old" },
      }),
    ).toEqual({ engine: "gemini", gemini: { apiKey: KEY, model: "gemini-3.5-flash" } });
    expect(
      normalizeStoredDictationConfig({ engine: "openai", gemini: { apiKey: "has space" } }),
    ).toEqual({
      engine: "host",
    });
  });
});

describe("parseDictationConfigUpdate", () => {
  it("accepts engine and Gemini fields, where empty strings clear", () => {
    expect(
      parseDictationConfigUpdate({ engine: "gemini", gemini: { apiKey: KEY, model: "" } }),
    ).toEqual({
      engine: "gemini",
      gemini: { apiKey: KEY, model: "" },
    });
    expect(parseDictationConfigUpdate({ gemini: { apiKey: "  " } })).toEqual({
      gemini: { apiKey: "" },
    });
  });

  it("rejects unknown engines, keys, and malformed values", () => {
    expect(parseDictationConfigUpdate({ engine: "openai" })).toBeNull();
    expect(parseDictationConfigUpdate({ custom: {} })).toBeNull();
    expect(parseDictationConfigUpdate({ gemini: { baseUrl: "https://x" } })).toBeNull();
    expect(parseDictationConfigUpdate({ gemini: { apiKey: "two words" } })).toBeNull();
    expect(parseDictationConfigUpdate({ gemini: { model: "bad model" } })).toBeNull();
    expect(parseDictationConfigUpdate([])).toBeNull();
  });
});

describe("applyDictationConfigUpdate", () => {
  const current: StoredDictationConfig = { engine: "gemini", gemini: { apiKey: KEY } };

  it("keeps the saved key when the update omits it", () => {
    expect(applyDictationConfigUpdate(current, { gemini: { model: "gemini-3.5-flash" } })).toEqual({
      engine: "gemini",
      gemini: { apiKey: KEY, model: "gemini-3.5-flash" },
    });
  });

  it("clears the stored model when the update names the default one", () => {
    const update = { gemini: { model: DEFAULT_GEMINI_MODEL } };
    const custom = { apiKey: KEY, model: "gemini-3.5-flash" };
    expect(applyDictationConfigUpdate({ engine: "gemini", gemini: custom }, update)).toEqual(
      current,
    );
    expect(
      applyDictationConfigUpdate({ engine: "gemini", gemini: { model: custom.model } }, update),
    ).toEqual({
      engine: "gemini",
    });
  });

  it("clears a field on an empty string and drops an empty Gemini block", () => {
    expect(applyDictationConfigUpdate(current, { engine: "host", gemini: { apiKey: "" } })).toEqual(
      {
        engine: "host",
      },
    );
  });
});

describe("redactDictationConfig", () => {
  it("shows only the last four characters of a saved key", () => {
    const view = redactDictationConfig({ engine: "gemini", gemini: { apiKey: KEY } });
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
    expect(redactDictationConfig({ engine: "gemini" }, env).gemini).toMatchObject({
      configured: true,
      source: "env",
      hint: "…ABCD",
    });
    expect(
      redactDictationConfig({ engine: "gemini", gemini: { apiKey: KEY } }, env).gemini.hint,
    ).toBe("…SUMA");
  });

  it("hides the hint of a short key", () => {
    expect(dictationKeyHint("abc1234")).toBeUndefined();
    expect(dictationKeyHint("abcd12345")).toBe("…2345");
  });
});

describe("parseDictationConfigView", () => {
  it("carries the out-of-credit flag only for a key that is set", () => {
    const flagged = redactDictationConfig({ engine: "gemini", gemini: { apiKey: KEY } }, {}, true);
    expect(flagged.gemini.outOfCredit).toBe(true);
    expect(parseDictationConfigView(JSON.parse(JSON.stringify(flagged)))).toEqual(flagged);
    expect(
      redactDictationConfig({ engine: "gemini" }, {}, true).gemini.outOfCredit,
    ).toBeUndefined();
  });

  it("round-trips a view and rejects other engines", () => {
    const view = redactDictationConfig({ engine: "gemini", gemini: { apiKey: KEY } });
    expect(parseDictationConfigView(JSON.parse(JSON.stringify(view)))).toEqual(view);
    expect(parseDictationConfigView({ ...view, engine: "custom" })).toBeNull();
    expect(parseDictationConfigView({ engine: "host" })).toBeNull();
  });
});

describe("usesGemini", () => {
  it("needs the Gemini engine and a key", () => {
    const view = redactDictationConfig({ engine: "gemini", gemini: { apiKey: KEY } });
    expect(usesGemini(view)).toBe(true);
    expect(usesGemini({ ...view, engine: "host" })).toBe(false);
    expect(usesGemini(redactDictationConfig({ engine: "gemini" }))).toBe(false);
  });
});

describe("resolveDictationTarget", () => {
  const stored: StoredDictationConfig = { engine: "gemini", gemini: { apiKey: KEY } };

  it("uses the saved key and default model", () => {
    expect(resolveDictationTarget(stored, {})).toEqual({
      apiKey: KEY,
      model: DEFAULT_GEMINI_MODEL,
    });
  });

  it("lets a test override the key and model, and treats an empty key as cleared", () => {
    expect(
      resolveDictationTarget(stored, {}, { apiKey: "AIzaOTHER00000", model: "gemini-3.5-flash" }),
    ).toEqual({
      apiKey: "AIzaOTHER00000",
      model: "gemini-3.5-flash",
    });
    expect(resolveDictationTarget(stored, {}, { apiKey: "" })).toEqual({
      error: "Add a Gemini API key first.",
    });
    expect(
      resolveDictationTarget(stored, { GEMINI_API_KEY: "AIzaENV000000" }, { apiKey: "" }),
    ).toEqual({
      apiKey: "AIzaENV000000",
      model: DEFAULT_GEMINI_MODEL,
    });
  });
});

describe("parseDictationTestRequest", () => {
  it("accepts only a key and model", () => {
    expect(parseDictationTestRequest({ apiKey: KEY, model: "gemini-3.5-flash" })).toEqual({
      apiKey: KEY,
      model: "gemini-3.5-flash",
    });
    expect(parseDictationTestRequest({})).toEqual({});
    expect(parseDictationTestRequest({ engine: "gemini" })).toBeNull();
    expect(parseDictationTestRequest({ apiKey: "bad key" })).toBeNull();
  });
});

describe("Settings edits", () => {
  const view = redactDictationConfig({ engine: "host", gemini: { apiKey: KEY } });

  it("is clean until something differs from the saved settings", () => {
    expect(dictationUpdateFrom(view, NO_DICTATION_EDIT)).toEqual({});
    expect(dictationUpdateFrom(view, { engine: "host", model: DEFAULT_GEMINI_MODEL })).toEqual({});
    expect(dictationUpdateFrom(view, { engine: "gemini" })).toEqual({ engine: "gemini" });
  });

  it("sends a key only when typed, or empty when clearing a saved one", () => {
    expect(dictationUpdateFrom(view, { engine: "gemini", apiKey: " AIzaNEW000000 " })).toEqual({
      engine: "gemini",
      gemini: { apiKey: "AIzaNEW000000" },
    });
    expect(dictationUpdateFrom(view, { clearKey: true })).toEqual({ gemini: { apiKey: "" } });
    expect(dictationUpdateFrom(DEFAULT_DICTATION_CONFIG_VIEW, { clearKey: true })).toEqual({});
  });

  it("drops a field when its patch value is undefined", () => {
    const edit = editGeminiFields(
      { engine: "gemini", clearKey: true },
      { apiKey: "AIzaX", clearKey: undefined },
    );
    expect(edit).toEqual({ engine: "gemini", apiKey: "AIzaX" });
  });

  it("explains the key state and validates fields", () => {
    const draft = dictationDraft(view, { engine: "gemini" });
    expect(describeDictationKey(view, draft)).toBe("Saved (…SUMA)");
    expect(describeDictationKey(view, { ...draft, clearKey: true })).toBe("Removed when you save");
    expect(describeDictationKey(view, { ...draft, apiKey: "AIza" })).toBeNull();
    expect(describeDictationKey(DEFAULT_DICTATION_CONFIG_VIEW, draft)).toBeNull();
    expect(
      describeDictationKey(
        redactDictationConfig({ engine: "gemini" }, { GEMINI_API_KEY: KEY }),
        draft,
      ),
    ).toBe("Using GEMINI_API_KEY from the environment");
    expect(dictationDraftProblem({ ...draft, model: "bad model" })).toMatch(/^Model/);
    expect(dictationDraftProblem({ ...draft, apiKey: "two words" })).toMatch(/^API keys/);
    expect(dictationDraftProblems({ ...draft, model: "bad model", apiKey: "two words" })).toEqual({
      model: "Model names use letters, numbers, and . _ : / - only.",
      apiKey: "API keys can't contain spaces.",
    });
    expect(dictationDraftProblems({ ...draft, engine: "host", model: "bad model" })).toEqual({
      model: null,
      apiKey: null,
    });
    expect(dictationTestRequest({ ...draft, clearKey: true })).toEqual({
      apiKey: "",
      model: DEFAULT_GEMINI_MODEL,
    });
  });

  it("tests the default model once a custom model is cleared", () => {
    const custom = redactDictationConfig({
      engine: "gemini",
      gemini: { apiKey: KEY, model: "gemini-3.5-pro" },
    });
    const draft = dictationDraft(custom, { model: "" });
    expect(dictationTestRequest(draft)).toEqual({ model: DEFAULT_GEMINI_MODEL });
    expect(dictationUpdateFrom(custom, { model: "" })).toEqual({ gemini: { model: "" } });
  });
});

describe("geminiKeyStatus", () => {
  const none = redactDictationConfig({ engine: "gemini" });
  const saved = redactDictationConfig({ engine: "gemini", gemini: { apiKey: KEY } });
  const depleted = redactDictationConfig({ engine: "gemini", gemini: { apiKey: KEY } }, {}, true);
  const draft = (view: typeof none, edit = {}) => dictationDraft(view, edit);

  it("flags Gemini with no typed, saved, or environment key as falling back to the host", () => {
    expect(geminiKeyStatus(none, draft(none))).toBe("no-key");
    expect(geminiKeyStatus(none, draft(none, { apiKey: "AIzaNEW000000" }))).toBeNull();
    expect(geminiKeyStatus(saved, draft(saved))).toBeNull();
    const env = redactDictationConfig({ engine: "gemini" }, { GEMINI_API_KEY: KEY });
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
