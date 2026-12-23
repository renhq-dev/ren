import { describe, expect, it } from "vitest";
import { bindWindowActive, NATIVE_WINDOW_ACTIVE, nextWindowActive } from "./windowActive";

describe("nextWindowActive", () => {
  const web = { native: false, hasFocus: false, activeTag: "BODY" };

  it("stays active when the blur only moved focus into an iframe", () => {
    expect(nextWindowActive("blur", { ...web, activeTag: "IFRAME" })).toBeNull();
    expect(nextWindowActive("blur", { ...web, hasFocus: true })).toBeNull();
  });
});

describe("bindWindowActive", () => {
  const setup = (attrs: string[] = []) => {
    const dataset: Record<string, string | undefined> = {};
    const listeners = new Map<string, () => void>();
    const timers: (() => void)[] = [];
    const page = { hasFocus: false, activeTag: "BODY" };
    const doc = {
      documentElement: { dataset, hasAttribute: (name: string) => attrs.includes(name) },
      hasFocus: () => page.hasFocus,
      get activeElement() {
        return { tagName: page.activeTag };
      },
    } as unknown as Document;
    const win = {
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
      setTimeout: (fn: () => void) => timers.push(fn),
      clearTimeout: () => {},
    } as unknown as Window;
    const stop = bindWindowActive(doc, win);
    const flush = () => timers.splice(0).forEach((fn) => fn());
    return { dataset, listeners, page, flush, stop };
  };

  it("starts active and follows window focus and blur", () => {
    const { dataset, listeners, flush } = setup();
    expect(dataset.windowActive).toBe("true");
    listeners.get("blur")!();
    flush();
    expect(dataset.windowActive).toBe("false");
    listeners.get("focus")!();
    expect(dataset.windowActive).toBe("true");
  });

  it("reads focus after the blur settles, so clicking into a visual stays active", () => {
    const { dataset, listeners, page, flush } = setup();
    listeners.get("blur")!();
    page.activeTag = "IFRAME";
    page.hasFocus = true;
    flush();
    expect(dataset.windowActive).toBe("true");
  });

  it("never fights the macOS shell's own window state", () => {
    const { dataset, listeners, flush } = setup([NATIVE_WINDOW_ACTIVE]);
    dataset.windowActive = "false";
    listeners.get("focus")!();
    expect(dataset.windowActive).toBe("false");
    dataset.windowActive = "true";
    listeners.get("blur")!();
    flush();
    expect(dataset.windowActive).toBe("true");
  });

  it("removes its listeners on cleanup", () => {
    const { listeners, stop } = setup();
    stop();
    expect(listeners.size).toBe(0);
  });
});
