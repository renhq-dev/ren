import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  on,
  Show,
  Switch,
  untrack,
  type JSX,
} from "solid-js";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Plus from "lucide-solid/icons/plus";
import type { InstructionsScope } from "@ren/protocol/ren/instructions";
import { instructionsEntry, MAX_INSTRUCTIONS } from "@ren/protocol/ren/instructions";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { errorText } from "../../lib/errorText";
import {
  addableModels,
  harnessRows,
  instructionsRowBrand,
  modelRows,
  previewInstructions,
  type InstructionsRow,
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
import {
  createDirtyGuard,
  useCloseGuard,
  usePageCloseGuard,
  type RegisterCloseGuard,
} from "../../lib/settings/settingsDirtyGuard";
import { Button } from "../ui/Button";
import { CollapseToggle } from "../ui/CollapseToggle";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import { Disclosure } from "../ui/Disclosure";
import form from "../ui/FormControls.module.css";
import { HarnessIcon } from "../ui/HarnessIcon";
import { InlineAction } from "../ui/InlineLink";
import { ModelIcon } from "../ui/ModelIcon";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ArmedButton } from "./ArmedButton";
import { glideSettingsRows } from "./settingsGlide";
import { ErrorBanner, InlineEmpty, InlineLoading, MessagePane } from "../ui/States";
import styles from "./InstructionsSettings.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

type EditTarget = { scope: InstructionsScope | "thread"; key: string; label: string };

type Page = { kind: "list" } | { kind: "add" } | { kind: "edit"; target: EditTarget };

interface InstructionsSettingsProps {
  client: RenDaemonClient | null;
  connected: boolean;
  isRemoteHost?: boolean;
  primaryHostLabel?: string;
  onSwitchToPrimary?: () => void;
  onOpenHarnesses: () => void;
  onOpenSkills: () => void;
  harnessCatalog: readonly HarnessCatalogEntry[];
  entryPage?: InstructionsTargetRequest | null;
  onEntryPageShown?: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
  onRequestDialogClose: () => void;
}

const THREAD_TARGET: EditTarget = { scope: "thread", key: "all", label: "Every thread" };

const ADD_ROW = "add:entry";

const targetId = (target: { scope: string; key: string }) => `${target.scope}:${target.key}`;

function instructionsNote(target: EditTarget): string {
  if (target.scope === "thread")
    return "Applies to every thread on this host when it starts or reloads.";
  const where =
    target.scope === "harness"
      ? `in ${target.label} threads`
      : `in threads running ${target.label}`;
  return `Added after your Every thread instructions, only ${where}. Applies when they start or reload.`;
}

const PLACEHOLDERS: Record<EditTarget["scope"], string> = {
  thread:
    "For example: I'm new to Rust, so explain the why. Start with the answer, then the details. Ask before adding dependencies or deleting files.",
  harness: "For example: Don't start subagents unless I ask.",
  family: "For example: You tend to over-explain. Keep replies under five sentences.",
  model: "For example: You tend to over-explain. Keep replies under five sentences.",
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
  subtitle?: string | null;
  state?: string;
  icon?: JSX.Element;
  muted?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      class={`${list.row} ${props.muted ? list.off : ""}`}
      data-instructions-row={targetId(props.target)}
      onClick={() => props.onOpen()}
    >
      {props.icon}
      <span class={list.body}>
        <span class={list.title}>{props.label}</span>
        <Show when={props.subtitle}>
          <span
            class={`${list.subtitle} ${styles.subtitle}`}
            data-tooltip={props.subtitle ?? undefined}
            data-tooltip-overflow="true"
          >
            {props.subtitle}
          </span>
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
      <ChevronRight size={15} strokeWidth={1.85} class={list.chevron} aria-hidden="true" />
    </button>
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
      state={preview() ? undefined : "Not set"}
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
  const [baseline, setBaseline] = createSignal(untrack(() => props.initial ?? ""));
  const [draft, setDraft] = createSignal<string | null>(null);
  const text = () => draft() ?? baseline();
  const [saving, setSaving] = createSignal(false);
  const [removing, setRemoving] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const busy = () => saving() || removing();
  const slowSave = createDelayedPending(saving);
  const slowRemove = createDelayedPending(removing);
  const dirty = () => text() !== baseline();
  let fieldEl: HTMLTextAreaElement | undefined;

  createEffect(() => {
    const next = props.initial;
    if (next !== null && draft() === null) setBaseline(next);
  });

  const leaving = createDirtyGuard({
    saving: busy,
    dirty,
    back: () => props.onBack(),
    close: () => props.onDiscardClose(),
  });
  useCloseGuard(props.onRegisterCloseGuard, leaving.guard);

  const remove = createArmConfirm({
    targetKey: () => (props.removable ? targetId(props.target) : null),
    onConfirm: () => {
      if (busy()) return;
      setRemoving(true);
      setProblem(null);
      props
        .onRemove()
        .then(() => props.onBack())
        .catch((err: unknown) =>
          setProblem(`Couldn't remove these instructions. ${errorText(err)}`),
        )
        .finally(() => setRemoving(false));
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
      setProblem(`Couldn't save these instructions. ${errorText(err)}`);
    } finally {
      setSaving(false);
    }
  };

  useTrailStep({ label: () => props.target.label, back: leaving.back, busy });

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
              Instructions
            </label>
            <div class={form.textareaFrame}>
              <textarea
                ref={(el) => {
                  fieldEl = el;
                  requestAnimationFrame(() => fieldEl?.focus({ preventScroll: true }));
                }}
                id="instructions-text"
                class={`${form.textarea} ${styles.textarea}`}
                rows={8}
                maxLength={MAX_INSTRUCTIONS}
                disabled={busy()}
                placeholder={PLACEHOLDERS[props.target.scope]}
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
              label="Remove"
              confirmLabel="Confirm remove"
              acting={removing()}
            />
          </Show>
        }
      >
        <Button type="button" variant="ghost" size="sm" disabled={busy()} onClick={leaving.back}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!dirty() || busy() || !props.connected}
          pending={slowSave()}
          aria-busy={saving() || undefined}
          onClick={() => void save()}
        >
          Save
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

  const threadPrompt = () => store?.threadPrompt() ?? null;
  const threadError = () => store?.threadPromptError() ?? null;
  const file = () => store?.file() ?? null;
  const coldLoading = () =>
    !props.isRemoteHost &&
    Boolean(store) &&
    props.connected &&
    ((threadPrompt() === null && !threadError()) || (!file() && store?.status() !== "error"));
  const showColdLoading = createDelayedPending(coldLoading, PANE_LOADING_DELAY_MS);
  const harnesses = createMemo(() => (file() ? harnessRows(file()!, props.harnessCatalog) : null));
  const models = createMemo(() => (file() ? modelRows(file()!, props.harnessCatalog) : []));
  const customHarnesses = createMemo(
    () => harnesses()?.active.filter((row) => row.text.trim()) ?? [],
  );
  const addableHarnesses = createMemo(
    () => harnesses()?.active.filter((row) => !row.text.trim()) ?? [],
  );
  const addable = createMemo(() => (file() ? addableModels(file()!, props.harnessCatalog) : []));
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
  const inactiveOpen = () => inactiveChoice() ?? false;
  const editing = createMemo(() => {
    const current = page();
    return current.kind === "edit" ? current.target : null;
  });

  createEffect(
    on(
      () => props.isRemoteHost,
      (remote) => {
        if (!remote) void store?.reload();
      },
    ),
  );

  createEffect(() => {
    const client = !props.isRemoteHost && props.connected ? props.client : null;
    if (!props.isRemoteHost) void store?.loadThreadPrompt(client);
  });

  const focusRow = (id: string) =>
    requestAnimationFrame(() => {
      const find = (rowId: string) =>
        viewEl?.querySelector<HTMLElement>(`[data-instructions-row="${CSS.escape(rowId)}"]`);
      const row = find(id) ?? find(ADD_ROW);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: "nearest" });
    });

  const goBack = () => {
    const from = page();
    setPage({ kind: "list" });
    if (from.kind === "edit") {
      if (
        from.target.scope === "harness" &&
        harnesses()?.missing.some((row) => row.key === from.target.key)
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

  const editTarget = (scope: InstructionsScope | "thread", key: string): EditTarget | null => {
    if (scope === "thread") return THREAD_TARGET;
    const row = findRow(scope, key);
    return row ? { scope, key, label: row.label } : null;
  };

  createEffect(() => {
    const entry = props.entryPage;
    if (!entry || (entry.scope !== "thread" && !file())) return;
    untrack(() => {
      props.onEntryPageShown?.();
      const target = editTarget(entry.scope, entry.key);
      if (entry.edit && target) {
        setPage({ kind: "edit", target });
        return;
      }
      setPage({ kind: "list" });
      if (entry.scope === "harness" && harnesses()?.missing.some((row) => row.key === entry.key)) {
        setInactiveChoice(true);
      }
      focusRow(targetId(entry));
    });
  });

  const registerEditor = usePageCloseGuard(props.onRegisterCloseGuard, {
    isNested: () => page().kind !== "list",
    back: goBack,
  });

  const savedText = (target: EditTarget): string | null => {
    if (target.scope === "thread") return threadPrompt();
    const tableName =
      target.scope === "harness" ? "harnesses" : target.scope === "family" ? "families" : "models";
    return file()?.[tableName][target.key]?.text ?? "";
  };

  const isRemovable = (target: EditTarget) =>
    target.scope !== "thread" &&
    file() !== null &&
    instructionsEntry(file()!, target.scope, target.key) !== null;

  const saveTarget = async (target: EditTarget, text: string) => {
    if (target.scope === "thread") {
      if (!props.client) throw new Error("Not connected");
      const { config } = await props.client.config.patch({ appendSystemPrompt: text });
      store?.setThreadPrompt(config.appendSystemPrompt ?? text);
      return;
    }
    if (!store) throw new Error("Not connected");
    await store.save({ scope: target.scope, key: target.key, text });
  };

  const removeTarget = async (target: EditTarget) => {
    if (!store || target.scope === "thread") return;
    await store.save({ scope: target.scope, key: target.key, remove: true });
  };

  const open = (row: EditTarget) =>
    setPage({ kind: "edit", target: { scope: row.scope, key: row.key, label: row.label } });

  useTrailStep({
    label: () => "Add harness or model",
    back: goBack,
    when: () => page().kind === "add",
  });

  const listView = () => (
    <>
      <Show when={!props.isRemoteHost}>
        <ErrorBanner
          class={parts.banner}
          message={store?.error() ? `Couldn't load instructions. ${store.error()}` : null}
          action="Retry"
          onAction={() => void store?.reload()}
        />
      </Show>
      <SettingsScroll>
        <div class={list.list}>
          <p class={parts.lead}>
            What your threads should always know. They read this when they start and follow it
            throughout.
          </p>
          <Show
            when={!props.isRemoteHost}
            fallback={
              <div ref={glideSettingsRows} class={list.groupCard}>
                <Show
                  when={props.onSwitchToPrimary}
                  fallback={
                    <div class={list.row}>
                      <span class={list.body}>
                        <span class={list.title}>Primary host only</span>
                        <span class={list.subtitle}>
                          Instructions apply from {props.primaryHostLabel ?? "the primary host"}
                        </span>
                      </span>
                    </div>
                  }
                >
                  {(switchHost) => (
                    <button
                      type="button"
                      class={list.row}
                      data-switch-primary
                      onClick={() => switchHost()()}
                    >
                      <span class={list.body}>
                        <span class={list.title}>Primary host only</span>
                        <span class={list.subtitle}>
                          Instructions apply from {props.primaryHostLabel ?? "the primary host"}
                        </span>
                      </span>
                      <span class={list.state}>Switch</span>
                      <ArrowUpRight
                        size={14}
                        strokeWidth={1.85}
                        class={list.chevron}
                        aria-hidden="true"
                      />
                    </button>
                  )}
                </Show>
              </div>
            }
          >
            <Show
              when={store}
              fallback={<InlineEmpty class={styles.inline}>Not connected</InlineEmpty>}
            >
              <Show
                when={!coldLoading()}
                fallback={
                  <Show when={showColdLoading()}>
                    <InlineLoading class={styles.inline} label="Loading instructions" shown />
                  </Show>
                }
              >
                <Show
                  when={threadPrompt() !== null}
                  fallback={
                    <Show
                      when={threadError()}
                      fallback={<InlineEmpty class={styles.inline}>Not connected</InlineEmpty>}
                    >
                      {(message) => <ErrorBanner class={styles.listBanner} message={message()} />}
                    </Show>
                  }
                >
                  <div ref={glideSettingsRows} class={list.groupCard}>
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
                        <SectionHeader as="h3" class={styles.section}>
                          By harness or model
                        </SectionHeader>
                        <p class={parts.sectionNote}>
                          Each one has its own habits. Correct one here without changing the rest.
                        </p>
                        <div ref={glideSettingsRows} class={list.groupCard}>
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
                              <button
                                type="button"
                                class={list.row}
                                data-open-harnesses
                                onClick={() => props.onOpenHarnesses()}
                              >
                                <span class={list.body}>
                                  <span class={list.title}>Turn on a harness</span>
                                </span>
                                <ArrowUpRight
                                  size={14}
                                  strokeWidth={1.85}
                                  class={list.chevron}
                                  aria-hidden="true"
                                />
                              </button>
                            }
                          >
                            <RowButton
                              target={{ scope: "add", key: "entry" }}
                              label="Add harness or model…"
                              icon={
                                <Plus
                                  size={18}
                                  strokeWidth={2}
                                  class={`${list.icon} ${styles.addIcon}`}
                                  aria-hidden="true"
                                />
                              }
                              onOpen={() => setPage({ kind: "add" })}
                            />
                          </Show>
                        </div>
                        <Show when={rows().missing.length > 0}>
                          <CollapseToggle
                            open={inactiveOpen()}
                            onToggle={() => setInactiveChoice(!inactiveOpen())}
                          >
                            Inactive ({rows().missing.length})
                          </CollapseToggle>
                          <Disclosure open={inactiveOpen()}>
                            <div ref={glideSettingsRows} class={list.groupCard}>
                              <Keyed each={rows().missing} by={targetId}>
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
                          </Disclosure>
                        </Show>
                        <p class={parts.crossLink}>
                          Only matters for certain tasks?{" "}
                          <InlineAction onClick={() => props.onOpenSkills()}>
                            Use a skill
                          </InlineAction>
                        </p>
                      </>
                    )}
                  </Match>
                  <Match when={!props.connected}>
                    <MessagePane title="Not connected" />
                  </Match>
                </Switch>
              </Show>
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
          <SectionHeader as="h3">Harnesses</SectionHeader>
          <p class={parts.sectionNote}>For how a tool works, like when it starts subagents.</p>
          <div ref={glideSettingsRows} class={list.groupCard}>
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
          <SectionHeader as="h3">Models</SectionHeader>
          <p class={parts.sectionNote}>
            For how a model behaves, like writing too much, in any harness.
          </p>
          <div ref={glideSettingsRows} class={list.groupCard}>
            <Keyed each={addable()} by={targetId}>
              {(row) => (
                <RowButton
                  target={row()}
                  label={row().label}
                  state={row().harnesses.map(harnessName).join(", ")}
                  icon={modelRowIcon(row())}
                  onOpen={() => open(row())}
                />
              )}
            </Keyed>
          </div>
        </Show>
        <Show when={addableHarnesses().length + addable().length === 0}>
          <MessagePane
            title="Everything added"
            detail="Every available harness and model already has instructions."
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
