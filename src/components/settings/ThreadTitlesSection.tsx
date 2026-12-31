import { MAX_TITLE_INSTRUCTIONS } from "@ren/protocol/ren/config";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import {
  describeAutoDetail,
  describeAutoPick,
  lacksFastModel,
  noFastModelLabel,
  type AutoLine,
  type AutoPick,
} from "../../lib/settings/autoModel";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
} from "../../lib/settings/settingsDirtyGuard";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import {
  applyTitlesEdit,
  assignModel,
  hasTitlesChanges,
  NO_TITLES_EDIT,
  pickForSlot,
  samePick,
  titleModels,
  type ThreadTitles,
  type ThreadTitlesDraft,
  type ThreadTitlesEdit,
  type TitleModels,
} from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { InlineAction } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import form from "../ui/FormControls.module.css";
import { ModelField, type ModelFieldTarget } from "./ModelField";
import list from "../ui/SettingsList.module.css";
import { LoadingPane, MessagePane } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { TargetLabel } from "./TargetLabel";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

export function AutoHint(props: { id?: string; line: AutoLine }) {
  return (
    <p id={props.id} class={form.hint} data-auto-hint="">
      <Show when={props.line.target} fallback={props.line.text}>
        {(target) => (
          <Localized
            id="settings.autoModel.usingRich"
            slots={{ target: () => <TargetLabel display={target()} iconSize={13} /> }}
          />
        )}
      </Show>
    </p>
  );
}

export interface AutoModelFormProps {
  store: SystemStore;
  catalog: readonly HarnessCatalogEntry[];
  autoPick: AutoPick | null;
  connected: boolean;
  busy: boolean;
}

interface TitlesFormProps extends AutoModelFormProps {
  titles: ThreadTitles;
  draft: ThreadTitlesDraft;
  noFastModel: boolean;
  onModels: (models: TitleModels) => void;
  onInstructions: (instructions: string) => void;
}

function TitlesForm(props: TitlesFormProps) {
  const enabled = () => props.store.pendingTitles() ?? props.titles.enabled;
  const savedTargets = createMemo<readonly (ModelFieldTarget | null)[]>(() => [
    props.titles.primary,
    props.titles.fallback,
    ...props.titles.rest,
    props.draft.primary,
    props.draft.fallback,
  ]);
  const autoLine = createMemo(() =>
    props.draft.primary ? null : describeAutoPick(props.autoPick, props.catalog),
  );
  const text = () => props.draft.instructions;

  let styleFade: ScrollFadeHandle | undefined;
  createEffect(
    text,
    () => {
      scheduleAnimationFrame(() => styleFade?.update());
    },
    { defer: true },
  );

  const choose = (
    slot: "primary" | "fallback",
    pick: { provider: string; model: string } | null,
  ) => {
    const next = pick
      ? pickForSlot(
          props.titles,
          props.draft,
          slot,
          { harness: pick.provider, model: pick.model },
          props.catalog,
        )
      : null;
    props.onModels(titleModels(assignModel(props.draft, slot, next)));
  };
  const takenByPrimary = (harness: string, modelId: string) =>
    samePick(
      pickForSlot(
        props.titles,
        props.draft,
        "fallback",
        { harness, model: modelId },
        props.catalog,
      ),
      props.draft.primary,
    );

  return (
    <SettingsScroll>
      <div class={parts.form}>
        <div class={`${list.groupCard} ${parts.formCard}`}>
          <div class={list.row}>
            <div class={list.body}>
              <span class={list.title}>{t("settings.threadTitles.autoNameToggle")}</span>
              <Show when={props.noFastModel}>
                <span class={list.subtitle}>{noFastModelLabel()}</span>
              </Show>
            </div>
            <Toggle
              checked={enabled() && !props.noFastModel}
              aria-label={t("settings.threadTitles.title")}
              disabled={
                props.noFastModel || props.store.pendingTitles() !== null || !props.connected
              }
              onChange={() => void props.store.toggleTitles()}
            />
          </div>
        </div>
        <div class={form.gridTwo}>
          <div class={form.field}>
            <label class={form.label} for="thread-titles-primary">
              {t("settings.threadTitles.primaryModel")}
            </label>
            <ModelField
              mode="combined"
              id="thread-titles-primary"
              emptyLabel={t("settings.autoModel.auto")}
              emptyDetail={describeAutoDetail(props.autoPick)}
              value={props.draft.primary}
              saved={savedTargets()}
              catalog={props.catalog}
              disabled={props.busy}
              menuLabel={t("settings.threadTitles.primaryModel")}
              aria-describedby={autoLine() ? "thread-titles-primary-hint" : undefined}
              onSelect={(pick) => choose("primary", pick)}
            />
            <Show when={autoLine()}>
              {(line) => <AutoHint id="thread-titles-primary-hint" line={line()} />}
            </Show>
          </div>
          <div class={form.field}>
            <label class={form.label} for="thread-titles-fallback">
              {t("settings.threadTitles.fallbackModel")}
            </label>
            <ModelField
              mode="combined"
              id="thread-titles-fallback"
              emptyLabel={t("settings.fields.none")}
              value={props.draft.fallback}
              saved={savedTargets()}
              catalog={props.catalog}
              disabled={props.busy || !props.draft.primary}
              isModelDisabled={takenByPrimary}
              menuLabel={t("settings.threadTitles.fallbackModel")}
              onSelect={(pick) => choose("fallback", pick)}
            />
          </div>
        </div>
        <div class={form.field}>
          <div class={form.labelActionRow}>
            <label class={form.label} for="thread-titles-style">
              {t("settings.threadTitles.styleInstructions")}
            </label>
            <InlineAction
              disabled={props.busy || !text().trim()}
              onClick={() => props.onInstructions("")}
            >
              {t("settings.threadTitles.resetDefault")}
            </InlineAction>
          </div>
          <div class={form.textareaFrame}>
            <textarea
              ref={ownedRef((el) => {
                const fade = attachScrollFade(el, {
                  size: SCROLL_FADE_SM,
                  observeMutations: false,
                  framedFocus: true,
                });
                styleFade = fade;
                return () => {
                  fade.stop();
                  if (styleFade === fade) styleFade = undefined;
                };
              })}
              id="thread-titles-style"
              class={form.textarea}
              rows={3}
              maxlength={MAX_TITLE_INSTRUCTIONS}
              disabled={props.busy}
              placeholder={t("settings.threadTitles.stylePlaceholder")}
              value={text()}
              onInput={(e) => props.onInstructions(e.currentTarget.value)}
            />
          </div>
        </div>
      </div>
    </SettingsScroll>
  );
}

export interface AutoModelSectionProps extends Omit<AutoModelFormProps, "busy"> {
  banner: () => JSX.Element;
  onBack: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

interface ThreadTitlesSectionProps extends AutoModelSectionProps {
  onDiscardClose: () => void;
}

export function ThreadTitlesSection(props: ThreadTitlesSectionProps) {
  const store = untrack(() => props.store);
  const [edit, setEdit] = createSignal<ThreadTitlesEdit>(NO_TITLES_EDIT);
  const [activating, setActivating] = createSignal(false);
  const saving = () => store.savingTitles();
  const slow = createDelayedPending(saving);
  const dirty = () => {
    const titles = store.titles();
    return !!titles && hasTitlesChanges(titles, edit());
  };

  const leaving = createDirtyGuard({
    saving,
    dirty,
    back: () => props.onBack(),
    close: () => {
      setEdit(NO_TITLES_EDIT);
      props.onDiscardClose();
    },
  });

  const noFastModel = createMemo(() => {
    const titles = store.titles();
    return !!titles && lacksFastModel(titles.primary, props.autoPick);
  });
  const showsFooter = createMemo(() => {
    if (!activating()) return dirty() || saving() || leaving.confirming();
    const titles = store.titles();
    return !!titles && hasTitlesChanges(titles, { ...edit(), models: null });
  });

  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), leaving.guard);

  const save = async () => {
    leaving.keep();
    setEdit(await store.saveTitles(edit(), noFastModel()));
  };

  const activate = async (models: TitleModels) => {
    setActivating(true);
    const left = await store.saveTitles({ models, instructions: null }, true);
    setEdit((current) => ({ ...current, models: left.models }));
    setActivating(false);
  };

  const editModels = (models: TitleModels) => {
    leaving.keep();
    setEdit((current) => ({ ...current, models }));
    if (noFastModel() && models.primary) void activate(models);
  };

  const editInstructions = (instructions: string) => {
    leaving.keep();
    setEdit((current) => ({ ...current, instructions }));
  };

  useTrailStep({
    label: () => t("settings.threadTitles.title"),
    back: leaving.back,
    busy: saving,
    confirming: leaving.confirming,
  });

  return (
    <>
      {props.banner()}
      <Show
        when={store.titles()}
        fallback={
          <Show
            when={props.connected}
            fallback={<MessagePane title={t("errors.common.notConnected")} />}
          >
            <LoadingPane label={t("settings.threadTitles.loading")} />
          </Show>
        }
      >
        {(titles) => (
          <>
            <TitlesForm
              store={store}
              titles={titles()}
              draft={applyTitlesEdit(titles(), edit())}
              catalog={props.catalog}
              autoPick={props.autoPick}
              noFastModel={noFastModel()}
              busy={saving() || !props.connected}
              connected={props.connected}
              onModels={editModels}
              onInstructions={editInstructions}
            />
            <Show when={showsFooter()}>
              <DialogFooter
                status={dirty() ? t("settings.status.unsaved") : undefined}
                confirm={leaving.confirm()}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!dirty() || saving()}
                  onClick={() => setEdit(NO_TITLES_EDIT)}
                >
                  {t("settings.dirtyGuard.discard")}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!dirty() || saving() || !props.connected}
                  pending={slow()}
                  aria-busy={saving() ? "true" : undefined}
                  onClick={() => void save()}
                >
                  {t("common.actions.save")}
                </Button>
              </DialogFooter>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}
