import { shouldCollapseList } from "../../lib/collapsibleList";
import type { JSX } from "@solidjs/web";
import { createMemo, createUniqueId, Match, Show, Switch } from "solid-js";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import { MAX_INSTRUCTIONS } from "@ren/protocol/ren/instructions";
import { i18n, t } from "../../lib/i18n/runtime";
import {
  instructionsRowBrand,
  previewInstructions,
  type InstructionsRow,
} from "../../lib/settings/instructions";
import { Keyed } from "../../lib/keyed";
import { resolveHarnessBrand } from "../../lib/harnesses/models";
import { HarnessIcon, ModelIcon } from "../shared/BrandIcons";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CollapseToggle } from "../ui/CollapseToggle";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import { Disclosure } from "../ui/Disclosure";
import form from "../ui/FormControls.module.css";
import { InlineAction } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ArmedButton } from "../ui/ArmedButton";
import { glideSettingsRowsRef } from "./settingsGlide";
import { ErrorBanner } from "../ui/Notice";
import { InlineEmpty, InlineLoading, MessagePane } from "../ui/EmptyPane";
import styles from "./InstructionsSettings.module.css";
import { AddRow, OfflinePane, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import {
  type EditTarget,
  type InstructionsSettingsProps,
  THREAD_TARGET,
  ADD_ROW,
  targetId,
  type EditorProps,
  createInstructionsEditorController,
  createInstructionsSettingsController,
} from "../../lib/settings/instructionsSettingsController";

function instructionsNote(target: EditTarget): string {
  if (target.scope === "thread") return t("settings.instructions.note.thread");
  return target.scope === "harness"
    ? t("settings.instructions.note.harness", { label: target.label })
    : t("settings.instructions.note.model", { label: target.label });
}

const PLACEHOLDER_KEYS: Record<
  EditTarget["scope"],
  | "settings.instructions.placeholder.thread"
  | "settings.instructions.placeholder.harness"
  | "settings.instructions.placeholder.model"
> = {
  thread: "settings.instructions.placeholder.thread",
  harness: "settings.instructions.placeholder.harness",
  family: "settings.instructions.placeholder.model",
  model: "settings.instructions.placeholder.model",
};

function harnessRowIcon(row: InstructionsRow, muted = false) {
  return (
    <HarnessIcon
      brand={resolveHarnessBrand(row.key)}
      label={row.label}
      size={18}
      monochrome={muted}
      class={list.icon}
    />
  );
}

function modelRowIcon(row: InstructionsRow) {
  return (
    <ModelIcon brand={instructionsRowBrand(row)} label={row.label} size={18} class={list.icon} />
  );
}

function RowButton(props: {
  target: { scope: string; key: string };
  label: string;
  subtitle?: string | null | undefined;
  state?: string | undefined;
  icon?: JSX.Element | undefined;
  muted?: boolean | undefined;
  onOpen: () => void;
}) {
  return (
    <BaseButton
      class={`${list.row} ${props.muted ? list.off : ""}`}
      data-instructions-row={targetId(props.target)}
      onClick={() => props.onOpen()}
    >
      {props.icon}
      <span class={list.body}>
        <span class={list.title}>{props.label}</span>
        <Show when={props.subtitle}>
          <span class={`${list.subtitle} ${list.subtitleTruncate}`}>{props.subtitle}</span>
        </Show>
      </span>
      <Show when={props.state}>
        <span
          class={`${list.state} ${styles.preview}`}
          data-tooltip={props.state}
          data-tooltip-overflow="true"
        >
          {props.state}
        </span>
      </Show>
      <ChevronRight size={15} strokeWidth={1.85} class={list.chevron ?? ""} aria-hidden="true" />
    </BaseButton>
  );
}

function SavedRow(props: {
  target: { scope: string; key: string };
  label: string;
  text: string;
  icon?: JSX.Element;
  muted?: boolean;
  onOpen: () => void;
}) {
  const preview = createMemo(() => previewInstructions(props.text));
  return (
    <RowButton
      target={props.target}
      label={props.label}
      subtitle={preview()}
      state={preview() ? undefined : t("settings.instructions.notSet")}
      icon={props.icon}
      muted={props.muted}
      onOpen={props.onOpen}
    />
  );
}

function InstructionsEditor(props: EditorProps) {
  const {
    leaving,
    busy,
    dirty,
    text,
    save,
    saving,
    removing,
    slowSave,
    slowRemove,
    remove,
    problem,
    setProblem,
    change,
    focusField,
  } = createInstructionsEditorController(props);
  useTrailStep({
    label: () =>
      props.target.scope === "thread" ? t("settings.instructions.everyThread") : props.target.label,
    back: leaving.back,
    busy,
    confirming: leaving.confirming,
  });

  return (
    <>
      <ErrorBanner class={parts.banner} message={problem()} onDismiss={() => setProblem(null)} />
      <SettingsScroll>
        <form
          class={parts.form}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div class={form.field}>
            <label class={form.label} for="instructions-text">
              {t("settings.nav.instructions")}
            </label>
            <div class={form.textareaFrame}>
              <textarea
                ref={focusField}
                id="instructions-text"
                name="instructions-text"
                class={`${form.textarea} ${styles.textarea}`}
                rows={8}
                maxlength={MAX_INSTRUCTIONS}
                disabled={busy()}
                placeholder={t(PLACEHOLDER_KEYS[props.target.scope])}
                aria-describedby="instructions-note"
                value={text()}
                onInput={(e) => change(e.currentTarget.value)}
              />
            </div>
            <p id="instructions-note" class={form.hint}>
              {instructionsNote(props.target)}
            </p>
          </div>
        </form>
      </SettingsScroll>
      <DialogFooter
        confirm={leaving.confirm()}
        start={
          <Show when={props.removable}>
            <ArmedButton
              disabled={!props.connected || busy()}
              pending={slowRemove()}
              confirm={remove}
              armKey={targetId(props.target)}
              label={t("settings.actions.remove")}
              confirmLabel={t("settings.actions.confirmRemove")}
              acting={removing()}
            />
          </Show>
        }
      >
        <Button type="button" variant="ghost" size="sm" disabled={busy()} onClick={leaving.back}>
          {t("common.actions.cancel")}
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!dirty() || busy() || !props.connected}
          pending={slowSave()}
          aria-busy={saving() ? "true" : undefined}
          onClick={() => void save()}
        >
          {t("common.actions.save")}
        </Button>
      </DialogFooter>
    </>
  );
}

export default function InstructionsSettings(props: InstructionsSettingsProps) {
  const {
    store,
    page,
    editing,
    threadPrompt,
    threadError,
    coldLoading,
    showColdLoading,
    harnesses,
    models,
    customHarnesses,
    addableHarnesses,
    addable,
    harnessName,
    inactiveRows,
    inactiveOpen,
    open,
    goBack,
    savedText,
    isRemovable,
    saveTarget,
    removeTarget,
    registerEditor,
    listLoadError,
    toggleInactive,
    add,
    setRoot,
  } = createInstructionsSettingsController(props);
  const inactiveCard = () => (
    <div ref={glideSettingsRowsRef()} class={list.groupCard}>
      <Keyed each={inactiveRows()} by={targetId}>
        {(row) => (
          <SavedRow
            target={row()}
            label={row().label}
            text={row().text}
            icon={harnessRowIcon(row(), true)}
            muted
            onOpen={() => open(row())}
          />
        )}
      </Keyed>
    </div>
  );
  const inactiveId = createUniqueId();
  useTrailStep({
    label: () => t("settings.instructions.addTitle"),
    back: goBack,
    when: () => page().kind === "add",
  });

  const listView = () => (
    <>
      <ErrorBanner
        class={parts.banner}
        message={listLoadError()}
        action={t("settings.actions.retry")}
        onAction={() => void store?.forceRefresh()}
      />
      <SettingsScroll>
        <div class={list.list}>
          <p class={parts.lead}>{t("settings.instructions.lead")}</p>
          <Show
            when={store}
            fallback={
              <InlineEmpty class={parts.listInset}>{t("errors.common.notConnected")}</InlineEmpty>
            }
          >
            <Show
              when={!coldLoading()}
              fallback={
                <Show when={showColdLoading()}>
                  <InlineLoading
                    class={parts.listInset}
                    label={t("settings.instructions.loading")}
                    shown
                  />
                </Show>
              }
            >
              <Show
                when={threadPrompt() !== null}
                fallback={
                  <Show
                    when={threadError()}
                    fallback={
                      <InlineEmpty class={parts.listInset}>
                        {t("errors.common.notConnected")}
                      </InlineEmpty>
                    }
                  >
                    {(message) => <ErrorBanner class={parts.listInset} message={message()} />}
                  </Show>
                }
              >
                <SectionHeader as="h3">{t("settings.instructions.section.global")}</SectionHeader>
                <div ref={glideSettingsRowsRef()} class={list.groupCard}>
                  <SavedRow
                    target={THREAD_TARGET}
                    label={THREAD_TARGET.label}
                    text={threadPrompt() ?? ""}
                    onOpen={() => open(THREAD_TARGET)}
                  />
                </div>
              </Show>
              <Switch>
                <Match when={harnesses()}>
                  {(rows) => (
                    <>
                      <SectionHeader as="h3">
                        {t("settings.instructions.section.byHarnessOrModel")}
                      </SectionHeader>
                      <p class={parts.sectionNote}>
                        {t("settings.instructions.section.byHarnessOrModelNote")}
                      </p>
                      <div ref={glideSettingsRowsRef()} class={list.groupCard}>
                        <Keyed each={customHarnesses()} by={targetId}>
                          {(row) => (
                            <SavedRow
                              target={row()}
                              label={row().label}
                              text={row().text}
                              icon={harnessRowIcon(row())}
                              onOpen={() => open(row())}
                            />
                          )}
                        </Keyed>
                        <Keyed each={models()} by={targetId}>
                          {(row) => (
                            <SavedRow
                              target={row()}
                              label={row().label}
                              text={row().text}
                              icon={modelRowIcon(row())}
                              onOpen={() => open(row())}
                            />
                          )}
                        </Keyed>
                        <Show
                          when={rows().active.length > 0}
                          fallback={
                            <BaseButton
                              class={list.row}
                              data-open-harnesses
                              onClick={() => props.onOpenHarnesses()}
                            >
                              <span class={list.body}>
                                <span class={list.title}>
                                  {t("settings.instructions.turnOnHarness")}
                                </span>
                              </span>
                              <ArrowUpRight
                                size={14}
                                strokeWidth={1.85}
                                class={list.chevron ?? ""}
                                aria-hidden="true"
                              />
                            </BaseButton>
                          }
                        >
                          <AddRow
                            data-instructions-row={ADD_ROW}
                            label={t("settings.instructions.addEllipsis")}
                            onClick={add}
                          />
                        </Show>
                      </div>
                      <Switch>
                        <Match when={inactiveRows().length === 1}>
                          <SectionHeader as="h3">
                            {t("settings.instructions.inactive")}
                          </SectionHeader>
                          {inactiveCard()}
                        </Match>
                        <Match when={shouldCollapseList(inactiveRows().length)}>
                          <CollapseToggle
                            controlsId={inactiveId}
                            open={inactiveOpen()}
                            onToggle={toggleInactive}
                          >
                            {t("settings.instructions.inactiveCount", {
                              count: inactiveRows().length,
                            })}
                          </CollapseToggle>
                          <Disclosure id={inactiveId} open={inactiveOpen()}>
                            {inactiveCard()}
                          </Disclosure>
                        </Match>
                      </Switch>
                      <p class={parts.crossLink}>
                        <Localized
                          id="settings.instructions.useSkillPrompt"
                          slots={{
                            action: (label) => (
                              <InlineAction onClick={() => props.onOpenSkills()}>
                                {label}
                              </InlineAction>
                            ),
                          }}
                        />
                      </p>
                    </>
                  )}
                </Match>
                <Match when={!props.connected}>
                  <OfflinePane />
                </Match>
              </Switch>
            </Show>
          </Show>
        </div>
      </SettingsScroll>
    </>
  );

  const addView = () => (
    <SettingsScroll>
      <div class={list.list}>
        <Show when={addableHarnesses().length > 0}>
          <SectionHeader as="h3">{t("settings.nav.harnesses")}</SectionHeader>
          <p class={parts.sectionNote}>{t("settings.instructions.add.harnessesNote")}</p>
          <div ref={glideSettingsRowsRef()} class={list.groupCard}>
            <Keyed each={addableHarnesses()} by={targetId}>
              {(row) => (
                <RowButton
                  target={row()}
                  label={row().label}
                  icon={harnessRowIcon(row())}
                  onOpen={() => open(row())}
                />
              )}
            </Keyed>
          </div>
        </Show>
        <Show when={addable().length > 0}>
          <SectionHeader as="h3">{t("settings.harnesses.models")}</SectionHeader>
          <p class={parts.sectionNote}>{t("settings.instructions.add.modelsNote")}</p>
          <div ref={glideSettingsRowsRef()} class={list.groupCard}>
            <Keyed each={addable()} by={targetId}>
              {(row) => (
                <RowButton
                  target={row()}
                  label={row().label}
                  state={i18n().format.list(row().harnesses.map(harnessName), {
                    type: "unit",
                    style: "short",
                  })}
                  icon={modelRowIcon(row())}
                  onOpen={() => open(row())}
                />
              )}
            </Keyed>
          </div>
        </Show>
        <Show when={addableHarnesses().length + addable().length === 0}>
          <MessagePane
            title={t("settings.instructions.add.emptyTitle")}
            detail={t("settings.instructions.add.emptyDetail")}
          />
        </Show>
      </div>
    </SettingsScroll>
  );

  return (
    <div ref={setRoot} class={parts.view}>
      <Switch fallback={listView()}>
        <Match when={page().kind === "add"}>{addView()}</Match>
        <Match when={editing()} keyed>
          {(target) => (
            <InstructionsEditor
              target={target}
              initial={savedText(target)}
              removable={isRemovable(target)}
              connected={props.connected}
              onSave={(text) => saveTarget(target, text)}
              onRemove={() => removeTarget(target)}
              onBack={goBack}
              onDiscardClose={props.onRequestDialogClose}
              onRegisterCloseGuard={registerEditor}
            />
          )}
        </Match>
      </Switch>
    </div>
  );
}
