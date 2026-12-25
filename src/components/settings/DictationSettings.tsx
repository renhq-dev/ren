import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { createAction } from "../../lib/actionStatus";
import { createArmConfirm, type ArmConfirm } from "../../lib/interaction/confirm";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import {
  describeSpeechModel,
  isInstalling,
  splitSpeechModels,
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
import { setHostDictationEnabled } from "../../lib/voice/hostDictation";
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
  const waitsForDictation = () => props.model.inUse && props.store.pendingDictation() !== null;
  const status = () => describeSpeechModel(props.model);

  return (
    <div class={list.row}>
      <div class={list.body}>
        <span class={list.title}>{props.model.label}</span>
        <span class={list.subtitle}>{props.model.description}</span>
        <span class={`${styles.modelStatus} ${status().danger ? parts.danger : parts.secondary}`}>
          {status().text}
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
              aria-label={`Download ${props.model.label}`}
              onClick={() => void props.store.downloadModel(props.model)}
            >
              Download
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
              aria-label={`${armed() ? "Confirm delete" : "Delete"} ${props.model.label}`}
              confirm={props.deletion}
              armKey={props.model.id}
              label="Delete"
              confirmLabel="Confirm delete"
              acting={pending()}
            />
          </Match>
        </Switch>
      </div>
    </div>
  );
}

const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";

function DaemonDictation(props: { store: SystemStore; connected: boolean }) {
  const store = untrack(() => props.store);
  const deletion = createArmConfirm({
    onConfirm: (id) => {
      const model = store.models()?.find((entry) => entry.id === id);
      if (model) void store.deleteModel(model);
    },
  });
  createEffect(
    on(
      () => props.connected,
      () => deletion.disarm(),
    ),
  );
  const models = () => store.models() ?? [];
  const split = createMemo(() => splitSpeechModels(models()));
  const empty = () => !store.dictation() && models().length === 0;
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
            <InlineEmpty class={parts.pending}>Not set up on this host</InlineEmpty>
          </Match>
          <Match when={props.connected}>
            <InlineLoading class={parts.pending} label="Loading voice dictation" />
          </Match>
          <Match when={true}>
            <InlineEmpty class={parts.pending}>Voice dictation loads once connected</InlineEmpty>
          </Match>
        </Switch>
      </Show>
      <Show when={models().length > 0}>
        <section class={styles.group} aria-label="Speech to text">
          <SectionHeader as="h3" class={styles.modelsHeader}>
            Speech to text
          </SectionHeader>
          {rows(() => split().shown)}
          <Show when={split().other.length > 0}>
            <CollapseToggle
              open={othersOpen()}
              bleed
              class={styles.modelsToggle}
              onToggle={() => setOthersOpen((open) => !open)}
            >
              Other local models ({split().other.length})
            </CollapseToggle>
            <Disclosure open={othersOpen()}>{rows(() => split().other)}</Disclosure>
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
  createEffect(
    on(
      testedFields,
      () => {
        testing.reset();
        setResult(null);
      },
      { defer: true },
    ),
  );
  const problems = createMemo(() => voiceDraftProblems(props.draft));
  const problem = () => problems().model ?? problems().apiKey;
  const keyProblem = () => problems().apiKey;
  const modelProblem = () => problems().model;
  const fieldId = (name: string) => `voice-gemini-${name}`;
  const keyStatus = () => geminiKeyStatus(props.view, props.draft);
  const keyGuidance = () =>
    props.hostFallback
      ? `Billed through Google AI Studio. Falls back to ${VOICE_ENGINE_LABELS.host} while no key is saved or if credit runs out.`
      : "Billed through Google AI Studio. Host dictation is off, so dictation won't work while no key is saved or if credit runs out.";
  const [advancedChoice, setAdvancedChoice] = createSignal<boolean | null>(null);
  const advancedOpen = () => advancedChoice() ?? saved().model !== DEFAULT_GEMINI_MODEL;
  createEffect(() => {
    if (modelProblem()) setAdvancedChoice(true);
  });
  const toggleAdvanced = () => {
    if (!modelProblem()) setAdvancedChoice(!advancedOpen());
  };

  return (
    <div class={styles.body}>
      <div class={form.field}>
        <div class={form.labelActionRow}>
          <label class={form.label} for={fieldId("key")}>
            API key
          </label>
          <div class={styles.labelActions}>
            <Show
              when={props.draft.clearKey}
              fallback={
                <InlineAction
                  disabled={props.busy || saved().source !== "saved" || Boolean(props.draft.apiKey)}
                  onClick={() => props.onFields({ clearKey: true, apiKey: undefined })}
                >
                  Clear
                </InlineAction>
              }
            >
              <InlineAction
                disabled={props.busy}
                onClick={() => props.onFields({ clearKey: undefined })}
              >
                Undo
              </InlineAction>
            </Show>
            <InlineExternalLink href={GEMINI_KEY_URL}>
              Get a key in Google AI Studio
            </InlineExternalLink>
          </div>
        </div>
        <input
          id={fieldId("key")}
          class={form.input}
          type="password"
          autocomplete="off"
          spellcheck="false"
          placeholder={
            saved().source === "saved" && !props.draft.clearKey
              ? "Type a new key to replace it"
              : "Paste an API key"
          }
          value={props.draft.apiKey}
          disabled={props.busy}
          aria-invalid={keyProblem() ? true : undefined}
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
                  ? `No key yet, so dictation uses ${VOICE_ENGINE_LABELS.host}`
                  : "No key yet, and host dictation is off, so dictation won't work"}
              </span>
            </p>
          </Match>
          <Match when={keyStatus() === "out-of-credit"}>
            <p id={fieldId("key-hint")} class={`${form.hint} ${styles.hint}`} role="status">
              <span class={parts.danger}>
                This key is out of credit, so dictation falls back to this host
              </span>
              <InlineExternalLink href={GEMINI_BILLING_URL}>Add credit</InlineExternalLink>
            </p>
          </Match>
        </Switch>
      </div>
      <div class={styles.advanced}>
        <CollapseToggle open={advancedOpen()} bleed onToggle={toggleAdvanced}>
          Advanced
          <Show when={!advancedOpen()}>
            {" "}
            <span class={styles.modelSummary}>
              {props.draft.model.trim() || DEFAULT_GEMINI_MODEL}
            </span>
          </Show>
        </CollapseToggle>
        <Disclosure open={advancedOpen()} class={styles.advancedFields}>
          <div class={form.field}>
            <label class={form.label} for={fieldId("model")}>
              Model
            </label>
            <input
              id={fieldId("model")}
              class={form.input}
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder={DEFAULT_GEMINI_MODEL}
              value={props.draft.model}
              disabled={props.busy}
              aria-invalid={modelProblem() ? true : undefined}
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
          Test
        </Button>
        <Show
          when={!problem() && result()}
          fallback={<span class={styles.testNote}>Checks the key and model without recording</span>}
        >
          {(shown) => {
            const value = shown();
            return value.ok ? (
              <span class={`${styles.testNote} ${styles.pass}`} role="status">
                Connected to {value.model} in {value.latencyMs} ms
              </span>
            ) : (
              <span class={`${styles.testNote} ${parts.danger}`} role="status">
                {value.error}
                <Show when={value.code === "quota"}>
                  {" "}
                  <InlineExternalLink href={GEMINI_BILLING_URL}>Add credit</InlineExternalLink>
                </Show>
              </span>
            );
          }}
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

  createEffect(() => {
    const flag = hostDictation();
    if (flag !== null) setHostDictationEnabled(flag);
  });

  const change = (next: VoiceEdit) => {
    leaving.keep();
    setSaveError(null);
    setEdit(next);
  };

  const pick = (next: VoiceChoice) => {
    leaving.keep();
    setSaveError(null);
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
    label: () => "Voice dictation",
    back: leaving.back,
    busy: saving,
    confirming: leaving.confirming,
  });

  const engineNote = (id: VoiceChoice) => {
    if (id === "host")
      return "Runs offline on this host after you finish speaking. Private, no API key needed.";
    if (id === "off") return "No microphone in the composer";
    return voice.engineKnown()
      ? "Streams words as you speak and handles code and technical terms much better than local models. Needs a Gemini API key."
      : "Gemini is available once voice settings load";
  };

  const engineTitle = (id: VoiceChoice) =>
    id === "gemini" ? (
      <span class={styles.engineTitle}>
        {VOICE_CHOICE_LABELS[id]}{" "}
        <Pill size="xs" tone="accent">
          Recommended
        </Pill>
      </span>
    ) : (
      VOICE_CHOICE_LABELS[id]
    );

  const unavailable = (id: VoiceChoice) =>
    !voice.engineKnown() || (id === "off" && store.dictation() === null);

  return (
    <div class={parts.view}>
      <HostBanner store={store} connected={props.connected} />
      <ErrorBanner
        class={parts.banner}
        message={voice.loadError() && `Couldn't load voice settings. ${voice.loadError()}`}
        action="Retry"
        onAction={() => void voice.load()}
      />
      <SettingsScroll>
        <Show when={ready()}>
          <div class={parts.form}>
            <div class={form.field}>
              <span class={form.label} id="voice-engine-label">
                Engine
              </span>
              <div class={styles.engines} role="radiogroup" aria-labelledby="voice-engine-label">
                <For each={VOICE_CHOICES}>
                  {(id) => (
                    <ChoiceRow
                      type="radio"
                      variant="card"
                      name="voice-engine"
                      checked={shown() === id}
                      disabled={saving() || unavailable(id)}
                      label={engineTitle(id)}
                      description={engineNote(id)}
                      onChange={() => pick(id)}
                    >
                      <Switch>
                        <Match when={id === "host"}>
                          <DaemonDictation store={store} connected={props.connected} />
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
          status={dirty() ? "Unsaved" : undefined}
          notice={saveError()}
          confirm={leaving.confirm()}
        >
          <Button variant="ghost" size="sm" disabled={!dirty() || saving()} onClick={discard}>
            Discard
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={
              !dirty() || saving() || store.pendingDictation() !== null || Boolean(problem())
            }
            pending={slow()}
            aria-busy={saving() || undefined}
            onClick={() => void save()}
          >
            Save
          </Button>
        </DialogFooter>
      </Show>
    </div>
  );
}

export default function DictationSettings(props: DictationSettingsProps) {
  useTrailStep({
    label: () => "Voice dictation",
    back: () => props.onBack(),
    when: () => !props.client,
  });
  return (
    <Show when={props.client} keyed fallback={<MessagePane title="Not connected" />}>
      {(client) => <DictationView {...props} store={getSystemStore(client)} />}
    </Show>
  );
}
