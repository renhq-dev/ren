import { MAX_TITLE_INSTRUCTIONS } from "@ren/protocol/ren/config";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import {
  AUTO_USING,
  describeAutoDetail,
  describeAutoPick,
  lacksFastModel,
  NO_FAST_MODEL,
  type AutoLine,
  type AutoPick,
} from "../../lib/settings/autoModel";
import { createDelayedPending } from "../../lib/pending";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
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
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import form from "../ui/FormControls.module.css";
import { ModelField, type ModelFieldTarget } from "./ModelField";
import list from "../ui/SettingsList.module.css";
import { LoadingPane, MessagePane } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { TargetLabel } from "../ui/TargetLabel";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

export function AutoHint(props: { id?: string; line: AutoLine }) {
  return (
    <p id={props.id} class={form.hint} data-auto-hint="">
      <Show when={props.line.target} fallback={props.line.text}>
        {(target) => (
          <>
            {AUTO_USING} <TargetLabel display={target()} iconSize={13} />
          </>
        )}
      </Show>
    </p>
  );
}

interface TitlesFormProps {
  store: SystemStore;
  titles: ThreadTitles;
  draft: ThreadTitlesDraft;
  catalog: readonly HarnessCatalogEntry[];
  autoPick: AutoPick | null;
  noFastModel: boolean;
  busy: boolean;
  connected: boolean;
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
  createEffect(on(text, () => scheduleAnimationFrame(() => styleFade?.update()), { defer: true }));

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
              <span class={list.title}>Auto-name new threads</span>
              <Show when={props.noFastModel}>
                <span class={list.subtitle}>{NO_FAST_MODEL}</span>
              </Show>
            </div>
            <Toggle
              checked={enabled() && !props.noFastModel}
              aria-label="Thread titles"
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
              Primary model
            </label>
            <ModelField
              mode="combined"
              id="thread-titles-primary"
              emptyLabel="Auto"
              emptyDetail={describeAutoDetail(props.autoPick)}
              value={props.draft.primary}
              saved={savedTargets()}
              catalog={props.catalog}
              disabled={props.busy}
              menuLabel="Primary model"
              aria-describedby={autoLine() ? "thread-titles-primary-hint" : undefined}
              onSelect={(pick) => choose("primary", pick)}
            />
            <Show when={autoLine()}>
              {(line) => <AutoHint id="thread-titles-primary-hint" line={line()} />}
            </Show>
          </div>
          <div class={form.field}>
            <label class={form.label} for="thread-titles-fallback">
              Fallback model
            </label>
            <ModelField
              mode="combined"
              id="thread-titles-fallback"
              emptyLabel="None"
              value={props.draft.fallback}
              saved={savedTargets()}
              catalog={props.catalog}
              disabled={props.busy || !props.draft.primary}
              isModelDisabled={takenByPrimary}
              menuLabel="Fallback model"
              onSelect={(pick) => choose("fallback", pick)}
            />
          </div>
        </div>
        <div class={form.field}>
          <div class={form.labelActionRow}>
            <label class={form.label} for="thread-titles-style">
              Style instructions
            </label>
            <InlineAction
              disabled={props.busy || !text().trim()}
              onClick={() => props.onInstructions("")}
            >
              Reset default
            </InlineAction>
          </div>
          <div class={form.textareaFrame}>
            <textarea
              ref={(el) => {
                styleFade = attachScrollFade(el, {
                  size: SCROLL_FADE_SM,
                  observeMutations: false,
                  framedFocus: true,
                });
              }}
              id="thread-titles-style"
              class={form.textarea}
              rows={3}
              maxLength={MAX_TITLE_INSTRUCTIONS}
              disabled={props.busy}
              placeholder="Default style: a short lowercase topic of 1 or 2 words"
              value={text()}
              onInput={(e) => props.onInstructions(e.currentTarget.value)}
            />
          </div>
        </div>
      </div>
    </SettingsScroll>
  );
}

interface ThreadTitlesSectionProps {
  store: SystemStore;
  catalog: readonly HarnessCatalogEntry[];
  autoPick: AutoPick | null;
  connected: boolean;
  banner: () => JSX.Element;
  onBack: () => void;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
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
    batch(() => {
      setEdit((current) => ({ ...current, models: left.models }));
      setActivating(false);
    });
  };

  const editModels = (models: TitleModels) => {
    batch(() => {
      leaving.keep();
      setEdit((current) => ({ ...current, models }));
      if (noFastModel() && models.primary) void activate(models);
    });
  };

  const editInstructions = (instructions: string) => {
    leaving.keep();
    setEdit((current) => ({ ...current, instructions }));
  };

  useTrailStep({
    label: () => "Thread titles",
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
          <Show when={props.connected} fallback={<MessagePane title="Not connected" />}>
            <LoadingPane label="Loading thread titles" />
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
              <DialogFooter status={dirty() ? "Unsaved" : undefined} confirm={leaving.confirm()}>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!dirty() || saving()}
                  onClick={() => setEdit(NO_TITLES_EDIT)}
                >
                  Discard
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!dirty() || saving() || !props.connected}
                  pending={slow()}
                  aria-busy={saving() || undefined}
                  onClick={() => void save()}
                >
                  Save
                </Button>
              </DialogFooter>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}
