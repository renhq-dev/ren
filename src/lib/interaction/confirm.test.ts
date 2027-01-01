import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createArmConfirm, DEFAULT_ARM_TIMEOUT_MS } from "./confirm";
import { createOverlayRegistry } from "./overlay";

class Page extends EventTarget {
  private readonly capturing = new EventTarget();

  override addEventListener(type: string, listener: EventListener, capture?: boolean) {
    if (capture) this.capturing.addEventListener(type, listener);
    else super.addEventListener(type, listener);
  }

  override removeEventListener(type: string, listener: EventListener, capture?: boolean) {
    if (capture) this.capturing.removeEventListener(type, listener);
    else super.removeEventListener(type, listener);
  }

  override dispatchEvent(event: Event) {
    this.capturing.dispatchEvent(event);
    return super.dispatchEvent(event);
  }
}

describe("createArmConfirm", () => {
  let dispose = () => {};
  let page: Page;

  beforeEach(() => {
    vi.useFakeTimers();
    page = new Page();
    vi.stubGlobal("document", page);
  });

  afterEach(() => {
    dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const mount = (options: Partial<Parameters<typeof createArmConfirm>[0]> = {}) => {
    const onConfirm = vi.fn();
    const confirm = createRoot((d) => {
      dispose = d;
      return createArmConfirm({ onConfirm, ...options });
    });
    flush();
    return { confirm, onConfirm };
  };

  const pressOn = (target: string | null) => {
    const event = new Event("pointerdown");
    const closest = () => (target === null ? null : { dataset: { arm: target } });
    Object.defineProperty(event, "target", { value: { closest } });
    page.dispatchEvent(event);
    flush();
  };

  const key = (init: Partial<Omit<KeyboardEvent, "keyCode">> & { keyCode?: number } = {}) => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "Escape",
      repeat: false,
      isComposing: false,
      keyCode: 0,
      ...init,
    });
    page.dispatchEvent(event);
    flush();
    return event;
  };

  it("arms a single target on the first press and confirms on the second", () => {
    const { confirm, onConfirm } = mount({ targetKey: () => "a" });
    confirm.press();
    flush();
    expect(confirm.isArmed()).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();
    confirm.press();
    flush();
    expect(confirm.isArmed()).toBe(false);
    expect(onConfirm.mock.calls).toEqual([["a"]]);
  });

  it("moves between keyed targets and confirms only a second press on the same one", () => {
    const { confirm, onConfirm } = mount();
    confirm.press("a");
    confirm.press("b");
    flush();
    expect([confirm.isArmed("a"), confirm.isArmed("b")]).toEqual([false, true]);
    expect(confirm.armedKey()).toBe("b");
    expect(onConfirm).not.toHaveBeenCalled();
    confirm.press("b");
    flush();
    expect(onConfirm.mock.calls).toEqual([["b"]]);
  });

  it("ticks when it arms, taps harder when it confirms, and disarms silently", () => {
    const invoke = vi.fn(async (_command: string, _args: { style: string }) => null);
    vi.stubGlobal("window", {
      __REN_SHELL__: { platform: "ios", home: "tauri://localhost", commands: ["haptic_tap"] },
      __TAURI_INTERNALS__: { invoke },
    });
    const { confirm } = mount({ targetKey: () => "a" });
    confirm.press();
    vi.advanceTimersByTime(DEFAULT_ARM_TIMEOUT_MS);
    confirm.press();
    confirm.press();
    expect(invoke.mock.calls.map(([, { style }]) => style)).toEqual([
      "selection",
      "selection",
      "medium",
    ]);
    invoke.mockClear();
    confirm.arm("a");
    flush();
    expect(confirm.isArmed()).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does nothing without a target", () => {
    const { confirm, onConfirm } = mount({ targetKey: () => null });
    confirm.press();
    confirm.press();
    flush();
    expect(confirm.isArmed()).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("keeps a row armed through refresh and asks again after reconnecting", () => {
    const [host, setHost] = createSignal({ connected: true });
    const { confirm, onConfirm } = mount({ resetKey: () => host().connected });
    confirm.press("model");
    flush();
    setHost({ connected: true });
    flush();
    expect(confirm.isArmed("model")).toBe(true);
    setHost({ connected: false });
    flush();
    setHost({ connected: true });
    flush();
    confirm.press("model");
    expect(onConfirm).not.toHaveBeenCalled();
    confirm.press("model");
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith("model");
  });

  it("keeps a valid row armed across refreshes but forgets it when removed", () => {
    const [rows, setRows] = createSignal(["a", "b"]);
    const { confirm, onConfirm } = mount({ isValid: (key) => rows().includes(key) });
    confirm.press("b");
    flush();
    setRows(["b"]);
    flush();
    expect(confirm.isArmed("b")).toBe(true);
    setRows([]);
    flush();
    expect(key().defaultPrevented).toBe(false);
    setRows(["b"]);
    flush();
    confirm.press("b");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("disarms by itself after 4 seconds, counted from the last press", () => {
    const { confirm } = mount();
    confirm.press("a");
    vi.advanceTimersByTime(3000);
    confirm.press("b");
    vi.advanceTimersByTime(DEFAULT_ARM_TIMEOUT_MS - 1);
    flush();
    expect(confirm.isArmed("b")).toBe(true);
    vi.advanceTimersByTime(1);
    flush();
    expect(confirm.armedKey()).toBeNull();
  });

  it("disarms on a press anywhere else on the page", () => {
    const { confirm } = mount();
    confirm.press("a");
    pressOn("a");
    expect(confirm.isArmed("a")).toBe(true);
    pressOn(null);
    expect(confirm.armedKey()).toBeNull();
    confirm.press("a");
    pressOn("b");
    expect(confirm.armedKey()).toBeNull();
  });

  it("disarms when the target changes, even after it changes back, but not on an update", () => {
    const [terminal, setTerminal] = createSignal<{ id: string } | null>({ id: "a" });
    const { confirm, onConfirm } = mount({ targetKey: () => terminal()?.id ?? null });
    confirm.press();
    flush();
    setTerminal({ id: "a" });
    flush();
    expect(confirm.isArmed()).toBe(true);
    setTerminal({ id: "b" });
    flush();
    setTerminal({ id: "a" });
    flush();
    expect(confirm.isArmed()).toBe(false);
    confirm.press("other");
    flush();
    setTerminal(null);
    flush();
    expect(confirm.armedKey()).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("takes Escape before the overlay around it, and leaves the next one alone", () => {
    const onClose = vi.fn();
    const removeOverlay = createOverlayRegistry(() => page as unknown as Document).add({
      modal: true,
      onClose,
    });
    const { confirm } = mount();
    confirm.press("a");
    expect(key().defaultPrevented).toBe(true);
    expect(confirm.armedKey()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    key();
    expect(onClose).toHaveBeenCalledWith("escape");
    removeOverlay();
  });

  it("leaves other keys and Escape during composition alone, and suppresses repeated Enter on the armed button", () => {
    const { confirm } = mount();
    confirm.press("a");
    expect(key({ key: "Enter" }).defaultPrevented).toBe(false);
    expect(key({ key: "Enter", repeat: true }).defaultPrevented).toBe(true);
    expect(key({ isComposing: true }).defaultPrevented).toBe(false);
    expect(key({ key: "Escape", keyCode: 229 }).defaultPrevented).toBe(false);
    expect(key({ key: "Escape", repeat: true }).defaultPrevented).toBe(false);
    expect(confirm.isArmed("a")).toBe(true);

    const handled = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "Escape",
      repeat: false,
      isComposing: false,
      keyCode: 27,
    });
    handled.preventDefault();
    page.dispatchEvent(handled);
    expect(confirm.isArmed("a")).toBe(true);

    let secondConfirm!: ReturnType<typeof createArmConfirm>;
    const stopSecond = createRoot((end) => {
      secondConfirm = createArmConfirm({ onConfirm: vi.fn() });
      return end;
    });
    secondConfirm.press("b");
    flush();
    expect([confirm.isArmed("a"), secondConfirm.isArmed("b")]).toEqual([true, true]);
    expect(key().defaultPrevented).toBe(true);
    expect([confirm.isArmed("a"), secondConfirm.isArmed("b")]).toEqual([false, false]);
    stopSecond();
    confirm.press("a");
    flush();

    const armedTarget = { closest: () => ({ dataset: { arm: "a" } }) };
    const otherTarget = { closest: () => null };
    const onArmed = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "Enter",
      repeat: true,
      isComposing: false,
      keyCode: 13,
    });
    Object.defineProperty(onArmed, "target", { value: armedTarget });
    page.dispatchEvent(onArmed);
    expect(onArmed.defaultPrevented).toBe(true);

    const onOther = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "Enter",
      repeat: true,
      isComposing: false,
      keyCode: 13,
    });
    Object.defineProperty(onOther, "target", { value: otherTarget });
    page.dispatchEvent(onOther);
    expect(onOther.defaultPrevented).toBe(false);
    expect(confirm.isArmed("a")).toBe(true);
  });

  it("disarms on blur, except when a press on the armed button moves focus", () => {
    const { confirm, onConfirm } = mount();
    confirm.press("a");
    confirm.blur();
    expect(confirm.armedKey()).toBeNull();
    confirm.press("a");
    pressOn("a");
    confirm.blur();
    confirm.press("a");
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("stays armed when blur moves focus to another element sharing the armed data-arm key", () => {
    const { confirm } = mount();
    const targetFor = (arm: string | null) =>
      ({
        relatedTarget: { closest: () => (arm === null ? null : { dataset: { arm } }) },
      }) as unknown as FocusEvent;

    confirm.press("a");
    flush();
    confirm.blur(targetFor("a"));
    flush();
    expect(confirm.isArmed("a")).toBe(true);

    confirm.blur(targetFor("b"));
    flush();
    expect(confirm.armedKey()).toBeNull();
  });

  it.each<[string, () => void]>([
    ["Escape", () => key()],
    ["the timeout", () => vi.advanceTimersByTime(DEFAULT_ARM_TIMEOUT_MS)],
  ])("calls onCancel on %s only when focus is on the armed key", (_how, cancel) => {
    const onCancel = vi.fn();
    const { confirm } = mount({ onCancel });
    Object.defineProperty(page, "activeElement", {
      configurable: true,
      get: () => ({ closest: () => ({ dataset: { arm: "other" } }) }),
    });
    confirm.press("a");
    cancel();
    expect(onCancel).not.toHaveBeenCalled();

    Object.defineProperty(page, "activeElement", {
      configurable: true,
      get: () => ({ closest: () => ({ dataset: { arm: "a" } }) }),
    });
    confirm.press("a");
    cancel();
    expect(onCancel).toHaveBeenCalledWith("a");
    delete (page as { activeElement?: unknown }).activeElement;
  });

  it.each(["pointercancel", "pointerup"])(
    "disarms on a blur after a press on the armed button ends in %s without a click",
    (end) => {
      const { confirm, onConfirm } = mount();
      confirm.press("a");
      pressOn("a");
      page.dispatchEvent(new Event(end));
      confirm.blur();
      flush();
      expect(confirm.armedKey()).toBeNull();
      confirm.press("a");
      flush();
      expect(confirm.isArmed("a")).toBe(true);
      expect(onConfirm).not.toHaveBeenCalled();
    },
  );

  it("listens to the page only while armed", () => {
    const add = vi.spyOn(page, "addEventListener");
    const remove = vi.spyOn(page, "removeEventListener");
    const { confirm } = mount();
    expect(add).not.toHaveBeenCalled();
    confirm.press("a");
    expect(add.mock.calls.map(([type]) => type)).toEqual(["pointerdown", "keydown"]);
    pressOn("a");
    expect(add.mock.calls.slice(2).map(([type]) => type)).toEqual(["pointerup", "pointercancel"]);
    remove.mockClear();
    dispose();
    for (const call of add.mock.calls) expect(remove).toHaveBeenCalledWith(...call);
    expect(vi.getTimerCount()).toBe(0);
  });
});
