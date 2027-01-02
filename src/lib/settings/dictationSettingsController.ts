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
  NO_DICTATION_EDIT,
  DICTATION_ENGINE_LABELS,
  dictationDraft,
  dictationDraftProblem,
  dictationDraftProblems,
  dictationTestRequest,
  dictationChoice,
  type DictationChoice,
  type DictationConfigView,
  type DictationDraft,
  type DictationEdit,
  type GeminiFieldsEdit,
  type DictationTestResult,
} from "../dictation/dictationConfig";
import {
  choiceEngine,
  hasDictationSave,
  runDictationSave,
  dictationSavePlan,
} from "../dictation/dictationChoice";
import {
  getDictationConfigStore,
  type DictationConfigStore,
} from "../dictation/dictationConfigStore";
import { bindHostResource } from "./hostResource";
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
  dictationConfig: DictationConfigStore;
  view: DictationConfigView;
  draft: DictationDraft;
  busy: boolean;
  hostFallback: boolean;
  onFields: (patch: GeminiFieldsEdit) => void;
}

export function createGeminiFormController(props: GeminiFormProps) {
  const saved = () => props.view.gemini;
  const [result, setResult] = createSignal<DictationTestResult | null>(null);
  const testing = createAction(async (isCurrent) => {
    const request = dictationTestRequest(props.draft);
    setResult(null);
    const outcome = await props.dictationConfig.test(request);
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
  const problems = createMemo(() => dictationDraftProblems(props.draft));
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
          hostEngine: DICTATION_ENGINE_LABELS.host,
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
  const dictationConfig = getDictationConfigStore();
  bindHostResource(
    () => (props.connected ? store : null),
    (activeStore) => {
      void activeStore.ensureConfig();
      return activeStore.openModels();
    },
  );
  const [edit, setEdit] = createSignal<DictationEdit>(NO_DICTATION_EDIT);
  const [choice, setChoice] = createSignal<DictationChoice | null>(null);
  const [keepHostBodyOpen, setKeepHostBodyOpen] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const slow = createDelayedPending(saving);
  const hostDictation = () => store.dictation()?.enabled ?? null;
  const shown = () => choice() ?? dictationChoice(dictationConfig.config().engine, hostDictation());
  const plan = createMemo(() =>
    dictationSavePlan(dictationConfig.config(), hostDictation(), choice(), edit()),
  );
  const draft = () =>
    dictationDraft(dictationConfig.config(), { ...edit(), engine: choiceEngine(shown()) });
  const dirty = () => hasDictationSave(plan());
  const problem = () => dictationDraftProblem(draft());
  const ready = () =>
    dictationConfig.loaded() &&
    (store.loaded() ||
      store.dictation() !== null ||
      (store.models() !== null && store.loadError(["config"]) !== null) ||
      !props.connected);

  const change = (next: DictationEdit) => {
    leaving.keep();
    setSaveError(null);
    setEdit(next);
  };

  const pick = (next: DictationChoice) => {
    leaving.keep();
    setSaveError(null);
    setKeepHostBodyOpen(false);
    setChoice(next);
  };

  const discard = () => {
    leaving.keep();
    setSaveError(null);
    setChoice(null);
    setEdit(NO_DICTATION_EDIT);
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
    const result = await runDictationSave(plan(), {
      setHostDictation: (enabled) => store.setDictationEnabled(enabled),
      saveDictation: (update) => dictationConfig.save(update),
    });
    setSaving(false);
    if (result.ok) {
      setChoice(null);
      setEdit(NO_DICTATION_EDIT);
    } else {
      setSaveError(result.problem);
    }
  };

  const engineNote = (id: DictationChoice) => {
    if (id === "host") return t("settings.dictation.engine.hostNote");
    if (id === "off") return t("settings.dictation.engine.offNote");
    return dictationConfig.engineKnown()
      ? t("settings.dictation.engine.geminiNote")
      : t("settings.dictation.engine.geminiLoadingNote");
  };

  const unavailable = (id: DictationChoice) =>
    !dictationConfig.engineKnown() || (id === "off" && store.dictation() === null);

  const dictationLoadError = () => {
    const err = dictationConfig.loadError();
    return err ? t("settings.dictation.loadFailed", { error: err }) : null;
  };

  const changeFields = (patch: GeminiFieldsEdit) => change(editGeminiFields(edit(), patch));
  return {
    store,
    dictationConfig,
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
    dictationLoadError,
    changeFields,
  };
}
