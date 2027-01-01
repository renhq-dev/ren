import { createMemo, createSignal, untrack } from "solid-js";
import { createAction } from "../actionStatus";
import { t } from "../i18n/runtime";
import { createArmConfirm } from "../interaction/confirm";
import { bindObserver } from "../interaction/reactive";
import { createDelayedPending } from "../pending";
import { reconcilePinnedSpeechModels, type PinnedSpeechModelsState } from "./systemAdmin";
import type { SystemStore } from "./systemStore";
import {
  DEFAULT_GEMINI_MODEL,
  editGeminiFields,
  geminiKeyStatus,
  NO_VOICE_EDIT,
  VOICE_ENGINE_LABELS,
  voiceDraft,
  voiceDraftProblem,
  voiceDraftProblems,
  voiceTestRequest,
  voiceChoice,
  type VoiceChoice,
  type VoiceConfigView,
  type VoiceDraft,
  type VoiceEdit,
  type GeminiFieldsEdit,
  type VoiceTestResult,
} from "../voice/voiceConfig";
import { choiceEngine, hasVoiceSave, runVoiceSave, voiceSavePlan } from "../voice/voiceChoice";
import { getVoiceConfigStore, type VoiceConfigStore } from "../voice/voiceConfigStore";
import { createDirtyGuard, useCloseGuard, type RegisterCloseGuard } from "./settingsDirtyGuard";

export function createSpeechModelsController(props: {
  store: SystemStore;
  connected: boolean;
  onReleaseDelete?: () => void;
}) {
  const store = untrack(() => props.store);
  const deletion = createArmConfirm({
    resetKey: () => props.connected,
    onConfirm: (id) => {
      const model = store.models()?.find((entry) => entry.id === id);
      if (!model) return;
      if (model.inUse) props.onReleaseDelete?.();
      void store.deleteModel(model);
    },
  });
  const models = () => store.models() ?? [];
  const split = createMemo<PinnedSpeechModelsState>((prev) =>
    reconcilePinnedSpeechModels(prev, models()),
  );
  const empty = () => !store.dictation() && models().length === 0;
  return { store, deletion, models, split, empty };
}
export interface GeminiFormProps {
  voice: VoiceConfigStore;
  view: VoiceConfigView;
  draft: VoiceDraft;
  busy: boolean;
  hostFallback: boolean;
  onFields: (patch: GeminiFieldsEdit) => void;
}

export function createGeminiFormController(props: GeminiFormProps) {
  const saved = () => props.view.gemini;
  const [result, setResult] = createSignal<VoiceTestResult | null>(null);
  const testing = createAction(async (isCurrent) => {
    const request = voiceTestRequest(props.draft);
    setResult(null);
    const outcome = await props.voice.test(request);
    if (!isCurrent()) return false;
    setResult(outcome);
    return outcome.ok;
  });
  const testedFields = createMemo(() =>
    JSON.stringify([props.draft.apiKey, props.draft.clearKey, props.draft.model]),
  );
  bindObserver(
    testedFields,
    () => {
      testing.reset();
      setResult(null);
    },
    { defer: true },
  );
  const problems = createMemo(() => voiceDraftProblems(props.draft));
  const problem = () => problems().model ?? problems().apiKey;
  const testResult = createMemo(() => {
    const outcome = result();
    if (problem() || !outcome) return null;
    return {
      ok: outcome.ok,
      message: outcome.ok
        ? t("settings.dictation.gemini.testPassed", {
            model: outcome.model,
            ms: outcome.latencyMs,
          })
        : outcome.error,
      quota: !outcome.ok && outcome.code === "quota",
    };
  });
  const keyProblem = () => problems().apiKey;
  const modelProblem = () => problems().model;
  const keyStatus = () => geminiKeyStatus(props.view, props.draft);
  const keyGuidance = () =>
    props.hostFallback
      ? t("settings.dictation.gemini.guidanceWithFallback", {
          hostEngine: VOICE_ENGINE_LABELS.host,
        })
      : t("settings.dictation.gemini.guidanceNoFallback");
  const [advancedChoice, setAdvancedChoice] = createSignal<boolean | null>(null);
  const advancedOpen = () => advancedChoice() ?? saved().model !== DEFAULT_GEMINI_MODEL;
  bindObserver(modelProblem, () => {
    setAdvancedChoice(true);
  });
  const toggleAdvanced = () => {
    if (!modelProblem()) setAdvancedChoice(!advancedOpen());
  };

  return {
    saved,
    testing,
    problem,
    testResult,
    keyProblem,
    modelProblem,
    keyStatus,
    keyGuidance,
    advancedOpen,
    toggleAdvanced,
  };
}
export function createDictationSettingsController(props: {
  store: SystemStore;
  connected: boolean;
  onBack: () => void;
  onRequestDialogClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}) {
  const store = untrack(() => props.store);
  const voice = getVoiceConfigStore();
  const [edit, setEdit] = createSignal<VoiceEdit>(NO_VOICE_EDIT);
  const [choice, setChoice] = createSignal<VoiceChoice | null>(null);
  const [keepHostBodyOpen, setKeepHostBodyOpen] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const slow = createDelayedPending(saving);
  const hostDictation = () => store.dictation()?.enabled ?? null;
  const shown = () => choice() ?? voiceChoice(voice.config().engine, hostDictation());
  const plan = createMemo(() => voiceSavePlan(voice.config(), hostDictation(), choice(), edit()));
  const draft = () => voiceDraft(voice.config(), { ...edit(), engine: choiceEngine(shown()) });
  const dirty = () => hasVoiceSave(plan());
  const problem = () => voiceDraftProblem(draft());
  const ready = () =>
    voice.loaded() && (store.loaded() || store.dictation() !== null || !props.connected);

  const change = (next: VoiceEdit) => {
    leaving.keep();
    setSaveError(null);
    setEdit(next);
  };

  const pick = (next: VoiceChoice) => {
    leaving.keep();
    setSaveError(null);
    setKeepHostBodyOpen(false);
    setChoice(next);
  };

  const discard = () => {
    leaving.keep();
    setSaveError(null);
    setChoice(null);
    setEdit(NO_VOICE_EDIT);
  };

  const leaving = createDirtyGuard({
    saving,
    dirty,
    back: () => props.onBack(),
    close: () => {
      discard();
      props.onRequestDialogClose();
    },
  });

  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), leaving.guard);

  const save = async () => {
    leaving.keep();
    setSaveError(null);
    setSaving(true);
    const result = await runVoiceSave(plan(), {
      setHostDictation: (enabled) => store.setDictationEnabled(enabled),
      saveVoice: (update) => voice.save(update),
    });
    setSaving(false);
    if (result.ok) {
      setChoice(null);
      setEdit(NO_VOICE_EDIT);
    } else {
      setSaveError(result.problem);
    }
  };

  const engineNote = (id: VoiceChoice) => {
    if (id === "host") return t("settings.dictation.engine.hostNote");
    if (id === "off") return t("settings.dictation.engine.offNote");
    return voice.engineKnown()
      ? t("settings.dictation.engine.geminiNote")
      : t("settings.dictation.engine.geminiLoadingNote");
  };

  const unavailable = (id: VoiceChoice) =>
    !voice.engineKnown() || (id === "off" && store.dictation() === null);

  const voiceLoadError = () => {
    const err = voice.loadError();
    return err ? t("settings.dictation.loadVoiceFailed", { error: err }) : null;
  };

  const changeFields = (patch: GeminiFieldsEdit) => change(editGeminiFields(edit(), patch));
  return {
    store,
    voice,
    keepHostBodyOpen,
    setKeepHostBodyOpen,
    saveError,
    saving,
    slow,
    hostDictation,
    shown,
    draft,
    dirty,
    problem,
    ready,
    pick,
    discard,
    leaving,
    save,
    engineNote,
    unavailable,
    voiceLoadError,
    changeFields,
  };
}
