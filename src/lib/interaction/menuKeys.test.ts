import { describe, expect, it, vi } from "vitest";
import {
  FIRST_MENU_ITEM,
  focusFirstMenuItem,
  SELECTED_OPTION_FIRST,
  type MenuFocusEnv,
} from "./menuKeys";

describe("focusFirstMenuItem", () => {
  const setup = () => {
    const frames = new Map<number, () => void>();
    let next = 0;
    let active: Element | null = null;
    const env: MenuFocusEnv = {
      requestFrame: (callback) => {
        frames.set(++next, callback);
        return next;
      },
      cancelFrame: (handle) => frames.delete(handle),
      activeElement: () => active,
    };
    const opener = { id: "opener" } as unknown as Element;
    const item = { focus: vi.fn() };
    const panel = { querySelector: vi.fn(() => item) };
    const flush = () => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback();
    };
    return {
      env,
      opener,
      item,
      panel,
      flush,
      frames,
      setActive: (el: Element | null) => (active = el),
    };
  };

  it("moves focus from the opener to the first enabled item on the next frame", () => {
    const { env, opener, item, panel, flush, setActive } = setup();
    setActive(opener);
    focusFirstMenuItem(() => panel, opener, env);
    expect(item.focus).not.toHaveBeenCalled();
    flush();
    expect(panel.querySelector).toHaveBeenCalledWith(FIRST_MENU_ITEM);
    expect(item.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("cancels the frame when the menu closes first", () => {
    const { env, opener, item, panel, flush, frames, setActive } = setup();
    setActive(opener);
    const cancel = focusFirstMenuItem(() => panel, opener, env);
    cancel();
    expect(frames.size).toBe(0);
    flush();
    expect(item.focus).not.toHaveBeenCalled();
  });

  it("leaves focus that moved elsewhere, such as an editable field, where it is", () => {
    const { env, opener, item, panel, flush, setActive } = setup();
    setActive(opener);
    focusFirstMenuItem(() => panel, opener, env);
    setActive({ id: "composer" } as unknown as Element);
    flush();
    expect(item.focus).not.toHaveBeenCalled();
  });

  it("focuses the first item when focus rests on the page, and skips a panel that is gone", () => {
    const { env, opener, item, panel, flush } = setup();
    focusFirstMenuItem(() => panel, opener, env);
    flush();
    expect(item.focus).toHaveBeenCalledTimes(1);
    focusFirstMenuItem(() => null, opener, env);
    flush();
    expect(item.focus).toHaveBeenCalledTimes(1);
  });

  it("focuses the first target that matches, in the order given", () => {
    const { env, opener, item, flush, setActive } = setup();
    setActive(opener);
    const panel = { querySelector: vi.fn((selector: string) => (selector === "b" ? item : null)) };
    focusFirstMenuItem(() => panel, opener, env, ["a", "b", "c"]);
    flush();
    expect(panel.querySelector.mock.calls.map(([selector]) => selector)).toEqual(["a", "b"]);
    expect(item.focus).toHaveBeenCalledTimes(1);
  });

  it("reveals the focused target inside a scrolled list", () => {
    const { env, opener, flush, setActive } = setup();
    setActive(opener);
    const item = { focus: vi.fn(), scrollIntoView: vi.fn() };
    focusFirstMenuItem(() => ({ querySelector: () => item }), opener, env);
    flush();
    expect(item.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("accepts a list of allowed openers and still skips when focus moves elsewhere", () => {
    const { env, opener, item, panel, flush, setActive } = setup();
    const input = { id: "composer" } as unknown as Element;
    setActive(input);
    focusFirstMenuItem(() => panel, [opener, input], env);
    flush();
    expect(item.focus).toHaveBeenCalledTimes(1);

    setActive({ id: "elsewhere" } as unknown as Element);
    focusFirstMenuItem(() => panel, [opener, input], env);
    flush();
    expect(item.focus).toHaveBeenCalledTimes(1);
  });

  it("excludes aria-disabled controls from every clause in FIRST_MENU_ITEM and SELECTED_OPTION_FIRST", () => {
    const clauses = [FIRST_MENU_ITEM, ...SELECTED_OPTION_FIRST].flatMap((selector) =>
      selector.split(",").map((clause) => clause.trim()),
    );
    expect(clauses.length).toBeGreaterThan(3);
    for (const clause of clauses) {
      expect(clause, clause).toContain(':not([aria-disabled="true"])');
    }
  });
});
