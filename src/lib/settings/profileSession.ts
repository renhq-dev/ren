import { createSignal } from "solid-js";
import { errorText } from "../errorText";
import type { ProfileInput } from "../daemon/daemon";
import {
  dropDraftOptions,
  isDraftDirty,
  profileUpsertInput,
  savedProfileId,
  type EditorDraft,
} from "./profileEditor";
import type { Profile } from "../harnesses/profiles";
import { createDirtyGuard, type SettingsCloseGuard } from "./settingsDirtyGuard";

type Pending = "save" | "delete" | "move";

export function createProfileSession(input: {
  ready: () => boolean;
  holdsSave?: () => boolean;
  resetOptions: () => void;
  upsert: (input: ProfileInput, base: Profile | null) => Promise<Profile[]>;
  remove: (profileId: string) => Promise<Profile[]>;
  move: (profileId: string, delta: -1 | 1) => Promise<Profile[]>;
  moveTo?: (profileId: string, toIndex: number) => Promise<Profile[]>;
  onRequestDialogClose: () => void;
  onClosed: (focusProfileId: string | null) => void;
}) {
  const [editor, setEditorSignal] = createSignal<EditorDraft | null>(null);
  let latestEditor: EditorDraft | null = null;
  const setEditor = (
    next: EditorDraft | null | ((prev: EditorDraft | null) => EditorDraft | null),
  ) => {
    setEditorSignal((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      latestEditor = value;
      return value;
    });
  };
  const [pending, setPendingSignal] = createSignal<Pending | null>(null);
  let latestPending: Pending | null = null;
  const setPending = (next: Pending | null) => {
    latestPending = next;
    setPendingSignal(next);
  };
  const [error, setError] = createSignal<string | null>(null);

  const saving = () => pending() !== null;
  const isSaving = () => latestPending !== null;
  const canMutate = () => input.ready() && !saving();
  const canMutateNow = () => input.ready() && !isSaving();

  const replace = (next: EditorDraft | null) => {
    input.resetOptions();
    setEditor(next);
    leaving.keep();
    setError(null);
  };

  const close = (focusProfileId?: string | null) => {
    const fallback =
      focusProfileId !== undefined ? focusProfileId : (latestEditor?.original?.id ?? null);
    replace(null);
    input.onClosed(fallback);
  };

  const drop = () => {
    input.resetOptions();
    setEditor(null);
  };

  const edit = (update: (cur: EditorDraft) => EditorDraft) => {
    const cur = latestEditor;
    if (!cur || isSaving()) return;
    const next = update(cur);
    if (next.harnessId !== cur.harnessId) input.resetOptions();
    leaving.keep();
    setEditor(next);
  };

  const dirtyNow = () => {
    const cur = latestEditor;
    return cur !== null && isDraftDirty(cur);
  };
  const leaving = createDirtyGuard({
    saving: isSaving,
    dirty: dirtyNow,
    back: () => close(),
    close: () => {
      drop();
      input.onRequestDialogClose();
    },
  });

  const guard: SettingsCloseGuard = (reason, departing = false) => {
    if (!latestEditor) return false;
    const held = leaving.guard(reason);
    if (!held && !departing) drop();
    return held;
  };

  const run = async <T>(kind: Pending, action: () => Promise<T>): Promise<T | null> => {
    setPending(kind);
    setError(null);
    try {
      return await action();
    } catch (err) {
      setError(errorText(err));
      return null;
    } finally {
      setPending(null);
    }
  };

  const save = async () => {
    const cur = latestEditor;
    const upsert = cur && canMutateNow() && !input.holdsSave?.() ? profileUpsertInput(cur) : null;
    if (!cur || !upsert) return;
    const saved = await run("save", () => input.upsert(upsert, cur.original));
    if (saved) close(savedProfileId(cur, upsert, saved));
  };

  const remove = async (profileId: string) => {
    if (!canMutateNow()) return;
    if (await run("delete", () => input.remove(profileId))) close(null);
  };

  const move = (profileId: string, delta: -1 | 1) =>
    canMutateNow() ? run("move", () => input.move(profileId, delta)) : Promise.resolve(null);

  const moveTo = (profileId: string, toIndex: number) => {
    const fn = input.moveTo;
    return canMutateNow() && fn ? run("move", () => fn(profileId, toIndex)) : Promise.resolve(null);
  };

  return {
    editor,
    pending,
    error,
    setError,
    discardConfirm: leaving.confirm,
    confirming: leaving.confirming,
    saving,
    canMutate,
    open: replace,
    edit,
    prune: (keys: readonly string[]) => setEditor((cur) => cur && dropDraftOptions(cur, keys)),
    back: leaving.back,
    guard,
    save,
    remove,
    move,
    moveTo,
  };
}
