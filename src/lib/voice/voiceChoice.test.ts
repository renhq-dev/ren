import { describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/runtime";
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_VOICE_CONFIG_VIEW,
  NO_VOICE_EDIT,
  VOICE_ENGINE_LABELS,
  voiceChoice,
  type VoiceConfigView,
} from "./voiceConfig";
import {
  hasVoiceSave,
  runVoiceSave,
  VOICE_CHOICE_LABELS,
  VOICE_CHOICES,
  voiceSavePlan,
  type VoiceSavePlan,
} from "./voiceChoice";

const view = (engine: "host" | "gemini"): VoiceConfigView => ({
  engine,
  gemini: { configured: true, source: "saved", hint: "…ABCD", model: DEFAULT_GEMINI_MODEL },
});

describe("voiceChoice", () => {
  it("lists Gemini Live first while a new install still starts on Host", () => {
    expect(VOICE_CHOICES).toEqual(["gemini", "host", "off"]);
    expect(voiceChoice(DEFAULT_VOICE_CONFIG_VIEW.engine, true)).toBe("host");
  });

  it("derives Off only from the host engine with the daemon's dictation confirmed off", () => {
    expect(voiceChoice("host", true)).toBe("host");
    expect(voiceChoice("host", false)).toBe("off");
    expect(voiceChoice("host", null)).toBe("host");
    expect(voiceChoice("gemini", false)).toBe("gemini");
    expect(voiceChoice("gemini", true)).toBe("gemini");
  });

  it("updates voice choice labels on live locale switch without altering persisted choice state", async () => {
    const english = {
      host: VOICE_CHOICE_LABELS.host,
      gemini: VOICE_CHOICE_LABELS.gemini,
      off: VOICE_CHOICE_LABELS.off,
    };
    expect(english).toEqual({ host: "Host", gemini: "Gemini Live", off: "Off" });

    try {
      const switched = await setLocale("en-XA");
      expect(switched.ok).toBe(true);
      expect(VOICE_CHOICE_LABELS.host).not.toBe(english.host);
      expect(VOICE_CHOICE_LABELS.gemini).not.toBe(english.gemini);
      expect(VOICE_CHOICE_LABELS.off).not.toBe(english.off);
      expect(VOICE_ENGINE_LABELS.host).toBe(VOICE_CHOICE_LABELS.host);
      expect(voiceChoice("host", false)).toBe("off");
      expect(voiceSavePlan(view("host"), true, "off", NO_VOICE_EDIT)).toEqual({
        hostDictation: false,
        voice: {},
      });
    } finally {
      await setLocale("en");
    }

    expect({
      host: VOICE_CHOICE_LABELS.host,
      gemini: VOICE_CHOICE_LABELS.gemini,
      off: VOICE_CHOICE_LABELS.off,
    }).toEqual(english);
  });
});

describe("voiceSavePlan", () => {
  it("writes only the daemon flag between Host and Off", () => {
    expect(voiceSavePlan(view("host"), true, "off", NO_VOICE_EDIT)).toEqual({
      hostDictation: false,
      voice: {},
    });
    expect(voiceSavePlan(view("host"), false, "host", NO_VOICE_EDIT)).toEqual({
      hostDictation: true,
      voice: {},
    });
  });

  it("writes the engine and the flag when leaving Gemini, and leaves the flag alone when choosing it", () => {
    expect(voiceSavePlan(view("gemini"), true, "off", NO_VOICE_EDIT)).toEqual({
      hostDictation: false,
      voice: { engine: "host" },
    });
    expect(voiceSavePlan(view("gemini"), false, "host", NO_VOICE_EDIT)).toEqual({
      hostDictation: true,
      voice: { engine: "host" },
    });
    expect(voiceSavePlan(view("host"), false, "gemini", NO_VOICE_EDIT)).toEqual({
      hostDictation: null,
      voice: { engine: "gemini" },
    });
  });

  it("turns host dictation on when leaving Gemini while the daemon's flag is unknown", () => {
    expect(voiceSavePlan(view("gemini"), null, "host", NO_VOICE_EDIT)).toEqual({
      hostDictation: true,
      voice: { engine: "host" },
    });
  });

  it("omits hidden Gemini field edits when saving Host or Off", () => {
    expect(
      voiceSavePlan(view("gemini"), true, "off", { apiKey: "bad key", model: "bad model" }),
    ).toEqual({
      hostDictation: false,
      voice: { engine: "host" },
    });
    expect(voiceSavePlan(view("gemini"), false, "host", { clearKey: true })).toEqual({
      hostDictation: true,
      voice: { engine: "host" },
    });
    expect(hasVoiceSave(voiceSavePlan(view("host"), true, "host", { apiKey: "bad key" }))).toBe(
      false,
    );
  });

  it("is clean when the choice matches what is saved, and keeps Gemini field edits", () => {
    const clean = voiceSavePlan(view("host"), false, "off", NO_VOICE_EDIT);
    expect(hasVoiceSave(clean)).toBe(false);
    expect(hasVoiceSave(voiceSavePlan(view("host"), null, "host", NO_VOICE_EDIT))).toBe(false);
    expect(hasVoiceSave(voiceSavePlan(view("gemini"), false, null, NO_VOICE_EDIT))).toBe(false);
    expect(voiceSavePlan(view("gemini"), true, null, { model: "gemini-live-2" })).toEqual({
      hostDictation: null,
      voice: { gemini: { model: "gemini-live-2" } },
    });
  });
});

describe("runVoiceSave", () => {
  const plan: VoiceSavePlan = { hostDictation: false, voice: { engine: "host" } };

  it("patches the daemon before writing voice.json", async () => {
    const order: string[] = [];
    const result = await runVoiceSave(plan, {
      setHostDictation: async (enabled) => void order.push(`host:${enabled}`),
      saveVoice: async (update) => void order.push(`voice:${update.engine}`),
    });
    expect(result).toEqual({ ok: true });
    expect(order).toEqual(["host:false", "voice:host"]);
  });

  it("stops before voice.json when the daemon refuses, and names the step", async () => {
    const saveVoice = vi.fn(async () => {});
    const result = await runVoiceSave(plan, {
      setHostDictation: async () => {
        throw new Error("read-only");
      },
      saveVoice,
    });
    expect(result).toEqual({ ok: false, problem: "Couldn't turn host dictation off. read-only" });
    expect(saveVoice).not.toHaveBeenCalled();
  });

  it("reports a voice.json failure after the daemon took the flag", async () => {
    const setHostDictation = vi.fn(async () => {});
    const result = await runVoiceSave(plan, {
      setHostDictation,
      saveVoice: async () => {
        throw new Error("Couldn't save voice settings (500).");
      },
    });
    expect(setHostDictation).toHaveBeenCalledWith(false);
    expect(result).toEqual({ ok: false, problem: "Couldn't save voice settings (500)." });
  });

  it("skips writes the plan doesn't need", async () => {
    const setHostDictation = vi.fn(async () => {});
    const saveVoice = vi.fn(async () => {});
    await runVoiceSave({ hostDictation: true, voice: {} }, { setHostDictation, saveVoice });
    expect(saveVoice).not.toHaveBeenCalled();
    await runVoiceSave(
      { hostDictation: null, voice: { engine: "gemini" } },
      { setHostDictation, saveVoice },
    );
    expect(setHostDictation).toHaveBeenCalledTimes(1);
    expect(saveVoice).toHaveBeenCalledTimes(1);
  });
});
