import { flush, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ARM_TIMEOUT_MS } from "../../lib/interaction/confirm";
import { createInterruptConfirm } from "../../lib/threads/threadActions";

describe("ThreadActions", () => {
  let dispose = () => {};
  let page: EventTarget;

  const setup = (initiallyRunning: boolean) => {
    const [running, setRunning] = createSignal(initiallyRunning);
    const [view, setView] = createSignal("main");
    const onConfirm = vi.fn();
    const confirm = createRoot((d) => {
      dispose = d;
      return createInterruptConfirm({ running, view, onConfirm });
    });
    return { confirm, onConfirm, setRunning, setView };
  };

  const dispatch = (type: string, props: object) =>
    page.dispatchEvent(
      Object.defineProperties(
        new Event(type, { cancelable: true }),
        Object.fromEntries(Object.entries(props).map(([key, value]) => [key, { value }])),
      ),
    );

  beforeEach(() => {
    vi.useFakeTimers();
    page = new EventTarget();
    vi.stubGlobal("document", page);
  });

  afterEach(() => {
    dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("archives and reloads an idle thread on the first press", () => {
    const { confirm, onConfirm } = setup(false);
    confirm.press("archive");
    confirm.press("reload");
    expect(onConfirm.mock.calls).toEqual([["archive"], ["reload"]]);
    expect(confirm.isArmed("archive") || confirm.isArmed("reload")).toBe(false);
  });

  it("asks twice on a running thread, one action at a time", () => {
    const { confirm, onConfirm } = setup(true);
    confirm.press("archive");
    confirm.press("reload");
    flush();
    expect([confirm.isArmed("archive"), confirm.isArmed("reload")]).toEqual([false, true]);
    expect(onConfirm).not.toHaveBeenCalled();
    confirm.press("reload");
    expect(onConfirm.mock.calls).toEqual([["reload"]]);
  });

  it("disarms after the timeout, an outside press, Escape, a subview, and the end of the turn", () => {
    const { confirm, onConfirm, setRunning, setView } = setup(true);
    const disarms = [
      () => vi.advanceTimersByTime(DEFAULT_ARM_TIMEOUT_MS),
      () => dispatch("pointerdown", { target: { closest: () => null } }),
      () => dispatch("keydown", { key: "Escape" }),
      () => setView("folders"),
      () => setRunning(false),
    ];
    for (const disarm of disarms) {
      confirm.press("archive");
      flush();
      expect(confirm.isArmed("archive")).toBe(true);
      disarm();
      flush();
      expect(confirm.isArmed("archive")).toBe(false);
    }
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("stops listening when the menu closes", () => {
    const { confirm } = setup(true);
    confirm.press("archive");
    dispose();
    expect(dispatch("keydown", { key: "Escape" })).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
