import { createMemo, createSignal, onSettled, untrack } from "solid-js";
import { createAnimationFrames } from "../platform/clock";
import type { InstructionsScope } from "@ren/protocol/ren/instructions";
import { instructionsEntry } from "@ren/protocol/ren/instructions";
import { getHostConfigStore } from "../daemon/hostConfigStore";
import { createArmConfirm } from "../interaction/confirm";
import { bindObserver } from "../interaction/reactive";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { bindHostResource } from "./hostResource";
import {
  addableModels,
  harnessRows,
  modelRows,
  type InstructionsRow,
  type InstructionsTarget,
} from "./instructions";
import { useInstructions, type InstructionsTargetRequest } from "./instructionsStore";
import { formatHarnessLabel, type HarnessCatalogEntry } from "../harnesses/models";
import type { RenDaemonClient } from "../daemon/daemon";
import { createDelayedPending, PANE_LOADING_DELAY_MS } from "../pending";
import { usePageCloseGuard, type RegisterCloseGuard } from "./settingsDirtyGuard";
import { createSettingsDirtyForm, createSettingsDrilldown } from "./settingsListPage";

export interface EditTarget extends InstructionsTarget {
  label: string;
}

type Page = { kind: "list" } | { kind: "add" } | { kind: "edit"; target: EditTarget };

export interface InstructionsSettingsProps {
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

export const THREAD_TARGET: EditTarget = {
  scope: "thread",
  key: "all",
  get label() {
    return t("settings.instructions.everyThread");
  },
};

export const ADD_ROW = "add:entry";

export const targetId = (target: { scope: string; key: string }) => `${target.scope}:${target.key}`;

export interface EditorProps {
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

export function createInstructionsEditorController(props: EditorProps) {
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

  const change = (next: string) => {
    leaving.keep();
    setDraft(next === baseline() ? null : next);
  };
  const focusField = (el: HTMLTextAreaElement) =>
    frames.schedule(() => el.focus({ preventScroll: true }));
  return {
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
  };
}
export function createInstructionsSettingsController(props: InstructionsSettingsProps) {
  const store = useInstructions();
  const [page, setPage] = createSignal<Page>({ kind: "list" });
  const [inactiveOpen, setInactiveOpen] = createSignal(false);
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
          entry.harnessId,
          formatHarnessLabel(entry.harnessId, entry.label),
        ]),
      ),
  );
  const harnessName = (harnessId: string) =>
    harnessNames().get(harnessId) ?? formatHarnessLabel(harnessId);
  const inactiveRows = () => harnesses()?.missing ?? [];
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
        setInactiveOpen(true);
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
        setInactiveOpen(true);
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

  const listLoadError = () => {
    const err = store?.error();
    return err ? t("settings.instructions.loadFailed", { error: err }) : null;
  };

  const toggleInactive = () => setInactiveOpen((open) => !open);
  const add = () => setPage({ kind: "add" });
  const setRoot = (el: HTMLDivElement) => {
    viewEl = el;
  };
  return {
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
  };
}
