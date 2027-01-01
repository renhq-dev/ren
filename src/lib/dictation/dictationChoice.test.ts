import { describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/runtime";
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_DICTATION_CONFIG_VIEW,
  NO_DICTATION_EDIT,
  DICTATION_ENGINE_LABELS,
  dictationChoice,
  type DictationConfigView,
} from "./dictationConfig";
import {
  hasDictationSave,
  runDictationSave,
  DICTATION_CHOICE_LABELS,
  DICTATION_CHOICES,
  dictationSavePlan,
  type DictationSavePlan,
} from "./dictationChoice";

const view = (engine: "host" | "gemini"): DictationConfigView => ({
  engine,
  gemini: { configured: true, source: "saved", hint: "…ABCD", model: DEFAULT_GEMINI_MODEL },
});

describe("dictationChoice", () => {
  it("lists Gemini Live first while a new install still starts on Host", () => {
    expect(DICTATION_CHOICES).toEqual(["gemini", "host", "off"]);
    expect(dictationChoice(DEFAULT_DICTATION_CONFIG_VIEW.engine, true)).toBe("host");
  });

  it("derives Off only from the host engine with the daemon's dictation confirmed off", () => {
    expect(dictationChoice("host", true)).toBe("host");
    expect(dictationChoice("host", false)).toBe("off");
    expect(dictationChoice("host", null)).toBe("host");
    expect(dictationChoice("gemini", false)).toBe("gemini");
    expect(dictationChoice("gemini", true)).toBe("gemini");
  });

  it("updates dictation choice labels on live locale switch without altering persisted choice state", async () => {
    const english = {
      host: DICTATION_CHOICE_LABELS.host,
      gemini: DICTATION_CHOICE_LABELS.gemini,
      off: DICTATION_CHOICE_LABELS.off,
    };
    expect(english).toEqual({ host: "Host", gemini: "Gemini Live", off: "Off" });

    try {
      const switched = await setLocale("en-XA");
      expect(switched.ok).toBe(true);
      expect(DICTATION_CHOICE_LABELS.host).not.toBe(english.host);
      expect(DICTATION_CHOICE_LABELS.gemini).not.toBe(english.gemini);
      expect(DICTATION_CHOICE_LABELS.off).not.toBe(english.off);
      expect(DICTATION_ENGINE_LABELS.host).toBe(DICTATION_CHOICE_LABELS.host);
      expect(dictationChoice("host", false)).toBe("off");
      expect(dictationSavePlan(view("host"), true, "off", NO_DICTATION_EDIT)).toEqual({
        hostDictation: false,
        update: {},
      });
    } finally {
      await setLocale("en");
    }

    expect({
      host: DICTATION_CHOICE_LABELS.host,
      gemini: DICTATION_CHOICE_LABELS.gemini,
      off: DICTATION_CHOICE_LABELS.off,
    }).toEqual(english);
  });
});

describe("dictationSavePlan", () => {
  it("writes only the daemon flag between Host and Off", () => {
    expect(dictationSavePlan(view("host"), true, "off", NO_DICTATION_EDIT)).toEqual({
      hostDictation: false,
      update: {},
    });
    expect(dictationSavePlan(view("host"), false, "host", NO_DICTATION_EDIT)).toEqual({
      hostDictation: true,
      update: {},
    });
  });

  it("writes the engine and the flag when leaving Gemini, and leaves the flag alone when choosing it", () => {
    expect(dictationSavePlan(view("gemini"), true, "off", NO_DICTATION_EDIT)).toEqual({
      hostDictation: false,
      update: { engine: "host" },
    });
    expect(dictationSavePlan(view("gemini"), false, "host", NO_DICTATION_EDIT)).toEqual({
      hostDictation: true,
      update: { engine: "host" },
    });
    expect(dictationSavePlan(view("host"), false, "gemini", NO_DICTATION_EDIT)).toEqual({
      hostDictation: null,
      update: { engine: "gemini" },
    });
  });

  it("turns host dictation on when leaving Gemini while the daemon's flag is unknown", () => {
    expect(dictationSavePlan(view("gemini"), null, "host", NO_DICTATION_EDIT)).toEqual({
      hostDictation: true,
      update: { engine: "host" },
    });
  });

  it("omits hidden Gemini field edits when saving Host or Off", () => {
    expect(
      dictationSavePlan(view("gemini"), true, "off", { apiKey: "bad key", model: "bad model" }),
    ).toEqual({
      hostDictation: false,
      update: { engine: "host" },
    });
    expect(dictationSavePlan(view("gemini"), false, "host", { clearKey: true })).toEqual({
      hostDictation: true,
      update: { engine: "host" },
    });
    expect(
      hasDictationSave(dictationSavePlan(view("host"), true, "host", { apiKey: "bad key" })),
    ).toBe(false);
  });

  it("is clean when the choice matches what is saved, and keeps Gemini field edits", () => {
    const clean = dictationSavePlan(view("host"), false, "off", NO_DICTATION_EDIT);
    expect(hasDictationSave(clean)).toBe(false);
    expect(hasDictationSave(dictationSavePlan(view("host"), null, "host", NO_DICTATION_EDIT))).toBe(
      false,
    );
    expect(
      hasDictationSave(dictationSavePlan(view("gemini"), false, null, NO_DICTATION_EDIT)),
    ).toBe(false);
    expect(dictationSavePlan(view("gemini"), true, null, { model: "gemini-live-2" })).toEqual({
      hostDictation: null,
      update: { gemini: { model: "gemini-live-2" } },
    });
  });
});

describe("runDictationSave", () => {
  const plan: DictationSavePlan = { hostDictation: false, update: { engine: "host" } };

  it("patches the daemon before writing voice.json", async () => {
    const order: string[] = [];
    const result = await runDictationSave(plan, {
      setHostDictation: async (enabled) => void order.push(`host:${enabled}`),
      saveDictation: async (update) => void order.push(`dictation:${update.engine}`),
    });
    expect(result).toEqual({ ok: true });
    expect(order).toEqual(["host:false", "dictation:host"]);
  });

  it("stops before voice.json when the daemon refuses, and names the step", async () => {
    const saveDictation = vi.fn(async () => {});
    const result = await runDictationSave(plan, {
      setHostDictation: async () => {
        throw new Error("read-only");
      },
      saveDictation,
    });
    expect(result).toEqual({ ok: false, problem: "Couldn't turn host dictation off. read-only" });
    expect(saveDictation).not.toHaveBeenCalled();
  });

  it("reports a voice.json failure after the daemon took the flag", async () => {
    const setHostDictation = vi.fn(async () => {});
    const result = await runDictationSave(plan, {
      setHostDictation,
      saveDictation: async () => {
        throw new Error("Couldn't save voice settings (500).");
      },
    });
    expect(setHostDictation).toHaveBeenCalledWith(false);
    expect(result).toEqual({ ok: false, problem: "Couldn't save voice settings (500)." });
  });

  it("skips writes the plan doesn't need", async () => {
    const setHostDictation = vi.fn(async () => {});
    const saveDictation = vi.fn(async () => {});
    await runDictationSave(
      { hostDictation: true, update: {} },
      { setHostDictation, saveDictation },
    );
    expect(saveDictation).not.toHaveBeenCalled();
    await runDictationSave(
      { hostDictation: null, update: { engine: "gemini" } },
      { setHostDictation, saveDictation },
    );
    expect(setHostDictation).toHaveBeenCalledTimes(1);
    expect(saveDictation).toHaveBeenCalledTimes(1);
  });
});
