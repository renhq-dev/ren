import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDirtyGuard,
  useCloseGuard,
  usePageCloseGuard,
  type SettingsCloseGuard,
} from "./settingsDirtyGuard";

let dispose = () => {};
afterEach(() => dispose());

function setup(initial: { dirty?: boolean; saving?: boolean } = {}) {
  const state = { dirty: initial.dirty ?? false, saving: initial.saving ?? false };
  const left: string[] = [];
  const raw = createDirtyGuard({
    saving: () => state.saving,
    dirty: () => state.dirty,
    back: () => void left.push("back"),
    close: () => void left.push("close"),
  });
  const leaving = {
    ...raw,
    back: () => {
      raw.back();
      flush();
    },
    guard: (reason: "escape" | "close") => {
      const res = raw.guard(reason);
      flush();
      return res;
    },
    hold: (leave: () => void) => {
      const res = raw.hold(leave);
      flush();
      return res;
    },
    confirm: () => {
      const res = raw.confirm();
      return res
        ? {
            ...res,
            onKeep: () => {
              res.onKeep();
              flush();
            },
            onConfirm: () => {
              res.onConfirm();
              flush();
            },
          }
        : null;
    },
  };
  return { state, left, leaving };
}

describe("createDirtyGuard", () => {
  it("steps back at once from a clean drill-in, by Back or Escape", () => {
    const { left, leaving } = setup();
    leaving.back();
    expect(left).toEqual(["back"]);
    expect(leaving.guard("escape")).toBe(true);
    expect(left).toEqual(["back", "back"]);
    expect(leaving.confirm()).toBeNull();
  });

  it("asks before leaving dirty edits, and a second Escape keeps editing", () => {
    const { left, leaving } = setup({ dirty: true });
    expect(leaving.guard("escape")).toBe(true);
    expect(leaving.confirming()).toBe(true);
    expect(leaving.guard("escape")).toBe(true);
    expect(leaving.confirming()).toBe(false);
    expect(left).toEqual([]);
  });

  it("discards toward the exit asked for last, and Keep editing leaves nowhere", () => {
    const { left, leaving } = setup({ dirty: true });
    leaving.back();
    leaving.confirm()!.onKeep();
    expect([leaving.confirm(), left]).toEqual([null, []]);

    leaving.back();
    expect(leaving.guard("close")).toBe(true);
    leaving.confirm()!.onConfirm();
    expect([leaving.confirm(), left]).toEqual([null, ["close"]]);

    leaving.guard("close");
    leaving.back();
    leaving.confirm()!.onConfirm();
    expect(left).toEqual(["close", "back"]);

    expect(leaving.hold(() => void left.push("elsewhere"))).toBe(true);
    leaving.confirm()!.onConfirm();
    expect(left).toEqual(["close", "back", "elsewhere"]);
  });

  it("lets a clean close or tab switch through", () => {
    const { left, leaving } = setup();
    expect(leaving.guard("close")).toBe(false);
    expect([leaving.confirming(), left]).toEqual([false, []]);
  });

  it("blocks every way out while saving", () => {
    const { left, leaving } = setup({ dirty: true, saving: true });
    leaving.back();
    expect(leaving.guard("escape")).toBe(true);
    expect(leaving.guard("close")).toBe(true);
    expect([leaving.confirming(), left]).toEqual([false, []]);
  });
});

describe("close guard registration", () => {
  function mount(nested: boolean) {
    let registered: SettingsCloseGuard | null = null;
    const back = vi.fn();
    const registerChild = createRoot((disposeRoot) => {
      dispose = disposeRoot;
      return usePageCloseGuard((guard) => (registered = guard), { isNested: () => nested, back });
    });
    flush();
    return { guard: () => registered, registerChild, back };
  }

  it("asks the open page first, then steps back on Escape and lets a close through", () => {
    const { guard, registerChild, back } = mount(true);
    const asked: unknown[][] = [];
    let holds = true;
    const disposeChild = createRoot((disposeRoot) => {
      useCloseGuard(registerChild, (...args) => (asked.push(args), holds));
      return disposeRoot;
    });
    flush();
    expect(guard()!("close", true)).toBe(true);
    expect(guard()!("escape")).toBe(true);
    expect(asked).toEqual([
      ["close", true],
      ["escape", undefined],
    ]);
    expect(back).not.toHaveBeenCalled();

    holds = false;
    expect(guard()!("close")).toBe(false);
    expect(guard()!("escape")).toBe(true);
    expect(back).toHaveBeenCalledOnce();

    disposeChild();
    asked.length = 0;
    expect(guard()!("escape")).toBe(true);
    expect(asked).toEqual([]);
  });

  it("stays out of the way on the root page and unregisters on dispose", () => {
    const { guard, back } = mount(false);
    expect(guard()!("escape")).toBe(false);
    expect(back).not.toHaveBeenCalled();
    dispose();
    expect(guard()).toBeNull();
  });
});
