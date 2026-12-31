import { shouldCollapseList } from "../../lib/collapsibleList";
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { createAction } from "../../lib/actionStatus";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm, type ArmConfirm } from "../../lib/interaction/confirm";
import { bindObserver } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import {
  describeSpeechModel,
  isInstalling,
  reconcilePinnedSpeechModels,
  type PinnedSpeechModelsState,
  type SpeechModel,
} from "../../lib/settings/systemAdmin";
import { getSystemStore, type SystemStore } from "../../lib/settings/systemStore";
import {
  DEFAULT_GEMINI_MODEL,
  describeVoiceKey,
  GEMINI_BILLING_URL,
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
} from "../../lib/voice/voiceConfig";
import {
  choiceEngine,
  hasVoiceSave,
  runVoiceSave,
  VOICE_CHOICE_LABELS,
  VOICE_CHOICES,
  voiceSavePlan,
} from "../../lib/voice/voiceChoice";
import { getVoiceConfigStore, type VoiceConfigStore } from "../../lib/voice/voiceConfigStore";
import { InlineAction, InlineExternalLink } from "../ui/InlineLink";
import { Button } from "../ui/Button";
import { Pill } from "../ui/Pill";
import { CollapseToggle } from "../ui/CollapseToggle";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import { Disclosure } from "../ui/Disclosure";
import form from "../ui/FormControls.module.css";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { DelayedSpinner, ErrorBanner, InlineEmpty, InlineLoading, MessagePane } from "../ui/States";
import { ChoiceRow } from "../ui/ChoiceRow";
import { ArmedButton } from "../ui/ArmedButton";
import styles from "./DictationSettings.module.css";
import type { AdminSettingsProps } from "./SettingsDialog";
import { HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { createDirtyGuard, useCloseGuard } from "../../lib/settings/settingsDirtyGuard";

interface SpeechModelRowProps {
  store: SystemStore;
  model: SpeechModel;
  connected: boolean;
  deletion: ArmConfirm;
}

function SpeechModelRow(props: SpeechModelRowProps) {
  const pending = () => props.store.pendingModels().has(props.model.id);
  const slow = createDelayedPending(pending);
  const armed = () => props.deletion.isArmed(props.model.id);
  const disablesHostDictation = () =>
    props.model.inUse && props.store.dictation()?.enabled === true;
  const waitsForDictation = () => props.model.inUse && props.store.pendingDictation() !== null;
  const status = () => describeSpeechModel(props.model);

  return (
    <div class={list.row}>
      <div class={list.body}>
        <span class={list.title}>{props.model.label}</span>
        <span class={list.subtitle}>{props.model.description}</span>
        <span
          class={`${styles.modelStatus} ${
            (armed() && disablesHostDictation()) || status().danger ? parts.danger : parts.secondary
          }`}
        >
          {armed() && disablesHostDictation()
            ? t("settings.dictation.deleteInUseWarning")
            : status().text}
        </span>
      </div>
      <div class={styles.slot}>
        <Switch
          fallback={
            <Button
              variant="secondary"
              size="sm"
              class={parts.action}
              disabled={pending() || !props.connected}
              pending={slow()}
              aria-label={t("settings.dictation.downloadModelAria", { model: props.model.label })}
              onClick={() => void props.store.downloadModel(props.model)}
            >
              {t("settings.dictation.download")}
            </Button>
          }
        >
          <Match when={isInstalling(props.model)}>
            <span class={styles.progress}>
              <DelayedSpinner size={14} />
            </span>
          </Match>
          <Match when={props.model.status === "installed"}>
            <ArmedButton
              class={parts.action}
              disabled={pending() || !props.connected || waitsForDictation()}
              pending={slow()}
              aria-label={t("settings.dictation.deleteModelAria", { model: props.model.label })}
              confirmAriaLabel={
                disablesHostDictation()
                  ? t("settings.dictation.confirmDeleteInUseAria", { model: props.model.label })
                  : t("settings.dictation.confirmDeleteModelAria", { model: props.model.label })
              }
              confirm={props.deletion}
              armKey={props.model.id}
              label={t("settings.actions.delete")}
              confirmLabel={t("settings.actions.confirmDelete")}
              acting={pending()}
            />
          </Match>
        </Switch>
      </div>
    </div>
  );
}

const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";

function DaemonDictation(props: {
  store: SystemStore;
  connected: boolean;
  onReleaseDelete?: () => void;
}) {
  const store = untrack(() => props.store);
  const deletion = createArmConfirm({
    targetKey: () => (props.connected ? "connected" : "disconnected"),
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
  const othersId = createUniqueId();
  const [othersOpen, setOthersOpen] = createSignal(false);
  const rows = (models: () => readonly SpeechModel[]) => (
    <div class={`${list.groupCard} ${parts.formCard} ${styles.modelsCard}`}>
      <Keyed each={models()} by={(model) => model.id}>
        {(model) => (
          <SpeechModelRow
            store={store}
            model={model()}
            connected={props.connected}
            deletion={deletion}
          />
        )}
      </Keyed>
    </div>
  );

  return (
    <div class={styles.models}>
      <Show when={empty() && !store.loadError()}>
        <Switch>
          <Match when={store.loaded()}>
            <InlineEmpty class={parts.pending}>
              {t("settings.dictation.notSetUpOnPrimaryHost")}
            </InlineEmpty>
          </Match>
          <Match when={props.connected}>
            <InlineLoading class={parts.pendingLoading} label={t("settings.dictation.loading")} />
          </Match>
          <Match when={true}>
            <InlineEmpty class={parts.pending}>{t("settings.dictation.loadsOffline")}</InlineEmpty>
          </Match>
        </Switch>
      </Show>
      <Show when={models().length > 0}>
        <section class={styles.group} aria-label={t("settings.dictation.speechToText")}>
          <SectionHeader as="h3" class={styles.modelsHeader}>
            {t("settings.dictation.speechToText")}
          </SectionHeader>
          {rows(() => split().shown)}
          <Show when={shouldCollapseList(split().other.length)}>
            <CollapseToggle
              controlsId={othersId}
              open={othersOpen()}
              bleed
              class={styles.modelsToggle}
              onToggle={() => setOthersOpen((open) => !open)}
            >
              {t("settings.dictation.otherLocalModels", { count: split().other.length })}
            </CollapseToggle>
            <Disclosure id={othersId} open={othersOpen()}>
              {rows(() => split().other)}
            </Disclosure>
          </Show>
        </section>
      </Show>
    </div>
  );
}

interface GeminiFormProps {
  voice: VoiceConfigStore;
  view: VoiceConfigView;
  draft: VoiceDraft;
  busy: boolean;
  hostFallback: boolean;
  onFields: (patch: GeminiFieldsEdit) => void;
}

function GeminiForm(props: GeminiFormProps) {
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
  const keyProblem = () => problems().apiKey;
  const modelProblem = () => problems().model;
  const fieldId = (name: string) => `voice-gemini-${name}`;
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

  return (
    <div class={styles.body}>
      <div class={form.field}>
        <div class={form.labelActionRow}>
          <label class={form.label} for={fieldId("key")}>
            {t("settings.dictation.gemini.apiKeyLabel")}
          </label>
          <div class={styles.labelActions}>
            <Show
              when={props.draft.clearKey}
              fallback={
                <InlineAction
                  disabled={props.busy || saved().source !== "saved" || Boolean(props.draft.apiKey)}
                  onClick={() => props.onFields({ clearKey: true, apiKey: undefined })}
                >
                  {t("settings.actions.clear")}
                </InlineAction>
              }
            >
              <InlineAction
                disabled={props.busy}
                onClick={() => props.onFields({ clearKey: undefined })}
              >
                {t("settings.actions.undo")}
              </InlineAction>
            </Show>
            <InlineExternalLink href={GEMINI_KEY_URL}>
              {t("settings.dictation.gemini.getKeyLink")}
            </InlineExternalLink>
          </div>
        </div>
        <input
          id={fieldId("key")}
          class={form.input}
          type="password"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          placeholder={
            saved().source === "saved" && !props.draft.clearKey
              ? t("settings.dictation.gemini.replaceKeyPlaceholder")
              : t("settings.dictation.gemini.pasteKeyPlaceholder")
          }
          value={props.draft.apiKey}
          disabled={props.busy}
          aria-invalid={keyProblem() ? "true" : undefined}
          aria-describedby={
            keyProblem() ? `${fieldId("key-error")} ${fieldId("key-hint")}` : fieldId("key-hint")
          }
          onInput={(e) => {
            const value = e.currentTarget.value;
            props.onFields({ apiKey: value.trim() ? value : undefined, clearKey: undefined });
          }}
        />
        <Show when={keyProblem()}>
          {(message) => (
            <p id={fieldId("key-error")} class={form.fieldError} role="alert">
              {message()}
            </p>
          )}
        </Show>
        <Switch
          fallback={
            <p id={fieldId("key-hint")} class={`${form.hint} ${styles.hint}`}>
              {describeVoiceKey(props.view, props.draft) ?? keyGuidance()}
            </p>
          }
        >
          <Match when={props.view.engine === "gemini" && keyStatus() === "no-key"}>
            <p id={fieldId("key-hint")} class={`${form.hint} ${styles.hint}`} role="status">
              <span class={styles.warn}>
                {props.hostFallback
                  ? t("settings.dictation.gemini.noKeyFallback", {
                      hostEngine: VOICE_ENGINE_LABELS.host,
                    })
                  : t("settings.dictation.gemini.noKeyDisabled")}
              </span>
            </p>
          </Match>
          <Match when={keyStatus() === "out-of-credit"}>
            <p id={fieldId("key-hint")} class={`${form.hint} ${styles.hint}`} role="status">
              <span class={parts.danger}>
                {props.hostFallback
                  ? t("settings.dictation.gemini.outOfCredit", {
                      hostEngine: VOICE_CHOICE_LABELS.host,
                    })
                  : t("settings.dictation.gemini.outOfCreditDisabled")}
              </span>
              <InlineExternalLink href={GEMINI_BILLING_URL}>
                {t("settings.dictation.gemini.addCredit")}
              </InlineExternalLink>
            </p>
          </Match>
        </Switch>
      </div>
      <div class={styles.advanced}>
        <CollapseToggle
          controlsId={fieldId("advanced")}
          open={advancedOpen()}
          bleed
          onToggle={toggleAdvanced}
        >
          {t("settings.dictation.gemini.advanced")}
          <Show when={!advancedOpen()}>
            {" "}
            <span class={styles.modelSummary} translate="no">
              {props.draft.model.trim() || DEFAULT_GEMINI_MODEL}
            </span>
          </Show>
        </CollapseToggle>
        <Disclosure id={fieldId("advanced")} open={advancedOpen()} class={styles.advancedFields}>
          <div class={form.field}>
            <label class={form.label} for={fieldId("model")}>
              {t("settings.fields.model")}
            </label>
            <input
              id={fieldId("model")}
              class={form.input}
              type="text"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              placeholder={DEFAULT_GEMINI_MODEL}
              value={props.draft.model}
              disabled={props.busy}
              aria-invalid={modelProblem() ? "true" : undefined}
              aria-describedby={modelProblem() ? fieldId("model-error") : undefined}
              onInput={(e) => props.onFields({ model: e.currentTarget.value })}
            />
            <Show when={modelProblem()}>
              {(message) => (
                <p id={fieldId("model-error")} class={form.fieldError} role="alert">
                  {message()}
                </p>
              )}
            </Show>
          </div>
        </Disclosure>
      </div>
      <div class={styles.testRow}>
        <Button
          variant="secondary"
          size="sm"
          disabled={props.busy || Boolean(problem())}
          pending={testing.slow()}
          done={testing.done()}
          onClick={() => void testing.start()}
        >
          {t("settings.dictation.gemini.test")}
        </Button>
        <Show
          when={!problem() && result()}
          fallback={<span class={styles.testNote}>{t("settings.dictation.gemini.testNote")}</span>}
        >
          {(shown) => (
            <Show
              when={shown().ok}
              fallback={
                <span class={`${styles.testNote} ${parts.danger}`} role="status">
                  {!shown().ok ? (shown() as Extract<VoiceTestResult, { ok: false }>).error : ""}
                  <Show
                    when={
                      !shown().ok &&
                      (shown() as Extract<VoiceTestResult, { ok: false }>).code === "quota"
                    }
                  >
                    {" "}
                    <InlineExternalLink href={GEMINI_BILLING_URL}>
                      {t("settings.dictation.gemini.addCredit")}
                    </InlineExternalLink>
                  </Show>
                </span>
              }
            >
              <span class={`${styles.testNote} ${styles.pass}`} role="status">
                {shown().ok
                  ? t("settings.dictation.gemini.testPassed", {
                      model: (shown() as Extract<VoiceTestResult, { ok: true }>).model,
                      ms: (shown() as Extract<VoiceTestResult, { ok: true }>).latencyMs,
                    })
                  : ""}
              </span>
            </Show>
          )}
        </Show>
      </div>
    </div>
  );
}

interface DictationSettingsProps extends AdminSettingsProps {
  onBack: () => void;
  onRequestDialogClose: () => void;
}

function DictationView(props: DictationSettingsProps & { store: SystemStore }) {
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

  useTrailStep({
    label: () => t("settings.dictation.title"),
    back: leaving.back,
    busy: saving,
    confirming: leaving.confirming,
  });

  const engineNote = (id: VoiceChoice) => {
    if (id === "host") return t("settings.dictation.engine.hostNote");
    if (id === "off") return t("settings.dictation.engine.offNote");
    return voice.engineKnown()
      ? t("settings.dictation.engine.geminiNote")
      : t("settings.dictation.engine.geminiLoadingNote");
  };

  const engineTitle = (id: VoiceChoice) =>
    id === "gemini" ? (
      <span class={styles.engineTitle}>
        {VOICE_CHOICE_LABELS[id]}{" "}
        <Pill size="xs" tone="accent">
          {t("settings.dictation.recommended")}
        </Pill>
      </span>
    ) : (
      VOICE_CHOICE_LABELS[id]
    );

  const unavailable = (id: VoiceChoice) =>
    !voice.engineKnown() || (id === "off" && store.dictation() === null);

  const voiceLoadError = () => {
    const err = voice.loadError();
    return err ? t("settings.dictation.loadVoiceFailed", { error: err }) : null;
  };

  return (
    <div class={parts.view}>
      <HostBanner store={store} connected={props.connected} />
      <ErrorBanner
        class={parts.banner}
        message={voiceLoadError()}
        action={t("settings.actions.retry")}
        onAction={() => void voice.load()}
      />
      <SettingsScroll>
        <Show when={ready()}>
          <div class={parts.form}>
            <div class={form.field}>
              <span class={form.label} id="voice-engine-label">
                {t("settings.dictation.engineLabel")}
              </span>
              <div class={styles.engines} role="radiogroup" aria-labelledby="voice-engine-label">
                <For each={VOICE_CHOICES}>
                  {(id) => (
                    <ChoiceRow
                      type="radio"
                      card
                      keepOpen={id === "host" && keepHostBodyOpen()}
                      name="voice-engine"
                      checked={shown() === id}
                      disabled={saving() || unavailable(id)}
                      label={engineTitle(id)}
                      description={engineNote(id)}
                      onChange={() => pick(id)}
                    >
                      <Switch>
                        <Match when={id === "host"}>
                          <DaemonDictation
                            store={store}
                            connected={props.connected}
                            onReleaseDelete={() => setKeepHostBodyOpen(true)}
                          />
                        </Match>
                        <Match when={id === "gemini"}>
                          <GeminiForm
                            voice={voice}
                            view={voice.config()}
                            draft={draft()}
                            busy={saving()}
                            hostFallback={hostDictation() !== false}
                            onFields={(patch) => change(editGeminiFields(edit(), patch))}
                          />
                        </Match>
                      </Switch>
                    </ChoiceRow>
                  )}
                </For>
              </div>
            </div>
          </div>
        </Show>
      </SettingsScroll>
      <Show when={dirty() || saving() || leaving.confirming() || saveError()}>
        <DialogFooter
          status={dirty() ? t("settings.status.unsaved") : undefined}
          notice={saveError()}
          confirm={leaving.confirm()}
        >
          <Button variant="ghost" size="sm" disabled={!dirty() || saving()} onClick={discard}>
            {t("settings.dirtyGuard.discard")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={
              !dirty() || saving() || store.pendingDictation() !== null || Boolean(problem())
            }
            pending={slow()}
            aria-busy={saving() ? "true" : undefined}
            onClick={() => void save()}
          >
            {t("common.actions.save")}
          </Button>
        </DialogFooter>
      </Show>
    </div>
  );
}

export default function DictationSettings(props: DictationSettingsProps) {
  useTrailStep({
    label: () => t("settings.dictation.title"),
    back: () => props.onBack(),
    when: () => !props.client,
  });
  return (
    <Show
      when={props.client}
      keyed
      fallback={<MessagePane title={t("errors.common.notConnected")} />}
    >
      {(client) => <DictationView {...props} store={getSystemStore(client)} />}
    </Show>
  );
}
