import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onFlush,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { isCoarsePointer } from "../../../lib/platform/media";
import { t } from "../../../lib/i18n/runtime";
import { isImeKeyEvent, isKeyboardActivation } from "../../../lib/interaction/inputGuards";
import {
  permissionsFieldOptions,
  reasoningFieldOptions,
} from "../../../lib/settings/harnessFields";
import {
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../../lib/harnesses/models";
import { createDelayedPending } from "../../../lib/pending";
import { profileHarnesses } from "../../../lib/settings/profileEditor";
import type { Profile } from "../../../lib/harnesses/profiles";
import {
  applyCadencePreset,
  cadencePresets,
  describeCadence,
  describeCronPreview,
  detectCadencePreset,
  formatTimeZone,
  listTimeZones,
  type CadencePreset,
} from "../../../lib/settings/scheduleCron";
import {
  buildScheduleCreate,
  buildScheduleUpdate,
  canUseWorktree,
  draftFromSchedule,
  includeScheduleProject,
  isScheduleDraftDirty,
  matchScheduleProfile,
  newScheduleDraft,
  pickScheduleHarness,
  pickScheduleModel,
  pickScheduleProfile,
  pickScheduleProject,
  validateScheduleDraft,
  type ScheduleDraft,
  type ScheduleDraftField,
  type ScheduleProject,
} from "../../../lib/settings/scheduleDraft";
import type { Schedule } from "../../../lib/settings/schedules";
import type { SchedulesStore } from "../../../lib/settings/schedulesStore";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../../lib/motion/scrollFade";
import { ownedRef } from "../../../lib/ownedRef";
import { AccountTag } from "../../ui/AccountTag";
import { Button } from "../../ui/Button";
import { DialogFooter } from "../../ui/DialogFooter";
import { useDialogTrail } from "../../ui/DialogTrail";
import { HarnessFields } from "../HarnessFields";
import { ModelField } from "../ModelField";
import { SettingsScroll } from "../SettingsParts";
import parts from "../SettingsParts.module.css";
import { ModelIcon } from "../../ui/ModelIcon";
import { Select } from "../../ui/Select";
import { ErrorBanner } from "../../ui/States";
import { Tabs } from "../../ui/Tabs";
import form from "../../ui/FormControls.module.css";
import styles from "./SchedulesSettings.module.css";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
  type SettingsCloseGuard,
} from "../../../lib/settings/settingsDirtyGuard";

export interface ScheduleEditorStep {
  back: (byKeyboard?: boolean) => void;
  confirming: () => boolean;
}

interface ScheduleEditorProps {
  schedule: Schedule | null;
  store: SchedulesStore;
  profiles: readonly Profile[];
  projects: readonly ScheduleProject[];
  harnessCatalog: readonly HarnessCatalogEntry[];
  timeZone: string;
  openedByKeyboard?: boolean;
  onRegisterCloseGuard: RegisterCloseGuard;
  onRegisterStep: (step: ScheduleEditorStep | null) => void;
  onExit: (savedId: string | null, byKeyboard?: boolean) => void;
  onCloseDialog: () => void;
}

const FIELD_IDS: Record<ScheduleDraftField, string> = {
  prompt: "schedule-prompt",
  cwd: "schedule-project",
  provider: "schedule-harness",
  expression: "schedule-expression",
  timeZone: "schedule-time-zone",
};

const HARNESS_LABEL_ID = `${FIELD_IDS.provider}-label`;

const FIELD_ORDER: readonly ScheduleDraftField[] = [
  "cwd",
  "prompt",
  "expression",
  "timeZone",
  "provider",
];

const LOCATIONS = [
  {
    id: "local",
    get label() {
      return t("settings.schedules.location.mainCheckout");
    },
  },
  {
    id: "worktree",
    get label() {
      return t("settings.schedules.location.newWorktree");
    },
  },
] as const;

export function ScheduleEditor(props: ScheduleEditorProps) {
  const store = untrack(() => props.store);
  const trail = useDialogTrail();
  const schedule = untrack(() => props.schedule);
  const initial: ScheduleDraft = untrack(() =>
    schedule
      ? draftFromSchedule(schedule, props.timeZone)
      : newScheduleDraft({
          cwd: props.projects[0]?.path ?? "",
          timeZone: props.timeZone,
          profiles: props.profiles,
          catalog: props.harnessCatalog,
        }),
  );
  const [draft, setDraft] = createSignal(initial);
  const [customCadence, setCustomCadence] = createSignal(
    detectCadencePreset(initial.expression) === "custom",
  );
  const [submitted, setSubmitted] = createSignal(false);
  const [expressionTouched, setExpressionTouched] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const patch = (next: Partial<ScheduleDraft>) => setDraft((current) => ({ ...current, ...next }));
  const pickBundle = (pick: (current: ScheduleDraft) => ScheduleDraft) =>
    setDraft((current) => {
      const next = pick(current);
      return schedule
        ? { ...next, options: initial.options, systemPrompt: initial.systemPrompt }
        : next;
    });

  const errors = createMemo(() => validateScheduleDraft(draft(), initial));
  const dirty = createMemo(() => isScheduleDraftDirty(initial, draft()));
  const shownError = (field: ScheduleDraftField) =>
    submitted() || (field === "expression" && expressionTouched()) ? errors()[field] : undefined;
  const preset = (): CadencePreset =>
    customCadence() ? "custom" : detectCadencePreset(draft().expression);
  const intervalCadence = schedule?.cadence.type === "every" ? schedule.cadence : null;
  const preview = createMemo(() =>
    intervalCadence && !draft().expression.trim()
      ? describeCadence(intervalCadence)
      : describeCronPreview(draft().expression, draft().timeZone, { timeZone: props.timeZone }),
  );

  const projects = createMemo(() => includeScheduleProject(props.projects, initial.cwd));
  const timeZones = createMemo(() => listTimeZones([initial.timeZone, props.timeZone]));
  const harnessEntries = createMemo(() =>
    profileHarnesses(props.harnessCatalog, draft().provider || null),
  );
  const harness = createMemo(
    () => harnessEntries().find((entry) => entry.provider === draft().provider) ?? null,
  );
  const selectHarness = (harnessId: string) => {
    const catalog = props.harnessCatalog;
    pickBundle((current) => pickScheduleHarness(current, harnessId, catalog));
  };
  const reasoning = createMemo(() => reasoningFieldOptions(draft(), harness()));
  const permissions = createMemo(() => permissionsFieldOptions(draft(), harness()));
  const profile = createMemo(() => matchScheduleProfile(draft(), props.profiles));
  const projectOptions = createMemo(() =>
    projects().map((project) => ({
      value: project.path,
      label: project.label,
      keywords: project.path,
    })),
  );
  const timeZoneOptions = createMemo(() =>
    timeZones().map((zone) => ({ value: zone, label: formatTimeZone(zone) })),
  );
  const profileOptions = createMemo(() =>
    props.profiles.map((option) => ({
      value: option.id,
      label: option.name,
      profile: option,
    })),
  );
  const locations = createMemo(() => {
    const worktrees = canUseWorktree(projects(), draft().cwd);
    return LOCATIONS.map((location) => ({
      id: location.id,
      label: location.id === "local" && !worktrees ? t("locations.kind.directory") : location.label,
      disabled: location.id === "worktree" && !worktrees,
    }));
  });

  const saveSlow = createDelayedPending(store.saving);

  let formEl: HTMLFormElement | undefined;
  let nameEl: HTMLInputElement | undefined;
  let expressionEl: HTMLInputElement | undefined;
  let promptFade: ScrollFadeHandle | undefined;
  let exitByKeyboard = false;
  let submitByKeyboard = false;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const leaving = createDirtyGuard({
    saving: store.saving,
    dirty,
    back: () => props.onExit(null, exitByKeyboard),
    close: () => props.onCloseDialog(),
  });
  const guard: SettingsCloseGuard = (reason, departing) => {
    trail?.cancel();
    if (reason === "escape") exitByKeyboard = true;
    const held = leaving.guard(reason);
    if (!held && !departing) props.onExit(null, exitByKeyboard);
    return held;
  };
  const back = (byKeyboard = false) => {
    exitByKeyboard = byKeyboard;
    trail?.cancel();
    leaving.back();
  };

  useCloseGuard((next) => props.onRegisterCloseGuard(next), guard);
  createEffect(
    () => props.onRegisterStep,
    (register) => {
      register({ back, confirming: leaving.confirming });
      return () => register(null);
    },
  );

  onSettled(() => {
    if (!props.openedByKeyboard && isCoarsePointer()) return undefined;
    const before = document.activeElement;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === before) nameEl?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });

  const pickPreset = (next: CadencePreset) => {
    setCustomCadence(next === "custom");
    if (next === "custom") {
      expressionEl?.focus({ preventScroll: true });
      return;
    }
    patch({ expression: applyCadencePreset(draft().expression, next) });
  };

  const focusFirstInvalid = () => {
    const field = FIELD_ORDER.find((key) => errors()[key]);
    if (!field) return;
    const target =
      field === "provider"
        ? (formEl?.querySelector<HTMLElement>(`[aria-labelledby="${HARNESS_LABEL_ID}"] button`) ??
          formEl?.querySelector<HTMLElement>(`#${FIELD_IDS[field]}`))
        : formEl?.querySelector<HTMLElement>(`#${FIELD_IDS[field]}`);
    target?.focus();
  };

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const viaKeyboard = submitByKeyboard;
    submitByKeyboard = false;
    if (store.saving() || !store.connected()) return;
    setSubmitted(true);
    if (Object.keys(errors()).length > 0) {
      focusFirstInvalid();
      return;
    }
    setError(null);
    leaving.keep();
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let result;
    if (schedule) {
      const input = buildScheduleUpdate(schedule.id, initial, draft());
      if (!input) {
        props.onExit(schedule.id, viaKeyboard);
        return;
      }
      result = await store.update(input);
    } else {
      result = await store.create(buildScheduleCreate(draft()));
    }
    if (!alive) return;
    if (result.error === null) {
      props.onExit(result.id, viaKeyboard);
      return;
    }
    setError(result.error);
    if (document.activeElement === document.body) {
      onFlush(() => focused?.focus({ preventScroll: true }));
    }
  };

  const fieldError = (field: ScheduleDraftField) => (
    <Show when={shownError(field)}>
      {(message) => (
        <span id={`${FIELD_IDS[field]}-error`} class={form.fieldError} role="alert">
          {message()}
        </span>
      )}
    </Show>
  );

  const invalid = (field: ScheduleDraftField) => (shownError(field) ? "true" : undefined);
  const describedBy = (field: ScheduleDraftField) =>
    shownError(field) ? `${FIELD_IDS[field]}-error` : undefined;

  return (
    <form
      ref={(el) => {
        formEl = el;
      }}
      class={parts.view}
      novalidate
      onPointerDown={() => {
        submitByKeyboard = false;
      }}
      onKeyDown={(e) => {
        if (isImeKeyEvent(e) || e.defaultPrevented) return;
        if (e.key === "Enter" && !e.shiftKey && !(e.target instanceof HTMLTextAreaElement)) {
          submitByKeyboard = true;
        }
      }}
      onSubmit={(e) => void submit(e)}
    >
      <ErrorBanner
        class={parts.banner}
        title={
          schedule
            ? t("settings.schedules.editor.saveFailedTitle")
            : t("settings.schedules.editor.createFailedTitle")
        }
        message={error()}
        onDismiss={() => setError(null)}
      />
      <SettingsScroll class={parts.form}>
        <fieldset class={styles.fields} disabled={store.saving()}>
          <div class={form.gridTwo}>
            <div class={form.field}>
              <label class={form.label} for="schedule-name">
                {t("settings.fields.name")}
              </label>
              <input
                ref={(el) => {
                  nameEl = el;
                }}
                id="schedule-name"
                class={form.input}
                type="text"
                autocomplete="off"
                enterkeyhint="done"
                placeholder={t("settings.schedules.editor.optionalPlaceholder")}
                value={draft().name}
                onInput={(e) => patch({ name: e.currentTarget.value })}
              />
            </div>
            <div class={form.field}>
              <label class={form.label} for={FIELD_IDS.cwd}>
                {t("settings.schedules.fields.project")}
              </label>
              <Select
                id={FIELD_IDS.cwd}
                value={draft().cwd}
                options={projectOptions()}
                placeholder={t("settings.schedules.editor.chooseProject")}
                searchable={projectOptions().length > 10}
                searchLabel={t("settings.schedules.editor.searchProjects")}
                menuLabel={t("settings.schedules.fields.project")}
                invalid={invalid("cwd") === "true"}
                aria-describedby={describedBy("cwd")}
                onChange={(cwd) =>
                  setDraft((current) => pickScheduleProject(current, cwd, projects()))
                }
              />
              {fieldError("cwd")}
            </div>
          </div>

          <div class={form.field}>
            <label class={form.label} for={FIELD_IDS.prompt}>
              {t("settings.schedules.fields.prompt")}
            </label>
            <div class={form.textareaFrame}>
              <textarea
                ref={ownedRef((el) => {
                  const fade = attachScrollFade(el, {
                    size: SCROLL_FADE_SM,
                    observeMutations: false,
                    framedFocus: true,
                  });
                  promptFade = fade;
                  return () => {
                    fade.stop();
                    if (promptFade === fade) promptFade = undefined;
                  };
                })}
                id={FIELD_IDS.prompt}
                class={form.textarea}
                rows={3}
                placeholder={t("settings.schedules.editor.promptPlaceholder")}
                value={draft().prompt}
                aria-invalid={invalid("prompt")}
                aria-describedby={describedBy("prompt")}
                onInput={(e) => {
                  patch({ prompt: e.currentTarget.value });
                  promptFade?.update();
                }}
              />
            </div>
            {fieldError("prompt")}
          </div>

          <div class={form.field}>
            <div class={form.labelRow}>
              <span id="schedule-repeats" class={form.label}>
                {t("settings.schedules.fields.repeats")}
              </span>
              <Show when={preview()}>
                {(text) => (
                  <span class={styles.preview} aria-live="polite">
                    {text()}
                  </span>
                )}
              </Show>
            </div>
            <Tabs
              variant="rail"
              stretch
              aria-labelledby="schedule-repeats"
              items={cadencePresets()}
              value={preset()}
              onChange={pickPreset}
            />
          </div>

          <div class={form.gridTwo}>
            <div class={form.field}>
              <label class={form.label} for={FIELD_IDS.expression}>
                {t("settings.schedules.fields.expression")}
              </label>
              <input
                ref={(el) => {
                  expressionEl = el;
                }}
                id={FIELD_IDS.expression}
                class={`${form.input} ${parts.mono}`}
                type="text"
                inputmode="text"
                autocomplete="off"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                enterkeyhint="done"
                placeholder={t("settings.schedules.editor.expressionPlaceholder")}
                value={draft().expression}
                aria-invalid={invalid("expression")}
                aria-describedby={describedBy("expression")}
                onInput={(e) => {
                  setCustomCadence(false);
                  patch({ expression: e.currentTarget.value });
                }}
                onBlur={() => setExpressionTouched(true)}
              />
              {fieldError("expression")}
            </div>
            <div class={form.field}>
              <label class={form.label} for={FIELD_IDS.timeZone}>
                {t("settings.schedules.fields.timeZone")}
              </label>
              <Select
                id={FIELD_IDS.timeZone}
                value={draft().timeZone}
                options={timeZoneOptions()}
                searchable
                searchLabel={t("settings.schedules.editor.searchTimeZones")}
                emptyLabel={t("settings.schedules.editor.noMatchingTimeZones")}
                menuLabel={t("settings.schedules.fields.timeZone")}
                invalid={invalid("timeZone") === "true"}
                aria-describedby={describedBy("timeZone")}
                onChange={(timeZone) => patch({ timeZone })}
              />
              {fieldError("timeZone")}
            </div>
          </div>

          <Show when={props.profiles.length > 0}>
            <div class={form.field}>
              <label class={form.label} for="schedule-profile">
                {t("settings.schedules.fields.profile")}
              </label>
              <Select
                id="schedule-profile"
                value={profile()?.id ?? ""}
                options={profileOptions()}
                placeholder={t("settings.schedules.editor.noProfile")}
                menuLabel={t("settings.schedules.fields.profile")}
                icon={(option) => (
                  <ModelIcon
                    brand={resolveModelBrand(option.profile.model, option.profile.provider)}
                    label={resolveModelIconLabel(
                      props.harnessCatalog,
                      option.profile.provider,
                      option.profile.model,
                    )}
                    size={16}
                  />
                )}
                tag={(option) => <AccountTag harnessId={option.profile.provider} />}
                onChange={(_id, option) => {
                  const catalog = props.harnessCatalog;
                  pickBundle((current) => pickScheduleProfile(current, option.profile, catalog));
                }}
              />
            </div>
          </Show>

          <HarnessFields
            idPrefix="schedule"
            harnesses={harnessEntries()}
            harnessId={draft().provider}
            error={shownError("provider")}
            onSelect={selectHarness}
          />

          <div class={form.gridTwo}>
            <div class={form.field}>
              <label class={form.label} for="schedule-model">
                {t("settings.fields.model")}
              </label>
              <ModelField
                mode="single"
                id="schedule-model"
                harnessId={draft().provider}
                entry={harness()}
                catalog={props.harnessCatalog}
                value={draft().model}
                defaultLabel={t("settings.harnessFields.harnessDefault")}
                menuLabel={t("settings.fields.model")}
                onSelect={(model) =>
                  setDraft((current) => pickScheduleModel(current, model, props.harnessCatalog))
                }
              />
            </div>
            <Show when={reasoning().length > 1}>
              <div class={form.field}>
                <label class={form.label} for="schedule-reasoning">
                  {t("settings.fields.reasoning")}
                </label>
                <Select
                  id="schedule-reasoning"
                  value={draft().thinkingOptionId}
                  options={reasoning()}
                  menuLabel={t("settings.fields.reasoning")}
                  onChange={(reasoningId) => patch({ thinkingOptionId: reasoningId })}
                />
              </div>
            </Show>
            <div class={form.field}>
              <label class={form.label} for="schedule-permissions">
                {t("settings.fields.permissions")}
              </label>
              <Select
                id="schedule-permissions"
                value={draft().permissionId}
                options={permissions()}
                menuLabel={t("settings.fields.permissions")}
                onChange={(permissionId) => patch({ permissionId })}
              />
            </div>
          </div>
          <div class={form.field}>
            <span id="schedule-place" class={form.label}>
              {t("settings.schedules.fields.location")}
            </span>
            <Tabs
              variant="rail"
              stretch
              aria-labelledby="schedule-place"
              items={locations()}
              value={draft().usesWorktree ? "worktree" : "local"}
              onChange={(id) => patch({ usesWorktree: id === "worktree" })}
            />
          </div>
        </fieldset>
      </SettingsScroll>
      <DialogFooter confirm={leaving.confirm()}>
        <Button
          variant="ghost"
          size="sm"
          disabled={store.saving()}
          onClick={(e) => back(isKeyboardActivation(e))}
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!store.connected() || store.saving() || (schedule !== null && !dirty())}
          pending={saveSlow()}
          aria-busy={store.saving() ? "true" : undefined}
          onPointerDown={() => {
            submitByKeyboard = false;
          }}
          onClick={(e) => {
            submitByKeyboard = isKeyboardActivation(e);
          }}
        >
          {schedule ? t("common.actions.save") : t("settings.actions.create")}
        </Button>
      </DialogFooter>
    </form>
  );
}
