import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachRovingTabIndex,
  createRovingFocus,
  LISTBOX_OPTIONS,
  MENU_ITEMS,
  rovingFocusIndex,
  rowLabel,
  TOOLBAR_ITEMS,
} from "./rovingFocus";
import { createTypeahead, TYPEAHEAD_RESET_MS } from "./typeahead";
import { must } from "../../test/assert";

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods,
});

describe("rovingFocusIndex", () => {
  const labels = ["Copy", "Rename", "Reveal", "Stop"];

  it("moves with arrows, wrapping, and jumps with Home and End", () => {
    const typeahead = createTypeahead();
    expect(rovingFocusIndex(key("ArrowDown"), labels, 3, typeahead)).toBe(0);
    expect(rovingFocusIndex(key("ArrowUp"), labels, 0, typeahead)).toBe(3);
    expect(rovingFocusIndex(key("ArrowDown"), labels, -1, typeahead)).toBe(0);
    expect(rovingFocusIndex(key("ArrowUp"), labels, -1, typeahead)).toBe(3);
    expect(rovingFocusIndex(key("Home"), labels, 2, typeahead)).toBe(0);
    expect(rovingFocusIndex(key("End"), labels, 0, typeahead)).toBe(3);
  });

  it("jumps to the next row starting with typed text", () => {
    let now = 1000;
    const typeahead = createTypeahead(() => now);
    expect(rovingFocusIndex(key("r"), labels, 0, typeahead)).toBe(1);
    now += 100;
    expect(rovingFocusIndex(key("r"), labels, 1, typeahead)).toBe(2);
    now += TYPEAHEAD_RESET_MS + 1;
    expect(rovingFocusIndex(key("s"), labels, 2, typeahead)).toBe(3);
  });

  it("leaves Space to activate the row unless it continues typed text", () => {
    let now = 1000;
    const typeahead = createTypeahead(() => now);
    expect(rovingFocusIndex(key(" "), ["Open thread", "Open file"], 0, typeahead)).toBeNull();
    rovingFocusIndex(key("o"), ["Open thread", "Open file"], 1, typeahead);
    now += 50;
    expect(rovingFocusIndex(key(" "), ["Open thread", "Open file"], 0, typeahead)).toBe(0);
  });

  it("drops typed text once an arrow moves focus, so Space activates the row again", () => {
    const now = 1000;
    const typeahead = createTypeahead(() => now);
    const menu = ["Peek thread", "Open thread", "Copy thread ID"];
    expect(rovingFocusIndex(key("o"), menu, 0, typeahead)).toBe(1);
    expect(rovingFocusIndex(key("ArrowDown"), menu, 1, typeahead)).toBe(2);
    expect(rovingFocusIndex(key(" "), menu, 2, typeahead)).toBeNull();
  });

  it("ignores other keys, modified letters, and empty lists", () => {
    const typeahead = createTypeahead();
    expect(rovingFocusIndex(key("Enter"), labels, 0, typeahead)).toBeNull();
    expect(rovingFocusIndex(key("PageDown"), labels, 0, typeahead)).toBeNull();
    expect(rovingFocusIndex(key("c", { metaKey: true }), labels, 0, typeahead)).toBeNull();
    expect(rovingFocusIndex(key("ArrowDown"), [], -1, typeahead)).toBeNull();
    expect(rovingFocusIndex(key("a"), [], -1, typeahead)).toBeNull();
  });
});

describe("createRovingFocus", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  const mount = (html: string, items: string, reveal?: boolean) => {
    const list = document.createElement("div");
    list.innerHTML = html;
    document.body.append(list);
    list.addEventListener(
      "keydown",
      createRovingFocus(reveal === undefined ? { items } : { items, reveal }),
    );
    const press = (target: Element, k: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: k,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      target.dispatchEvent(event);
      return event;
    };
    return { list, press };
  };

  it("keeps the keyboard on the next enabled row when a focused option disappears", async () => {
    const { list } = mount(
      `<button role="option">A</button><button role="option">B</button><button role="option" disabled>C</button><button role="option">D</button>`,
      LISTBOX_OPTIONS,
    );
    const detach = attachRovingTabIndex(list, { items: LISTBOX_OPTIONS });
    const [a, b, , d] = [...list.querySelectorAll("button")];
    must(b).focus();
    must(b).remove();
    await Promise.resolve();
    expect(document.activeElement).toBe(d);
    expect(must(d).tabIndex).toBe(0);
    must(d).disabled = true;
    await Promise.resolve();
    expect(document.activeElement).toBe(a);
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    must(d).disabled = false;
    must(a).remove();
    await Promise.resolve();
    expect(document.activeElement).toBe(outside);
    expect(must(d).tabIndex).toBe(0);
    detach();
  });

  it("does not reclaim focus after leaving a list or while its menu is exiting", async () => {
    const { list } = mount(
      `<button role="menuitem">A</button><button role="menuitem">B</button><button role="menuitem">C</button>`,
      MENU_ITEMS,
    );
    const detach = attachRovingTabIndex(list, { items: MENU_ITEMS });
    const [a, b, c] = [...list.querySelectorAll("button")];
    await Promise.resolve();
    must(a).focus();
    must(a).blur();
    await Promise.resolve();
    must(a).remove();
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);
    must(b).focus();
    list.setAttribute("aria-hidden", "true");
    must(b).remove();
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);
    expect(must(c).tabIndex).toBe(0);
    detach();
  });

  it("moves focus across enabled menu items and skips disabled ones", () => {
    const { list, press } = mount(
      `<button role="menuitem">Copy</button>
       <button role="menuitem" disabled>Rename</button>
       <button role="menuitemradio">Reveal</button>`,
      MENU_ITEMS,
    );
    const [copy, , reveal] = [...list.querySelectorAll<HTMLElement>("button")];
    must(copy).focus();
    expect(press(must(copy), "ArrowDown").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(reveal);
    expect(must(copy).tabIndex).toBe(0);
    expect(must(reveal).tabIndex).toBe(0);
    press(must(reveal), "ArrowDown");
    expect(document.activeElement).toBe(copy);
    press(must(copy), "r");
    expect(document.activeElement).toBe(reveal);
  });

  it("matches the visible label, skipping icon lettermarks and hidden text", () => {
    const { list, press } = mount(
      `<button role="option"><svg><text>P</text></svg>Personal</button>
       <button role="option"><svg aria-hidden="true"><text>P</text></svg><span aria-hidden="true">P</span>Work</button>`,
      LISTBOX_OPTIONS,
    );
    const [personal, work] = [...list.querySelectorAll<HTMLElement>("button")];
    expect(rowLabel(must(work))).toBe("Work");
    must(personal).focus();
    press(must(personal), "w");
    expect(document.activeElement).toBe(work);
  });

  it("reveals the focused row by default with nearest-edge scrolling and supports reveal: false opt-out", () => {
    const { list, press } = mount(
      `<button role="option">Opus</button><button role="option">Sonnet</button>`,
      LISTBOX_OPTIONS,
    );
    const [opus, sonnet] = [...list.querySelectorAll<HTMLElement>("button")];
    const reveal = vi.fn();
    must(sonnet).scrollIntoView = reveal;
    must(opus).focus();
    press(must(opus), "End");
    expect(document.activeElement).toBe(sonnet);
    expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });

    const quiet = mount(
      `<button role="option">Alpha</button><button role="option">Beta</button>`,
      LISTBOX_OPTIONS,
      false,
    );
    const [alpha, beta] = [...quiet.list.querySelectorAll<HTMLElement>("button")];
    const noReveal = vi.fn();
    must(beta).scrollIntoView = noReveal;
    must(alpha).focus();
    quiet.press(must(alpha), "End");
    expect(document.activeElement).toBe(beta);
    expect(noReveal).not.toHaveBeenCalled();
  });

  it("leaves keys that a row or a text field already handled", () => {
    const { list, press } = mount(
      `<input type="text" aria-label="Filter" /><button role="option">Opus</button>`,
      LISTBOX_OPTIONS,
    );
    const input = list.querySelector("input")!;
    input.focus();
    expect(press(input, "ArrowDown").defaultPrevented).toBe(false);
    expect(press(input, "o").defaultPrevented).toBe(false);
    const option = list.querySelector<HTMLElement>("button")!;
    option.addEventListener("keydown", (e) => e.preventDefault());
    option.focus();
    press(option, "End");
    expect(document.activeElement).toBe(option);
  });

  it("keeps focus on a non-option control when typeahead finds no match", () => {
    const { list, press } = mount(
      `<button role="option">Alpha</button><button role="option">Beta</button><button type="button">Earlier models</button>`,
      LISTBOX_OPTIONS,
    );
    const toggle = list.querySelector<HTMLElement>('button[type="button"]')!;
    toggle.focus();
    press(toggle, "z");
    expect(document.activeElement).toBe(toggle);
  });

  it("manages single roving tabIndex and supports horizontal toolbar navigation without typeahead", async () => {
    const bar = document.createElement("div");
    bar.innerHTML = `<button type="button">Esc</button><button type="button" disabled>Tab</button><button type="button">Ctrl</button><button type="button">Paste</button>`;
    document.body.append(bar);
    const detach = attachRovingTabIndex(bar, { items: TOOLBAR_ITEMS });
    bar.addEventListener(
      "keydown",
      createRovingFocus({ items: TOOLBAR_ITEMS, axis: "horizontal", typeahead: false }),
    );
    await Promise.resolve();
    const [esc, , ctrl, paste] = [...bar.querySelectorAll<HTMLButtonElement>("button")];
    expect([must(esc).tabIndex, must(ctrl).tabIndex, must(paste).tabIndex]).toEqual([0, -1, -1]);

    must(esc).focus();
    const letter = new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true });
    must(esc).dispatchEvent(letter);
    expect(letter.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(esc);

    const modArrow = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    must(esc).dispatchEvent(modArrow);
    expect(modArrow.defaultPrevented).toBe(false);

    must(esc).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(ctrl);
    expect([must(esc).tabIndex, must(ctrl).tabIndex, must(paste).tabIndex]).toEqual([-1, 0, -1]);

    must(ctrl).dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(paste);
    expect([must(esc).tabIndex, must(ctrl).tabIndex, must(paste).tabIndex]).toEqual([-1, -1, 0]);
    detach();
  });
});
