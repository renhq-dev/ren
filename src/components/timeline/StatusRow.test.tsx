import { flush as flushSync, createRoot, createRenderEffect, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElapsedClock } from "./ElapsedTimer";
import { StatusRow, TurnStatusRow } from "./StatusRow";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers({
    now: 100_000,
    toFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "Date",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mount = (initial = { shimmer: true, label: "Working" }) => {
  const [shimmer, setShimmer] = createSignal(initial.shimmer);
  const [label, setLabel] = createSignal(initial.label);
  const [expanded, setExpanded] = createSignal(false);
  dispose = render(
    () => (
      <StatusRow
        label={label()}
        running
        shimmer={shimmer()}
        startedAtMs={Date.now() - 23_000}
        expanded={expanded()}
        onClick={() => {}}
      />
    ),
    host,
  );
  const unit = () => host.querySelector<HTMLElement>("[class*='body']")!;
  const copy = () => unit().querySelector<HTMLElement>("[data-shimmer-copy]");
  const base = () => [...unit().children].filter((el) => !el.hasAttribute("data-shimmer-window"));
  return { setShimmer, setLabel, setExpanded, unit, copy, base };
};

describe("StatusRow header", () => {
  it("shows the current elapsed time on the first frame after a pause", () => {
    const [frozen, setFrozen] = createSignal(true);
    const frames: unknown[] = [];
    dispose = createRoot((stop) => {
      const clock = createElapsedClock({ startedAtMs: () => 99_000, frozen });
      createRenderEffect(
        () => [frozen(), clock.text()],
        (frame) => {
          frames.push(frame);
        },
      );
      return stop;
    });
    flushSync();
    vi.advanceTimersByTime(6000);
    setFrozen(false);
    flushSync();
    expect(frames).toEqual([
      [true, "1s"],
      [false, "7s"],
    ]);
  });

  it("sweeps the label and its timer as one unit, with no leading dot and the chevron outside it", () => {
    const view = mount();
    expect(view.unit().hasAttribute("data-shimmer")).toBe(true);
    expect(view.base().map((el) => el.textContent)).toEqual(["Working", "23s"]);
    expect(host.querySelector("[data-status-dot]")).toBeNull();
    expect(host.querySelector("[data-live-dot]")).toBeNull();
    expect(host.querySelector("svg")?.closest("[data-shimmer]")).toBeNull();
    expect(host.querySelector("[data-disclosure-chevron]")?.hasAttribute("data-rest")).toBe(false);
  });

  it("paints the highlight as a hidden bright copy of the same unit, never a veil", () => {
    const view = mount();
    const window = view.unit().querySelector<HTMLElement>("[data-shimmer-window]")!;
    expect(window.getAttribute("aria-hidden")).toBe("true");
    expect(window.parentElement).toBe(view.unit());
    expect(window.children).toHaveLength(1);
    expect([...view.copy()!.children].map((el) => el.textContent)).toEqual(["Working", "23s"]);
  });

  it("measures only the row's own label for its tooltip, never the moving highlight", () => {
    const view = mount();
    const targets = [...host.querySelectorAll("[data-tooltip]")];
    expect(targets.map((el) => [el.textContent, el.getAttribute("data-tooltip-overflow")])).toEqual(
      [["Working", "true"]],
    );
    expect(view.copy()!.contains(must(targets[0], "tooltip target"))).toBe(false);

    view.setExpanded(true);
    flushSync();
    expect(host.querySelectorAll("[data-tooltip]")).toHaveLength(0);
  });

  it("keeps the copy's timer and label on the same text as the row", () => {
    const view = mount();
    vi.advanceTimersByTime(1_000);
    flushSync();
    expect(view.base()[1]?.textContent).toBe("24s");
    expect(view.copy()!.children[1]?.textContent).toBe("24s");

    view.setLabel("Reading App.tsx");
    flushSync();
    expect(view.base()[0]?.textContent).toContain("Reading App.tsx");
    expect(view.copy()!.children[0]?.textContent).toContain("Reading App.tsx");
  });

  it("holds the copy still while a running row pauses its shimmer and keeps the timer in place", () => {
    const view = mount();
    view.setShimmer(false);
    flushSync();
    expect(view.unit().hasAttribute("data-shimmer")).toBe(false);
    expect(view.unit().style.getPropertyValue("--shimmer-delay")).toBe("");
    expect([...view.copy()!.children].map((el) => el.textContent)).toEqual(["Working", "23s"]);
    expect(view.base().map((el) => el.textContent)).toEqual(["Working", "23s"]);
  });

  it("updates the live and highlighted labels immediately without replacing the focused control", () => {
    const view = mount({ shimmer: false, label: "Waiting for approval…" });
    const button = host.querySelector("button")!;
    button.focus();

    view.setShimmer(true);
    view.setLabel("Working…");

    flushSync();
    view.setLabel("Reading App.tsx");
    flushSync();
    expect(button.dataset.tooltipNoWarm).toBe("true");
    expect(view.unit().querySelector<HTMLElement>("[data-tooltip]")?.dataset.tooltip).toBe(
      "Reading App.tsx",
    );
    expect(view.base()[0]?.textContent).toBe("Reading App.tsx");
    expect(view.copy()!.children[0]?.textContent).toBe("Reading App.tsx");
    expect(document.activeElement).toBe(button);
  });

  it("preserves both label and timer copies as the live status becomes actionable and back", () => {
    const [waiting, setWaiting] = createSignal(false);
    const action = vi.fn();
    dispose = render(
      () => (
        <StatusRow
          label={waiting() ? "Waiting" : "Working"}
          running
          startedAtMs={77_000}
          onClick={waiting() ? action : undefined}
        />
      ),
      host,
    );
    const window = host.querySelector("[data-shimmer-window]")!;
    const labels = [...host.querySelectorAll("[class*='labelTrack'] > span")];
    const timers = [...host.querySelectorAll('[data-state="open"]')];
    expect(labels).toHaveLength(2);
    expect(timers).toHaveLength(2);
    setWaiting(true);
    flushSync();
    const button = host.querySelector("button")!;
    button.click();
    expect(action).toHaveBeenCalledOnce();
    expect(labels.map((el) => el.textContent)).toEqual(["Waiting", "Waiting"]);
    expect(host.querySelector("[data-shimmer-window]")).toBe(window);
    setWaiting(false);
    flushSync();
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("[data-shimmer-window]")).toBe(window);
    expect(labels.map((el) => el.textContent)).toEqual(["Working", "Working"]);
    expect(timers.map((el) => el.textContent)).toEqual(["24s", "24s"]);
  });

  it("renders a native BaseButton when interactive, prevents held-Enter repeats, and tracks plain Space press/cancel", () => {
    const onClick = vi.fn();
    const onSpaceDown = vi.fn();
    const onSpaceCancel = vi.fn();
    dispose = render(
      () => (
        <StatusRow
          label="Waiting"
          running
          startedAtMs={Date.now()}
          onClick={onClick}
          onSpaceDown={onSpaceDown}
          onSpaceCancel={onSpaceCancel}
        />
      ),
      host,
    );
    const btn = host.querySelector<HTMLButtonElement>("button")!;
    expect(btn).not.toBeNull();
    expect(btn.type).toBe("button");
    expect(btn.getAttribute("role")).toBeNull();
    btn.focus();

    const optSpace = new KeyboardEvent("keydown", {
      key: " ",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(optSpace);
    btn.dispatchEvent(new KeyboardEvent("keyup", { key: " ", altKey: true, bubbles: true }));
    expect(optSpace.defaultPrevented).toBe(false);
    expect(onSpaceDown).not.toHaveBeenCalled();

    const imeSpace = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeSpace, "keyCode", { value: 229 });
    btn.dispatchEvent(imeSpace);
    expect(onSpaceDown).not.toHaveBeenCalled();

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);

    const firstEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(firstEnter);
    expect(firstEnter.defaultPrevented).toBe(false);

    btn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(onSpaceDown).toHaveBeenCalledTimes(1);
    btn.dispatchEvent(new FocusEvent("blur"));
    expect(onSpaceCancel).toHaveBeenCalledTimes(1);

    btn.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("suppresses activation on canceled Space presses and Shift-modified Enter/Space", async () => {
    const onClick = vi.fn();
    const onSpaceDown = vi.fn();
    const onSpaceCancel = vi.fn();
    dispose = render(
      () => (
        <StatusRow
          label="Waiting"
          running
          startedAtMs={Date.now()}
          onClick={onClick}
          onSpaceDown={onSpaceDown}
          onSpaceCancel={onSpaceCancel}
        />
      ),
      host,
    );
    const btn = host.querySelector<HTMLButtonElement>("button")!;
    btn.focus();

    const shiftSpace = new KeyboardEvent("keydown", {
      key: " ",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(shiftSpace);
    expect(shiftSpace.defaultPrevented).toBe(true);
    expect(onSpaceDown).not.toHaveBeenCalled();

    const shiftEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(shiftEnter);
    expect(shiftEnter.defaultPrevented).toBe(true);

    btn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(onSpaceDown).toHaveBeenCalledTimes(1);
    const canceledUp = new KeyboardEvent("keyup", {
      key: " ",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(canceledUp);
    expect(canceledUp.defaultPrevented).toBe(true);
    expect(onSpaceCancel).toHaveBeenCalledTimes(1);
    btn.click();
    expect(onClick).not.toHaveBeenCalled();

    await Promise.resolve();
    btn.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders a non-interactive container without a button when onClick is omitted", () => {
    dispose = render(() => <StatusRow label="Working…" running startedAtMs={Date.now()} />, host);
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector('[role="button"]')).toBeNull();
    expect(host.textContent).toContain("Working…");
  });
});

it("marks only the active checklist step with LiveDot and preserves state labels", () => {
  dispose = render(
    () => (
      <TurnStatusRow
        label="Remove readOnly enforcement in ren…"
        hostId="peer"
        todos={[
          { id: "1", text: "Update templates", completed: true },
          { id: "2", text: "Remove enforcement", completed: false, status: "in_progress" },
          { id: "3", text: "Verify workflows", completed: false, status: "pending" },
        ]}
      />
    ),
    host,
  );
  expect(host.querySelector("[data-status-dot]")).toBeNull();
  expect(host.querySelector("[data-live-dot]")).toBeNull();
  const button = host.querySelector("button")!;
  button.click();
  flushSync();
  vi.advanceTimersToNextFrame();
  const items = [...document.querySelectorAll('[role="dialog"] li')];
  expect(items).toHaveLength(3);
  expect(items.map((el) => el.getAttribute("data-status"))).toEqual([
    "completed",
    "in_progress",
    "pending",
  ]);
  expect(items.map((el) => el.querySelector('[role="img"]')?.getAttribute("aria-label"))).toEqual([
    "Completed",
    "In progress",
    "Pending",
  ]);
  expect(items.map((el) => el.getAttribute("data-selectable"))).toEqual(["true", "true", "true"]);
  expect(items[0]?.querySelector("[data-live-dot]")).toBeNull();
  expect(items[1]?.querySelector("[data-live-dot]")).not.toBeNull();
  expect(items[2]?.querySelector("[data-live-dot]")).toBeNull();
  expect(items[2]?.querySelector("[data-status-dot]")).not.toBeNull();
});

it("keeps checklist focus through live snapshots, returns on Escape and dismisses on clear", () => {
  const [items, setItems] = createSignal([
    { text: "Read", completed: true },
    { text: "Check", completed: false },
  ]);
  dispose = render(() => <TurnStatusRow label="Working" hostId="peer" todos={items()} />, host);
  const button = host.querySelector("button")!;
  const dialog = () => document.querySelector('[role="dialog"]');
  const repeat = new KeyboardEvent("keydown", {
    key: "Enter",
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  host.tabIndex = 0;
  host.setAttribute("role", "region");
  host.focus();
  button.dispatchEvent(repeat);
  expect(repeat.defaultPrevented).toBe(true);
  button.click();
  flushSync();
  vi.advanceTimersToNextFrame();
  const list = dialog()!.querySelector("ol")!;
  expect(dialog()?.getAttribute("data-host-id")).toBe("peer");
  expect(document.activeElement).toBe(list);
  expect(button.textContent).toContain("1/2");
  setItems([
    { text: "Check", completed: true },
    { text: "Ship", completed: true },
  ]);
  flushSync();
  expect(list.textContent).toContain("Ship");
  expect(button.textContent).toContain("2/2");
  expect(document.activeElement).toBe(list);
  list.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  flushSync();
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  button.click();
  flushSync();
  expect(button.getAttribute("aria-expanded")).toBe("true");
  vi.advanceTimersToNextFrame();
  setItems([]);
  flushSync();
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(host);
  expect(button.isConnected).toBe(false);
});
