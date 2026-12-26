import { batch, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusRow } from "./StatusRow";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers({
    now: 100_000,
    toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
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
  it("sweeps the label and its timer as one unit, with the chevron outside it", () => {
    const view = mount();
    expect(view.unit().hasAttribute("data-shimmer")).toBe(true);
    expect(view.base().map((el) => el.textContent)).toEqual(["Working", "23s"]);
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
    expect(host.querySelectorAll("[data-tooltip]")).toHaveLength(0);
  });

  it("keeps the copy's timer and label on the same text as the row", () => {
    const view = mount();
    vi.advanceTimersByTime(1_000);
    expect(view.base()[1]?.textContent).toBe("24s");
    expect(view.copy()!.children[1]?.textContent).toBe("24s");

    view.setLabel("Reading App.tsx");
    expect(view.base()[0]?.textContent).toContain("Reading App.tsx");
    expect(view.copy()!.children[0]?.textContent).toContain("Reading App.tsx");
  });

  it("holds the copy still while a running row pauses its shimmer and keeps the timer in place", () => {
    const view = mount();
    view.setShimmer(false);
    expect(view.unit().hasAttribute("data-shimmer")).toBe(false);
    expect(view.unit().style.getPropertyValue("--shimmer-delay")).toBe("");
    expect([...view.copy()!.children].map((el) => el.textContent)).toEqual(["Working", "23s"]);
    expect(view.base().map((el) => el.textContent)).toEqual(["Working", "23s"]);
  });

  it("crossfades the copy with the row when a prompt clears and the sweep resumes on a new label", () => {
    const played: Array<{ text: string | null; copy: boolean; frames: Keyframe[] }> = [];
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value(this: Element, frames: Keyframe[]) {
        played.push({
          text: this.textContent,
          copy: this.closest("[data-shimmer-copy]") !== null,
          frames,
        });
        return { cancel() {}, addEventListener() {} };
      },
    });
    try {
      const view = mount({ shimmer: false, label: "Waiting for approval…" });
      expect(view.unit().hasAttribute("data-shimmer")).toBe(false);
      expect(view.copy()?.children[0]?.textContent).toBe("Waiting for approval…");

      batch(() => {
        view.setShimmer(true);
        view.setLabel("Thinking…");
      });
      const fadesIn = played.filter(
        (p) => p.frames[0]?.opacity === "0.0000" && p.frames.at(-1)?.opacity === "1.0000",
      );
      expect(fadesIn.map((p) => [p.copy, p.text])).toEqual([
        [false, "Thinking…"],
        [true, "Thinking…"],
      ]);
      expect(view.copy()!.children[0]?.textContent).toContain("Waiting for approval…");
    } finally {
      Reflect.deleteProperty(Element.prototype, "animate");
    }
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
