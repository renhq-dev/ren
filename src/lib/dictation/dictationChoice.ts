import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import {
  DICTATION_ENGINE_LABELS,
  dictationChoice,
  dictationUpdateFrom,
  type DictationChoice,
  type DictationConfigUpdate,
  type DictationConfigView,
  type DictationEdit,
  type DictationEngine,
} from "./dictationConfig";

export const DICTATION_CHOICES: readonly DictationChoice[] = ["gemini", "host", "off"];

export const DICTATION_CHOICE_LABELS: Readonly<Record<DictationChoice, string>> = {
  get host() {
    return DICTATION_ENGINE_LABELS.host;
  },
  get gemini() {
    return DICTATION_ENGINE_LABELS.gemini;
  },
  get off() {
    return t("composer.dictation.choice.off");
  },
};

export function choiceEngine(choice: DictationChoice): DictationEngine {
  return choice === "off" ? "host" : choice;
}

export interface DictationSavePlan {
  hostDictation: boolean | null;
  update: DictationConfigUpdate;
}

export function dictationSavePlan(
  view: DictationConfigView,
  hostDictation: boolean | null,
  choice: DictationChoice | null,
  edit: DictationEdit,
): DictationSavePlan {
  const chosen = choice ?? dictationChoice(view.engine, hostDictation);
  if (chosen === "gemini") {
    return {
      hostDictation: null,
      update: dictationUpdateFrom(view, { ...edit, engine: "gemini" }),
    };
  }
  const update = dictationUpdateFrom(view, { engine: choiceEngine(chosen) });
  const wanted = chosen === "host";
  const unchanged = hostDictation === null ? chosen === view.engine : wanted === hostDictation;
  return { hostDictation: unchanged ? null : wanted, update };
}

export function hasDictationSave(plan: DictationSavePlan): boolean {
  return plan.hostDictation !== null || Object.keys(plan.update).length > 0;
}

type DictationSaveResult = { ok: true } | { ok: false; problem: string };

export async function runDictationSave(
  plan: DictationSavePlan,
  io: {
    setHostDictation: (enabled: boolean) => Promise<void>;
    saveDictation: (update: DictationConfigUpdate) => Promise<unknown>;
  },
): Promise<DictationSaveResult> {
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
  if (Object.keys(plan.update).length === 0) return { ok: true };
  try {
    await io.saveDictation(plan.update);
    return { ok: true };
  } catch (err) {
    return { ok: false, problem: err instanceof Error ? err.message : String(err) };
  }
}
