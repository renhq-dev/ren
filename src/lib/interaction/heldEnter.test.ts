import { describe, expect, it } from "vitest";
import { activateOnEnter, ignoreHeldKey } from "./inputGuards";
const key = (type: "keydown" | "keyup", repeat = false, name = "Enter") =>
  Object.assign(new Event(type, { cancelable: true }), { key: name, repeat });

function press(target: EventTarget, type: "keydown" | "keyup", repeat = false, name = "Enter") {
  const event = key(type, repeat, name);
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("activateOnEnter", () => {
  it("swallows a held Enter after a history row starts restoring, until the key is released", () => {
    const target = new EventTarget();
    let runs = 0;
    activateOnEnter({ repeat: false }, () => (runs++, true), target);
    expect(runs).toBe(1);
    expect(press(target, "keydown", true)).toBe(true);
    expect(press(target, "keydown", true)).toBe(true);
    press(target, "keyup");
    expect(press(target, "keydown", true)).toBe(false);
  });

  it("lets a fresh Enter through once the held one ends", () => {
    const target = new EventTarget();
    activateOnEnter({ repeat: false }, () => true, target);
    expect(press(target, "keydown")).toBe(false);
    expect(press(target, "keydown", true)).toBe(false);
  });

  it("arms nothing when no row could be activated", () => {
    const target = new EventTarget();
    activateOnEnter({ repeat: false }, () => false, target);
    expect(press(target, "keydown", true)).toBe(false);
  });

  it("never activates on a repeated Enter", () => {
    const target = new EventTarget();
    let runs = 0;
    activateOnEnter({ repeat: true }, () => (runs++, true), target);
    expect(runs).toBe(0);
    expect(press(target, "keydown", true)).toBe(false);
  });

  it("swallows held Tab repeats until keyup without blocking other keys", () => {
    const target = new EventTarget();
    ignoreHeldKey("Tab", target);
    expect(press(target, "keydown", true, "Enter")).toBe(false);
    expect(press(target, "keydown", true, "Tab")).toBe(true);
    press(target, "keyup", false, "Tab");
    expect(press(target, "keydown", true, "Tab")).toBe(false);
  });
});
