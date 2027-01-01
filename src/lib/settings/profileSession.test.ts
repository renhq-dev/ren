import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { ProfileInput } from "../daemon/daemon";
import { profileDraft, setDraftOption } from "./profileEditor";
import { createProfileSession } from "./profileSession";
import type { Profile } from "../harnesses/profiles";

const saved: Profile = { id: "opus", name: "Opus", harnessId: "claude", model: "opus" };

let dispose = () => {};

function setup() {
  const calls = {
    resets: 0,
    dialogCloses: 0,
    closed: [] as (string | null)[],
    upserts: [] as ProfileInput[],
  };
  let settle: { resolve: (list: Profile[]) => void; reject: (err: Error) => void } | null = null;
  const later = () =>
    new Promise<Profile[]>((resolve, reject) => {
      settle = { resolve, reject };
    });
  const out = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [ready, setReady] = createSignal(true);
    const [holdsSave, setHoldsSave] = createSignal(false);
    const session = createProfileSession({
      ready,
      holdsSave,
      resetOptions: () => void (calls.resets += 1),
      upsert: (input) => {
        calls.upserts.push(input);
        return later();
      },
      remove: () => later(),
      move: () => later(),
      moveTo: () => later(),
      onRequestDialogClose: () => void (calls.dialogCloses += 1),
      onClosed: (id) => void calls.closed.push(id),
    });
    const tick = () => new Promise<void>((resolve) => setTimeout(resolve));
    const wrappedSession = {
      ...session,
      open: (draft: Parameters<typeof session.open>[0]) => {
        session.open(draft);
        flush();
      },
      edit: (update: Parameters<typeof session.edit>[0]) => {
        session.edit(update);
        flush();
      },
      back: () => {
        session.back();
        flush();
      },
      guard: (reason: "escape" | "close", departing?: boolean) => {
        const res = session.guard(reason, departing);
        flush();
        return res;
      },
      save: () => {
        const promise = session.save();
        flush();
        return promise;
      },
      remove: (id: string) => {
        const promise = session.remove(id);
        flush();
        return promise;
      },
      move: (id: string, delta: -1 | 1) => {
        const promise = session.move(id, delta);
        flush();
        return promise;
      },
      moveTo: (id: string, toIndex: number) => {
        const promise = session.moveTo(id, toIndex);
        flush();
        return promise;
      },
    };
    return {
      session: wrappedSession,
      calls,
      setReady: (next: boolean) => {
        setReady(next);
        flush();
      },
      setHoldsSave: (next: boolean) => {
        setHoldsSave(next);
        flush();
      },
      resolve: async (list: Profile[]) => {
        settle!.resolve(list);
        await tick();
        flush();
      },
      reject: async (message: string) => {
        settle!.reject(new Error(message));
        await tick();
        flush();
      },
      openDirty: () => {
        wrappedSession.open(profileDraft(saved));
        wrappedSession.edit((cur) => ({ ...cur, name: "Opus 2" }));
      },
    };
  });
  flush();
  return out;
}

describe("createProfileSession", () => {
  afterEach(() => dispose());

  it("lets Settings close or switch tabs while no editor is open", () => {
    const { session } = setup();
    expect(session.guard("close")).toBe(false);
    expect(session.guard("escape")).toBe(false);
  });

  it("drops a clean editor on close and lets it through", () => {
    const { session, calls } = setup();
    session.open(profileDraft(saved));
    const resets = calls.resets;
    expect(session.guard("close")).toBe(false);
    expect(session.editor()).toBeNull();
    expect(calls.resets).toBe(resets + 1);
  });

  it("approves a swipe on a clean editor without tearing it down, so a caught swipe returns to the editor", () => {
    const { session, calls } = setup();
    session.open(profileDraft(saved));
    const resets = calls.resets;
    expect(session.guard("close", true)).toBe(false);
    expect(session.editor()?.original?.id).toBe("opus");
    expect(calls.resets).toBe(resets);
    expect(calls.closed).toEqual([]);

    expect(session.guard("close")).toBe(false);
    expect(session.editor()).toBeNull();
  });

  it("holds a swipe on a dirty editor behind Keep or Discard", () => {
    const { session, openDirty } = setup();
    openDirty();
    expect(session.guard("close", true)).toBe(true);
    expect(session.discardConfirm()).not.toBeNull();
    expect(session.editor()?.name).toBe("Opus 2");
  });

  it("asks before a dirty Escape, and a second Escape keeps editing", () => {
    const { session, calls, openDirty } = setup();
    openDirty();
    expect(session.guard("escape")).toBe(true);
    expect(session.discardConfirm()).not.toBeNull();
    expect(session.guard("escape")).toBe(true);
    expect(session.discardConfirm()).toBeNull();
    expect(session.editor()?.name).toBe("Opus 2");
    expect(calls.closed).toEqual([]);
  });

  it("returns a clean Escape to the list and focuses the profile it opened", () => {
    const { session, calls } = setup();
    session.open(profileDraft(saved));
    expect(session.guard("escape")).toBe(true);
    expect(session.editor()).toBeNull();
    expect(calls.closed).toEqual(["opus"]);
  });

  it("holds a dirty tab switch behind Keep or Discard", () => {
    const { session, calls, openDirty } = setup();
    openDirty();
    expect(session.guard("close")).toBe(true);
    session.discardConfirm()!.onKeep();
    flush();
    expect(session.discardConfirm()).toBeNull();
    expect(session.editor()?.name).toBe("Opus 2");

    expect(session.guard("close")).toBe(true);
    session.discardConfirm()!.onConfirm();
    flush();
    expect(session.editor()).toBeNull();
    expect(calls.dialogCloses).toBe(1);
    expect(calls.closed).toEqual([]);
  });

  it("discards back to the list from a dirty Back", () => {
    const { session, calls, openDirty } = setup();
    openDirty();
    session.back();
    session.discardConfirm()!.onConfirm();
    flush();
    expect(session.editor()).toBeNull();
    expect(calls.closed).toEqual(["opus"]);
    expect(calls.dialogCloses).toBe(0);
  });

  it("clears a discard prompt on any edit, and resets options only on a harness change", () => {
    const { session, calls, openDirty } = setup();
    openDirty();
    session.back();
    const resets = calls.resets;
    session.edit((cur) => setDraftOption(cur, "fast", true));
    expect(session.discardConfirm()).toBeNull();
    expect(calls.resets).toBe(resets);
    session.edit((cur) => ({ ...cur, harnessId: "codex" }));
    expect(calls.resets).toBe(resets + 1);
  });

  it("keeps the draft and shows the error when a save fails, and blocks every way out while it runs", async () => {
    const { session, calls, reject, openDirty } = setup();
    openDirty();
    void session.save();
    expect(session.pending()).toBe("save");
    expect(session.canMutate()).toBe(false);
    expect(session.guard("close")).toBe(true);
    expect(session.guard("escape")).toBe(true);
    session.back();
    expect(session.discardConfirm()).toBeNull();

    await reject("Config is locked");
    expect(session.pending()).toBeNull();
    expect(session.error()).toBe("Config is locked");
    expect(session.editor()?.name).toBe("Opus 2");
    expect(calls.closed).toEqual([]);
  });

  it("saves against the original profile and returns focus to the saved ID", async () => {
    const { session, calls, resolve, openDirty } = setup();
    openDirty();
    void session.save();
    expect(calls.upserts).toEqual([
      { id: "opus", name: "Opus 2", harnessId: "claude", model: "opus" },
    ]);
    await resolve([{ ...saved, name: "Opus 2" }]);
    expect(session.editor()).toBeNull();
    expect(calls.closed).toEqual(["opus"]);
  });

  it("refuses to save a blank name or while not ready", () => {
    const { session, calls, setReady } = setup();
    session.open(profileDraft(saved));
    session.edit((cur) => ({ ...cur, name: "  " }));
    void session.save();
    session.edit((cur) => ({ ...cur, name: "Opus 2" }));
    setReady(false);
    void session.save();
    expect(calls.upserts).toEqual([]);
    expect(session.pending()).toBeNull();
  });

  it("ignores edits while a save is pending, saves the draft it sent, and edits again after a failure", async () => {
    const { session, calls, resolve, reject, openDirty } = setup();
    openDirty();
    void session.save();
    session.edit((cur) => ({ ...cur, name: "Opus 3" }));
    expect(session.editor()?.name).toBe("Opus 2");
    await reject("Config is locked");
    expect(session.editor()?.name).toBe("Opus 2");
    expect(session.saving()).toBe(false);
    session.edit((cur) => ({ ...cur, notes: "retry" }));
    expect(session.editor()?.notes).toBe("retry");

    void session.save();
    expect(calls.upserts.at(-1)).toMatchObject({ name: "Opus 2", notes: "retry" });
    session.edit((cur) => ({ ...cur, notes: "late" }));
    await resolve([{ ...saved, name: "Opus 2" }]);
    expect(session.editor()).toBeNull();
    expect(calls.upserts).toHaveLength(2);
  });

  it("ignores edits while a delete is pending and keeps the draft when it fails", async () => {
    const { session, reject, openDirty } = setup();
    openDirty();
    void session.remove("opus");
    session.edit((cur) => ({ ...cur, name: "Gone" }));
    expect(session.editor()?.name).toBe("Opus 2");
    await reject("offline");
    expect(session.editor()?.name).toBe("Opus 2");
    expect(session.canMutate()).toBe(true);
  });

  it("holds Save while carried options wait for the new model's options", () => {
    const { session, calls, setHoldsSave, openDirty } = setup();
    openDirty();
    setHoldsSave(true);
    void session.save();
    expect(calls.upserts).toEqual([]);
    setHoldsSave(false);
    void session.save();
    expect(calls.upserts).toHaveLength(1);
  });

  it("returns the new order from a move, or null with the error when it fails", async () => {
    const { session, resolve, reject } = setup();
    const moved = session.move("opus", 1);
    expect(session.pending()).toBe("move");
    await resolve([saved]);
    await expect(moved).resolves.toEqual([saved]);

    const failed = session.move("opus", -1);
    await reject("offline");
    await expect(failed).resolves.toBeNull();
    expect(session.error()).toBe("offline");

    const movedTo = session.moveTo("opus", 0);
    expect(session.pending()).toBe("move");
    await resolve([saved]);
    await expect(movedTo).resolves.toEqual([saved]);

    const failedTo = session.moveTo("opus", 1);
    await reject("patch failed");
    await expect(failedTo).resolves.toBeNull();
    expect(session.error()).toBe("patch failed");
  });
});
