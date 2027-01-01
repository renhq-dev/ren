import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import {
  VOICE_ENGINE_LABELS,
  voiceChoice,
  voiceUpdateFrom,
  type VoiceChoice,
  type VoiceConfigUpdate,
  type VoiceConfigView,
  type VoiceEdit,
  type VoiceEngine,
} from "./voiceConfig";

export const VOICE_CHOICES: readonly VoiceChoice[] = ["gemini", "host", "off"];

export const VOICE_CHOICE_LABELS: Readonly<Record<VoiceChoice, string>> = {
  get host() {
    return VOICE_ENGINE_LABELS.host;
  },
  get gemini() {
    return VOICE_ENGINE_LABELS.gemini;
  },
  get off() {
    return t("composer.dictation.choice.off");
  },
};

export function choiceEngine(choice: VoiceChoice): VoiceEngine {
  return choice === "off" ? "host" : choice;
}

export interface VoiceSavePlan {
  hostDictation: boolean | null;
  voice: VoiceConfigUpdate;
}

export function voiceSavePlan(
  view: VoiceConfigView,
  hostDictation: boolean | null,
  choice: VoiceChoice | null,
  edit: VoiceEdit,
): VoiceSavePlan {
  const chosen = choice ?? voiceChoice(view.engine, hostDictation);
  if (chosen === "gemini") {
    return {
      hostDictation: null,
      voice: voiceUpdateFrom(view, { ...edit, engine: "gemini" }),
    };
  }
  const voice = voiceUpdateFrom(view, { engine: choiceEngine(chosen) });
  const wanted = chosen === "host";
  const unchanged = hostDictation === null ? chosen === view.engine : wanted === hostDictation;
  return { hostDictation: unchanged ? null : wanted, voice };
}

export function hasVoiceSave(plan: VoiceSavePlan): boolean {
  return plan.hostDictation !== null || Object.keys(plan.voice).length > 0;
}

type VoiceSaveResult = { ok: true } | { ok: false; problem: string };

export async function runVoiceSave(
  plan: VoiceSavePlan,
  io: {
    setHostDictation: (enabled: boolean) => Promise<void>;
    saveVoice: (update: VoiceConfigUpdate) => Promise<unknown>;
  },
): Promise<VoiceSaveResult> {
  const enabled = plan.hostDictation;
  if (enabled !== null) {
    try {
      await io.setHostDictation(enabled);
    } catch (err) {
      return {
        ok: false,
        problem: t(
          enabled
            ? "composer.dictation.hostDictationEnableFailed"
            : "composer.dictation.hostDictationDisableFailed",
          { error: errorText(err) },
        ),
      };
    }
  }
  if (Object.keys(plan.voice).length === 0) return { ok: true };
  try {
    await io.saveVoice(plan.voice);
    return { ok: true };
  } catch (err) {
    return { ok: false, problem: err instanceof Error ? err.message : String(err) };
  }
}
