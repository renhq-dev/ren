import { shouldCollapseList } from "../../lib/collapsibleList";
import type { JSX } from "@solidjs/web";
import {
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { createAnimationFrames } from "../../lib/platform/clock";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import type { InstructionsScope } from "@ren/protocol/ren/instructions";
import { instructionsEntry, MAX_INSTRUCTIONS } from "@ren/protocol/ren/instructions";
import { getHostConfigStore } from "../../lib/daemon/hostConfigStore";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { bindObserver } from "../../lib/interaction/reactive";
import { errorText } from "../../lib/errorText";
import { i18n, t } from "../../lib/i18n/runtime";
import { bindHostResource } from "../../lib/settings/hostResource";
import {
  addableModels,
  harnessRows,
  instructionsRowBrand,
  modelRows,
  previewInstructions,
  type InstructionsRow,
  type InstructionsTarget,
} from "../../lib/settings/instructions";
import {
  useInstructions,
  type InstructionsTargetRequest,
} from "../../lib/settings/instructionsStore";
import { Keyed } from "../../lib/keyed";
import {
  formatHarnessLabel,
  resolveHarnessBrand,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createDelayedPending, PANE_LOADING_DELAY_MS } from "../../lib/pending";
import { usePageCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import {
  createSettingsDirtyForm,
  createSettingsDrilldown,
} from "../../lib/settings/settingsListPage";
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
import { AddRow, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

interface EditTarget extends InstructionsTarget {
  label: string;
}

type Page = { kind: "list" } | { kind: "add" } | { kind: "edit"; target: EditTarget };

interface InstructionsSettingsProps {
  client: RenDaemonClient | null;
  connected: boolean;
  onOpenHarnesses: () => void;
  onOpenSkills: () => void;
  harnessCatalog: readonly HarnessCatalogEntry[];
  entryPage?: InstructionsTargetRequest | null;
  onEntryPageShown?: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
  onRequestDialogClose: () => void;
}

const THREAD_TARGET: EditTarget = {
  scope: "thread",
  key: "all",
  get label() {
    return t("settings.instructions.everyThread");
  },
};

const ADD_ROW = "add:entry";

const targetId = (target: { scope: string; key: string }) => `${target.scope}:${target.key}`;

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

interface EditorProps {
  target: EditTarget;
  initial: string | null;
  removable: boolean;
  connected: boolean;
  onSave: (text: string) => Promise<void>;
  onRemove: () => Promise<void>;
  onBack: () => void;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

function InstructionsEditor(props: EditorProps) {
  const frames = createAnimationFrames();
  const [draft, setDraft] = createSignal<string | null>(null);
  const baseline = createMemo<string>((prev = untrack(() => props.initial ?? "")) =>
    props.initial !== null && draft() === null ? props.initial : prev,
  );
  const text = () => draft() ?? baseline();
  const [saving, setSaving] = createSignal(false);
  const [removing, setRemoving] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const busy = () => saving() || removing();
  const slowSave = createDelayedPending(saving);
  const slowRemove = createDelayedPending(removing);
  const dirty = () => text() !== baseline();
  let fieldEl: HTMLTextAreaElement | undefined;

  const { leaving } = createSettingsDirtyForm({
    saving: busy,
    dirty,
    back: () => props.onBack(),
    close: () => props.onDiscardClose(),
    registerCloseGuard: (guard) => props.onRegisterCloseGuard(guard),
  });

  const remove = createArmConfirm({
    targetKey: () => (props.removable ? targetId(props.target) : null),
    onConfirm: () => {
      if (busy()) return;
      setRemoving(true);
      setProblem(null);
      void (async () => {
        try {
          await props.onRemove();
          props.onBack();
        } catch (err: unknown) {
          setProblem(t("settings.instructions.removeFailed", { error: errorText(err) }));
        } finally {
          setRemoving(false);
        }
      })();
    },
  });

  const save = async () => {
    if (!dirty() || busy()) return;
    leaving.keep();
    setSaving(true);
    setProblem(null);
    try {
      await props.onSave(text());
      props.onBack();
    } catch (err) {
      setProblem(t("settings.instructions.saveFailed", { error: errorText(err) }));
    } finally {
      setSaving(false);
    }
  };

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
                ref={(el) => {
                  fieldEl = el;
                  frames.schedule(() => fieldEl?.focus({ preventScroll: true }));
                }}
                id="instructions-text"
                class={`${form.textarea} ${styles.textarea}`}
                rows={8}
                maxlength={MAX_INSTRUCTIONS}
                disabled={busy()}
                placeholder={t(PLACEHOLDER_KEYS[props.target.scope])}
                aria-describedby="instructions-note"
                value={text()}
                onInput={(e) => {
                  leaving.keep();
                  const next = e.currentTarget.value;
                  setDraft(next === baseline() ? null : next);
                }}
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
  const store = useInstructions();
  const [page, setPage] = createSignal<Page>({ kind: "list" });
  const [inactiveChoice, setInactiveChoice] = createSignal<boolean | null>(null);
  let viewEl: HTMLDivElement | undefined;
  const drilldown = createSettingsDrilldown({ getRoot: () => viewEl });

  const hostConfig = createMemo(() => (props.client ? getHostConfigStore(props.client) : null));
  const threadPrompt = () => hostConfig()?.config()?.appendSystemPrompt ?? null;
  const threadError = () => {
    const err = hostConfig()?.error() ?? null;
    return err ? t("settings.instructions.loadEveryThreadFailed", { error: err }) : null;
  };
  const file = () => store?.file() ?? null;
  const coldLoading = () =>
    Boolean(store) &&
    props.connected &&
    ((threadPrompt() === null && !threadError()) || (!file() && store?.status() !== "error"));
  const showColdLoading = createDelayedPending(coldLoading, PANE_LOADING_DELAY_MS);
  const harnesses = createMemo(() => {
    const current = file();
    return current ? harnessRows(current, props.harnessCatalog) : null;
  });
  const models = createMemo(() => {
    const current = file();
    return current ? modelRows(current, props.harnessCatalog) : [];
  });
  const customHarnesses = createMemo(
    () => harnesses()?.active.filter((row) => row.text.trim()) ?? [],
  );
  const addableHarnesses = createMemo(
    () => harnesses()?.active.filter((row) => !row.text.trim()) ?? [],
  );
  const addable = createMemo(() => {
    const current = file();
    return current ? addableModels(current, props.harnessCatalog) : [];
  });
  const harnessNames = createMemo(
    () =>
      new Map(
        props.harnessCatalog.map((entry) => [
          entry.provider,
          formatHarnessLabel(entry.provider, entry.label),
        ]),
      ),
  );
  const harnessName = (harnessId: string) =>
    harnessNames().get(harnessId) ?? formatHarnessLabel(harnessId);
  const inactiveRows = () => harnesses()?.missing ?? [];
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
  const inactiveOpen = () => inactiveChoice() ?? false;
  const editing = createMemo(() => {
    const current = page();
    return current.kind === "edit" ? current.target : null;
  });

  onSettled(() => {
    void store?.reload();
  });

  bindHostResource(
    () => (props.connected ? hostConfig() : null),
    (configStore) => {
      void configStore.refresh().catch(() => {});
    },
  );

  const focusRow = (id: string) =>
    drilldown.focusSelectors([
      `[data-instructions-row="${CSS.escape(id)}"]`,
      `[data-instructions-row="${CSS.escape(ADD_ROW)}"]`,
    ]);

  const goBack = () => {
    const from = page();
    setPage({ kind: "list" });
    if (from.kind === "edit") {
      if (
        from.target.scope === "harness" &&
        inactiveRows().some((row) => row.key === from.target.key)
      ) {
        setInactiveChoice(true);
      }
      focusRow(targetId(from.target));
    } else if (from.kind === "add") {
      focusRow(ADD_ROW);
    }
  };

  const findRow = (scope: InstructionsScope, key: string): InstructionsRow | null => {
    const rows = harnesses();
    const all = [...(rows?.active ?? []), ...(rows?.missing ?? []), ...models(), ...addable()];
    return all.find((row) => row.scope === scope && row.key === key) ?? null;
  };

  const editTarget = (scope: InstructionsTarget["scope"], key: string): EditTarget | null => {
    if (scope === "thread") return THREAD_TARGET;
    const row = findRow(scope, key);
    return row ? { scope, key, label: row.label } : null;
  };

  bindObserver(
    () => {
      const entry = props.entryPage;
      return entry && (entry.scope === "thread" || file()) ? entry : null;
    },
    (entry) => {
      props.onEntryPageShown?.();
      const target = editTarget(entry.scope, entry.key);
      if (entry.edit && target) {
        setPage({ kind: "edit", target });
        return;
      }
      setPage({ kind: "list" });
      if (entry.scope === "harness" && inactiveRows().some((row) => row.key === entry.key)) {
        setInactiveChoice(true);
      }
      focusRow(targetId(entry));
    },
  );

  const registerEditor = usePageCloseGuard((guard) => props.onRegisterCloseGuard(guard), {
    isNested: () => page().kind !== "list",
    back: goBack,
  });

  const savedText = (target: EditTarget): string | null => {
    if (target.scope === "thread") return threadPrompt();
    const tableName =
      target.scope === "harness" ? "harnesses" : target.scope === "family" ? "families" : "models";
    return file()?.[tableName][target.key]?.text ?? "";
  };

  const isRemovable = (target: EditTarget) => {
    const current = file();
    return (
      target.scope !== "thread" &&
      current !== null &&
      instructionsEntry(current, target.scope, target.key) !== null
    );
  };

  const saveTarget = async (target: EditTarget, text: string) => {
    if (target.scope === "thread") {
      const configStore = hostConfig();
      if (!configStore) throw new Error(t("errors.common.notConnected"));
      await configStore.patch({ appendSystemPrompt: text });
      return;
    }
    if (!store) throw new Error(t("errors.common.notConnected"));
    await store.save({ scope: target.scope, key: target.key, text });
  };

  const removeTarget = async (target: EditTarget) => {
    if (!store || target.scope === "thread") return;
    await store.save({ scope: target.scope, key: target.key, remove: true });
  };

  const open = (row: EditTarget) =>
    setPage({ kind: "edit", target: { scope: row.scope, key: row.key, label: row.label } });

  useTrailStep({
    label: () => t("settings.instructions.addTitle"),
    back: goBack,
    when: () => page().kind === "add",
  });

  const listLoadError = () => {
    const err = store?.error();
    return err ? t("settings.instructions.loadFailed", { error: err }) : null;
  };

  const listView = () => (
    <>
      <ErrorBanner
        class={parts.banner}
        message={listLoadError()}
        action={t("settings.actions.retry")}
        onAction={() => void store?.reload()}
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
                            onClick={() => setPage({ kind: "add" })}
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
                            onToggle={() => setInactiveChoice(!inactiveOpen())}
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
                  <MessagePane title={t("errors.common.notConnected")} />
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
    <div
      ref={(el) => {
        viewEl = el;
      }}
      class={parts.view}
    >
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
