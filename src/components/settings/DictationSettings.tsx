import { shouldCollapseList } from "../../lib/collapsibleList";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import type { ArmConfirm } from "../../lib/interaction/confirm";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import {
  describeSpeechModel,
  isInstalling,
  type SpeechModel,
} from "../../lib/settings/systemAdmin";
import { getSystemStore, type SystemStore } from "../../lib/settings/systemStore";
import {
  DEFAULT_GEMINI_MODEL,
  describeDictationKey,
  GEMINI_BILLING_URL,
  DICTATION_ENGINE_LABELS,
  type DictationChoice,
} from "../../lib/dictation/dictationConfig";
import { DICTATION_CHOICE_LABELS, DICTATION_CHOICES } from "../../lib/dictation/dictationChoice";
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
import { DelayedSpinner, InlineEmpty, InlineLoading } from "../ui/EmptyPane";
import { ErrorBanner } from "../ui/Notice";
import { ChoiceRow } from "../ui/ChoiceRow";
import { ArmedButton } from "../ui/ArmedButton";
import styles from "./DictationSettings.module.css";
import type { AdminSettingsProps } from "./SettingsDialog";
import { HostBanner, OfflinePane, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import {
  createSpeechModelsController,
  type GeminiFormProps,
  createGeminiFormController,
  createDictationSettingsController,
} from "../../lib/settings/dictationSettingsController";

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
  const { store, deletion, models, split, empty } = createSpeechModelsController(props);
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

  const hasContent = createMemo(
    () => models().length > 0 || (empty() && !store.loadError(["config", "models"])),
  );

  return (
    <Show when={hasContent()}>
      <div class={styles.models}>
        <Show when={empty() && !store.loadError(["config", "models"])}>
          <Switch>
            <Match when={store.models() !== null}>
              <InlineEmpty class={parts.pending}>
                {t("settings.dictation.notSetUpOnPrimaryHost")}
              </InlineEmpty>
            </Match>
            <Match when={props.connected}>
              <InlineLoading class={parts.pendingLoading} label={t("settings.dictation.loading")} />
            </Match>
            <Match when={true}>
              <InlineEmpty class={parts.pending}>
                {t("settings.dictation.loadsOffline")}
              </InlineEmpty>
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
    </Show>
  );
}

function GeminiForm(props: GeminiFormProps) {
  const {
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
  } = createGeminiFormController(props);
  const fieldId = (name: string) => `dictation-gemini-${name}`;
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
          name="dictation-gemini-api-key"
          class={form.input}
          type="password"
          autocomplete="new-password"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="done"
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
              {describeDictationKey(props.view, props.draft) ?? keyGuidance()}
            </p>
          }
        >
          <Match when={props.view.engine === "gemini" && keyStatus() === "no-key"}>
            <p id={fieldId("key-hint")} class={`${form.hint} ${styles.hint}`} role="status">
              <span class={styles.warn}>
                {props.hostFallback
                  ? t("settings.dictation.gemini.noKeyFallback", {
                      hostEngine: DICTATION_ENGINE_LABELS.host,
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
                      hostEngine: DICTATION_CHOICE_LABELS.host,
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
              name="dictation-gemini-model"
              class={form.input}
              type="text"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              enterkeyhint="done"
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
          when={testResult()}
          fallback={<span class={styles.testNote}>{t("settings.dictation.gemini.testNote")}</span>}
        >
          {(outcome) => (
            <span
              class={`${styles.testNote} ${outcome().ok ? styles.pass : parts.danger}`}
              role="status"
            >
              {outcome().message}
              <Show when={outcome().quota}>
                {" "}
                <InlineExternalLink href={GEMINI_BILLING_URL}>
                  {t("settings.dictation.gemini.addCredit")}
                </InlineExternalLink>
              </Show>
            </span>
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
  const {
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
  } = createDictationSettingsController(props);
  useTrailStep({
    label: () => t("settings.dictation.title"),
    back: leaving.back,
    busy: saving,
    confirming: leaving.confirming,
  });

  const engineTitle = (id: DictationChoice) =>
    id === "gemini" ? (
      <span class={styles.engineTitle}>
        {DICTATION_CHOICE_LABELS[id]}{" "}
        <Pill size="xs" tone="accent">
          {t("settings.dictation.recommended")}
        </Pill>
      </span>
    ) : (
      DICTATION_CHOICE_LABELS[id]
    );

  return (
    <div class={parts.view}>
      <HostBanner
        store={store}
        connected={props.connected}
        sources={["config", "models"]}
        onRetry={() => {
          void store.loadConfig();
          void store.refreshModels();
        }}
      />
      <ErrorBanner
        class={parts.banner}
        message={dictationLoadError()}
        action={t("settings.actions.retry")}
        onAction={() => void dictationConfig.load()}
      />
      <SettingsScroll>
        <Show when={ready()}>
          <div class={parts.form}>
            <div class={form.field}>
              <span class={form.label} id="dictation-engine-label">
                {t("settings.dictation.engineLabel")}
              </span>
              <div
                class={styles.engines}
                role="radiogroup"
                aria-labelledby="dictation-engine-label"
              >
                <For keyed={(choice) => choice} each={DICTATION_CHOICES}>
                  {(id) => (
                    <ChoiceRow
                      type="radio"
                      card
                      keepOpen={id() === "host" && keepHostBodyOpen()}
                      name="dictation-engine"
                      checked={shown() === id()}
                      disabled={saving() || unavailable(id())}
                      label={engineTitle(id())}
                      description={engineNote(id())}
                      onChange={() => pick(id())}
                    >
                      <Switch>
                        <Match when={id() === "host"}>
                          <DaemonDictation
                            store={store}
                            connected={props.connected}
                            onReleaseDelete={() => setKeepHostBodyOpen(true)}
                          />
                        </Match>
                        <Match when={id() === "gemini"}>
                          <GeminiForm
                            dictationConfig={dictationConfig}
                            view={dictationConfig.config()}
                            draft={draft()}
                            busy={saving()}
                            hostFallback={hostDictation() !== false}
                            onFields={changeFields}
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
    <Show when={props.client} keyed fallback={<OfflinePane />}>
      {(client) => <DictationView {...props} store={getSystemStore(client)} />}
    </Show>
  );
}
