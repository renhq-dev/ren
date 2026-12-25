import { batch, createSignal } from "solid-js";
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
  const [editor, setEditor] = createSignal<EditorDraft | null>(null);
  const [pending, setPending] = createSignal<Pending | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const saving = () => pending() !== null;
  const canMutate = () => input.ready() && !saving();

  const replace = (next: EditorDraft | null) => {
    input.resetOptions();
    batch(() => {
      setEditor(next);
      leaving.keep();
      setError(null);
    });
  };

  const close = (focusProfileId?: string | null) => {
    const fallback =
      focusProfileId !== undefined ? focusProfileId : (editor()?.original?.id ?? null);
    replace(null);
    input.onClosed(fallback);
  };

  const drop = () => {
    input.resetOptions();
    setEditor(null);
  };

  const edit = (update: (cur: EditorDraft) => EditorDraft) => {
    const cur = editor();
    if (!cur || saving()) return;
    const next = update(cur);
    if (next.provider !== cur.provider) input.resetOptions();
    leaving.keep();
    setEditor(next);
  };

  const dirty = () => {
    const cur = editor();
    return cur !== null && isDraftDirty(cur);
  };
  const leaving = createDirtyGuard({
    saving,
    dirty,
    back: () => close(),
    close: () => {
      drop();
      input.onRequestDialogClose();
    },
  });

  const guard: SettingsCloseGuard = (reason, departing = false) => {
    if (!editor()) return false;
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
    const cur = editor();
    const upsert = cur && canMutate() && !input.holdsSave?.() ? profileUpsertInput(cur) : null;
    if (!cur || !upsert) return;
    const saved = await run("save", () => input.upsert(upsert, cur.original));
    if (saved) close(savedProfileId(cur, upsert, saved));
  };

  const remove = async (profileId: string) => {
    if (!canMutate()) return;
    if (await run("delete", () => input.remove(profileId))) close(null);
  };

  const move = (profileId: string, delta: -1 | 1) =>
    canMutate() ? run("move", () => input.move(profileId, delta)) : Promise.resolve(null);

  const moveTo = (profileId: string, toIndex: number) => {
    const fn = input.moveTo;
    return canMutate() && fn ? run("move", () => fn(profileId, toIndex)) : Promise.resolve(null);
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
