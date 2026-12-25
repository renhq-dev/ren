import { createMemo, onMount, Show, type Accessor } from "solid-js";
import { isCoarsePointer } from "../../lib/platform/media";
import { createAnimationFrames } from "../../lib/platform/clock";
import type { ArmConfirm } from "../../lib/interaction/confirm";
import { permissionsFieldOptions, reasoningFieldOptions } from "../../lib/settings/harnessFields";
import { Keyed } from "../../lib/keyed";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { ProfileOption, ProfileOptions } from "../../lib/settings/profileOptions";
import {
  profileHarnesses,
  selectDraftHarness,
  selectDraftModel,
  setDraftOption,
  type EditorDraft,
} from "../../lib/settings/profileEditor";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import { Button } from "../ui/Button";
import { DialogFooter, type DialogFooterConfirm } from "../ui/DialogFooter";
import { useDialogTrail } from "../ui/DialogTrail";
import form from "../ui/FormControls.module.css";
import list from "../ui/SettingsList.module.css";
import { HarnessFields } from "./HarnessFields";
import { ArmedButton } from "../ui/ArmedButton";
import { ModelField } from "./ModelField";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { ErrorBanner } from "../ui/States";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import styles from "./ProfilesSettings.module.css";

interface ProfileEditorProps {
  draft: Accessor<EditorDraft>;
  harnessCatalog: readonly HarnessCatalogEntry[];
  harnessOptions: ProfileOptions;
  canMutate: boolean;
  saving: boolean;
  savePending: boolean;
  deleting: boolean;
  deletePending: boolean;
  deleteConfirm: ArmConfirm;
  discardConfirm: DialogFooterConfirm | null;
  onEdit: (update: (draft: EditorDraft) => EditorDraft) => void;
  onSave: () => Promise<void>;
  onCancel: () => void;
}

export function ProfileEditor(props: ProfileEditorProps) {
  const frames = createAnimationFrames();
  const trail = useDialogTrail();
  const draft = () => props.draft();
  let nameInputEl: HTMLInputElement | undefined;
  let formInnerEl: HTMLDivElement | undefined;
  let notesFade: ScrollFadeHandle | undefined;
  let promptFade: ScrollFadeHandle | undefined;

  const harnesses = createMemo(() => profileHarnesses(props.harnessCatalog, draft().provider));
  const harness = createMemo(
    () => harnesses().find((h) => h.provider === draft().provider) ?? null,
  );
  const reasoning = createMemo(() => reasoningFieldOptions(draft(), harness()));
  const permissions = createMemo(() => permissionsFieldOptions(draft(), harness()));

  const selectHarness = (harnessId: string) => {
    const found = harnesses().find((h) => h.provider === harnessId) ?? null;
    props.onEdit((cur) => selectDraftHarness(cur, harnessId, found));
  };
  const selectModel = (modelId: string) => {
    const currentHarness = harness();
    props.onEdit((cur) => selectDraftModel(cur, modelId, currentHarness));
  };
  const editOption = (key: string, value: unknown) =>
    props.onEdit((cur) => setDraftOption(cur, key, value));
  const locked = () => props.saving;
  const optionsLocked = () => locked() || props.harnessOptions.loading();

  const submit = async () => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    await props.onSave();
    if (focused?.isConnected && document.activeElement === document.body)
      focused.focus({ preventScroll: true });
  };

  onMount(() => {
    frames.schedule(() => {
      if (isCoarsePointer()) trail?.backEl()?.focus({ preventScroll: true });
      else nameInputEl?.focus({ preventScroll: true });
    });
  });

  const optionMeta = (option: ProfileOption) => (
    <span class={list.body}>
      <span class={list.title}>{option.label}</span>
      <Show when={option.description}>
        <span class={list.subtitle}>{option.description}</span>
      </Show>
    </span>
  );

  return (
    <form
      class={parts.view}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <SettingsScroll
        scrollFadeOptions={() => ({ contentEl: formInnerEl, observeMutations: false })}
      >
        <div
          ref={(el) => {
            formInnerEl = el;
          }}
          class={parts.form}
        >
          <div class={form.field}>
            <label class={form.label} for="profile-name">
              Name
            </label>
            <input
              ref={(el) => {
                nameInputEl = el;
              }}
              id="profile-name"
              type="text"
              class={form.input}
              enterkeyhint="done"
              placeholder="e.g. Opus Extra"
              disabled={locked()}
              value={draft().name}
              onInput={(e) => {
                const name = e.currentTarget.value;
                props.onEdit((cur) => ({ ...cur, name }));
              }}
            />
          </div>

          <HarnessFields
            idPrefix="profile"
            harnesses={harnesses()}
            harnessId={draft().provider}
            disabled={locked()}
            onSelect={selectHarness}
          />

          <div class={form.field}>
            <label class={form.label} for="profile-model">
              Model
            </label>
            <ModelField
              mode="single"
              id="profile-model"
              harnessId={draft().provider}
              entry={harness()}
              catalog={props.harnessCatalog}
              value={draft().model}
              defaultLabel="Harness default"
              disabled={locked()}
              menuLabel="Model"
              onSelect={selectModel}
            />
          </div>

          <div class={form.gridTwo}>
            <div class={form.field}>
              <label class={form.label} for="profile-reasoning">
                Reasoning
              </label>
              <Select
                id="profile-reasoning"
                disabled={locked()}
                value={draft().thinkingOptionId}
                options={reasoning()}
                menuLabel="Reasoning"
                onChange={(reasoningId) =>
                  props.onEdit((cur) => ({ ...cur, thinkingOptionId: reasoningId }))
                }
              />
            </div>

            <div class={form.field}>
              <label class={form.label} for="profile-permissions">
                Permissions
              </label>
              <Select
                id="profile-permissions"
                disabled={locked()}
                value={draft().permissionId}
                options={permissions()}
                menuLabel="Permissions"
                onChange={(permissionId) => props.onEdit((cur) => ({ ...cur, permissionId }))}
              />
            </div>
          </div>

          <Show when={props.harnessOptions.error()}>
            {(problem) => (
              <div class={form.field}>
                <span class={form.label}>Options</span>
                <ErrorBanner
                  message={`Couldn't load this model's options. ${problem()}`}
                  action="Retry"
                  disabled={locked()}
                  onAction={() => props.harnessOptions.retry()}
                />
              </div>
            )}
          </Show>

          <Show when={props.harnessOptions.available().length > 0}>
            <div class={form.field}>
              <span class={form.label}>Options</span>
              <div class={`${list.groupCard} ${parts.formCard}`}>
                <Keyed each={props.harnessOptions.available()} by={(c) => c.key}>
                  {(c) => {
                    const value = () => {
                      const key = c().key;
                      if (key in draft().options) return draft().options[key];
                      const defaults = props.harnessOptions.defaults();
                      return key in defaults ? defaults[key] : c().defaultValue;
                    };
                    const picked = () => {
                      const current = draft().options[c().key];
                      return typeof current === "string" ? current : "";
                    };
                    return (
                      <Show
                        when={c().type === "toggle"}
                        fallback={
                          <div class={list.row}>
                            {optionMeta(c())}
                            <Select
                              id={`profile-opt-${c().key}`}
                              class={styles.optionSelect}
                              aria-label={c().label}
                              disabled={optionsLocked()}
                              value={picked()}
                              options={[
                                { value: "", label: "Harness default" },
                                ...(c().choices ?? []),
                              ]}
                              onChange={(next) => editOption(c().key, next)}
                            />
                          </div>
                        }
                      >
                        <div class={list.row}>
                          {optionMeta(c())}
                          <Switch
                            checked={Boolean(value())}
                            aria-label={c().label}
                            disabled={optionsLocked()}
                            onChange={(next) => editOption(c().key, next)}
                          />
                        </div>
                      </Show>
                    );
                  }}
                </Keyed>
              </div>
            </div>
          </Show>

          <div class={form.field}>
            <label class={form.label} for="profile-notes">
              Notes
            </label>
            <div class={form.textareaFrame}>
              <textarea
                ref={(el) => {
                  notesFade = attachScrollFade(el, {
                    size: SCROLL_FADE_SM,
                    observeMutations: false,
                    framedFocus: true,
                  });
                }}
                id="profile-notes"
                class={form.textarea}
                disabled={locked()}
                rows={2}
                placeholder="When to use this profile…"
                aria-describedby="profile-notes-hint"
                value={draft().notes}
                onInput={(e) => {
                  const notes = e.currentTarget.value;
                  props.onEdit((cur) => ({ ...cur, notes }));
                  notesFade?.update();
                }}
              />
            </div>
            <p id="profile-notes-hint" class={form.hint}>
              Shown in picker and to orchestrating threads
            </p>
          </div>

          <div class={form.field}>
            <label class={form.label} for="profile-prompt">
              Instructions
            </label>
            <div class={form.textareaFrame}>
              <textarea
                ref={(el) => {
                  promptFade = attachScrollFade(el, {
                    size: SCROLL_FADE_SM,
                    observeMutations: false,
                    framedFocus: true,
                  });
                }}
                id="profile-prompt"
                class={form.textarea}
                disabled={locked()}
                rows={3}
                placeholder="For example: Review only. Don't edit files, and list the most serious problems first."
                aria-describedby="profile-prompt-hint"
                value={draft().systemPrompt}
                onInput={(e) => {
                  const systemPrompt = e.currentTarget.value;
                  props.onEdit((cur) => ({ ...cur, systemPrompt }));
                  promptFade?.update();
                }}
              />
            </div>
            <p id="profile-prompt-hint" class={form.hint}>
              New threads only
            </p>
          </div>
        </div>
      </SettingsScroll>

      <DialogFooter
        confirm={props.discardConfirm}
        start={
          <Show when={draft().original}>
            {(original) => (
              <ArmedButton
                disabled={!props.canMutate}
                pending={props.deletePending}
                confirm={props.deleteConfirm}
                armKey={original().id}
                label="Delete"
                confirmLabel="Confirm delete"
                acting={props.deleting}
              />
            )}
          </Show>
        }
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.saving}
          onClick={() => props.onCancel()}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={
            !draft().name.trim() ||
            !props.canMutate ||
            props.harnessOptions.holdsSave(draft().options)
          }
          pending={props.savePending}
          aria-busy={(props.saving && !props.deleting) || undefined}
        >
          {draft().original ? "Save" : "Create"}
        </Button>
      </DialogFooter>
    </form>
  );
}
