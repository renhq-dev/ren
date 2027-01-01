import { createRoot, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { COPY_ICON_EXIT_MS } from "../../lib/motion/copyIcon";
import { must } from "../../test/assert";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { ArmedButton, CompactArmedButton } from "./ArmedButton";
import { Button } from "./Button";

let host: HTMLDivElement;
let dispose: () => void;
let removed: string[];
let immediates: number;
const [acting, setActing] = createRoot(() => createSignal(false));
const [compactActing, setCompactActing] = createRoot(() => createSignal(false));
const [compactPending, setCompactPending] = createRoot(() => createSignal(false));
const [immediateMode, setImmediateMode] = createRoot(() => createSignal(false));

beforeEach(() => {
  removed = [];
  immediates = 0;
  setActing(false);
  setCompactActing(false);
  setCompactPending(false);
  setImmediateMode(false);
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => {
    const confirm = createArmConfirm({ onConfirm: (key) => void removed.push(key) });
    const row = (id: string) => (
      <ArmedButton
        confirm={confirm}
        armKey={id}
        label={`Remove ${id}`}
        confirmLabel={`Confirm ${id}`}
        acting={id === "a" && acting()}
        data-tooltip={id}
        data-tooltip-detail="Draft"
        data-tooltip-tone="warn"
      />
    );
    return [
      row("a"),
      row("b"),
      <ArmedButton
        confirm={confirm}
        armKey="draft"
        icon={<span data-icon="x" />}
        label="Discard draft"
        confirmLabel="Confirm discard"
        acting={compactActing()}
        pending={compactPending()}
        onImmediate={immediateMode() ? () => immediates++ : undefined}
      />,
    ];
  }, host);
});

afterEach(() => {
  dispose();
  host.remove();
});

const buttons = () => [...host.querySelectorAll("button")];
const buttonAt = (index: number) => must(buttons()[index], `button[${index}]`);
const labels = () =>
  buttons()
    .slice(0, 2)
    .map((el) => el.textContent);

describe("ArmedButton", () => {
  it("acts on the second press, and only for the row that was armed", () => {
    buttonAt(0).click();
    flush();
    expect([labels(), removed]).toEqual([["Confirm a", "Remove b"], []]);
    buttonAt(1).click();
    flush();
    expect([labels(), removed]).toEqual([["Remove a", "Confirm b"], []]);
    buttonAt(1).click();
    flush();
    expect([labels(), removed]).toEqual([["Remove a", "Remove b"], ["b"]]);
  });

  it("disarms on Escape, on blur, and on a press elsewhere", () => {
    const disarms = [
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      () => buttonAt(0).blur(),
      () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })),
    ];
    for (const disarm of disarms) {
      buttonAt(0).focus();
      buttonAt(0).click();
      flush();
      expect(labels()[0]).toBe("Confirm a");
      disarm();
      flush();
      expect(labels()[0]).toBe("Remove a");
    }
    expect(removed).toEqual([]);
  });

  it("keeps the confirming label while the action runs", () => {
    setActing(true);
    flush();
    expect(labels()).toEqual(["Confirm a", "Remove b"]);
  });

  it("morphs compact icon mode into Confirm label, drops tooltip once armed, and supports immediate bypass", () => {
    const compact = buttonAt(2);
    expect(compact.getAttribute("aria-label")).toBe("Discard draft");
    expect(compact.getAttribute("data-tooltip")).toBe("Discard draft");
    expect(compact.querySelector('[data-icon="x"]')).not.toBeNull();

    compact.click();
    flush();
    expect(compact.textContent).toBe("Confirm discard");
    expect(compact.getAttribute("aria-label")).toBe("Confirm discard");
    expect(compact.getAttribute("data-tooltip")).toBeNull();
    expect(compact.getAttribute("data-armed")).toBe("true");
    expect(removed).toEqual([]);

    compact.click();
    flush();
    expect(removed).toEqual(["draft"]);
    expect(compact.getAttribute("data-tooltip")).toBe("Discard draft");

    setImmediateMode(true);
    flush();
    compact.click();
    flush();
    expect(immediates).toBe(1);
    expect(compact.getAttribute("data-armed")).toBeNull();
  });

  it("renders a spinner overlay and marks compact mode busy while pending", () => {
    const compact = buttonAt(2);
    expect(compact.getAttribute("aria-busy")).toBeNull();
    expect(compact.querySelector('[data-status="pending"]')).toBeNull();

    setCompactPending(true);
    flush();
    expect(compact.getAttribute("aria-busy")).toBe("true");
    expect(compact.getAttribute("data-armed")).toBe("true");
    expect(compact.querySelector('[data-status="pending"] svg')).not.toBeNull();
    expect(compact.textContent).toBe("Confirm discard");
  });

  it("suppresses all caller tooltip fields on text and compact buttons until idle", () => {
    const [phase, setPhase] = createSignal("idle");
    const extra = document.createElement("div");
    const cleanup = render(
      () => (
        <CompactArmedButton
          armed={phase() === "armed"}
          pending={phase() === "pending"}
          busy={phase() === "busy"}
          aria-busy={phase() === "aria-busy" ? "true" : "false"}
          icon={<span data-icon="stop" />}
          confirmLabel="Stop"
          data-tooltip="Stop"
          data-tooltip-detail="Draft"
          data-tooltip-tone="warn"
        />
      ),
      extra,
    );
    const attributes = "[data-tooltip], [data-tooltip-detail], [data-tooltip-tone]";
    try {
      const compact = extra.querySelector("button")!;
      expect(compact.getAttribute("aria-busy")).toBe("false");
      for (const state of ["armed", "pending", "busy", "aria-busy"]) {
        setPhase(state);
        flush();
        expect(compact.matches(attributes)).toBe(false);
        setPhase("idle");
        flush();
        expect(compact.dataset).toMatchObject({
          tooltip: "Stop",
          tooltipDetail: "Draft",
          tooltipTone: "warn",
        });
      }
      const text = buttonAt(0);
      text.click();
      flush();
      expect(text.matches(attributes)).toBe(false);
      text.click();
      flush();
      expect(text.dataset).toMatchObject({
        tooltip: "a",
        tooltipDetail: "Draft",
        tooltipTone: "warn",
      });
    } finally {
      cleanup();
    }
  });

  it("blocks repeated Enter on ArmedButton and announces arming politely without moving focus", () => {
    const btn = buttonAt(0);
    const compact = buttonAt(2);
    const live = () => document.body.querySelector<HTMLElement>("[data-live-announce]");

    btn.focus();
    const repeatUnarmed = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(repeatUnarmed);
    expect(repeatUnarmed.defaultPrevented).toBe(true);

    btn.click();
    flush();
    expect(document.activeElement).toBe(btn);
    expect(labels()[0]).toBe("Confirm a");
    expect(live()?.getAttribute("role")).toBe("status");
    expect(live()?.getAttribute("aria-live")).toBe("polite");
    expect(live()?.textContent).toBe("Confirm a");

    const repeatArmed = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(repeatArmed);
    expect(repeatArmed.defaultPrevented).toBe(true);
    expect(removed).toEqual([]);

    const freshEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(freshEnter);
    expect(freshEnter.defaultPrevented).toBe(false);
    btn.click();
    flush();
    expect(removed).toEqual(["a"]);
    expect(live()?.textContent).toBe("");

    compact.focus();
    const repeatCompact = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    compact.dispatchEvent(repeatCompact);
    expect(repeatCompact.defaultPrevented).toBe(true);
    compact.click();
    flush();
    expect(live()?.textContent).toBe("Confirm discard");
    compact.click();
    flush();
    setCompactActing(true);
    flush();
    expect(live()?.textContent).toBe("");
    setCompactPending(true);
    flush();
    expect(live()?.textContent).toBe("");
  });

  it("updates text ArmedButton aria-label to confirmLabel while armed and restores it on cancel", () => {
    const extra = document.createElement("div");
    document.body.append(extra);
    let stop: (() => void) | null = null;
    try {
      stop = render(() => {
        const confirm = createArmConfirm({ onConfirm: () => {} });
        return (
          <ArmedButton
            confirm={confirm}
            armKey="sched-1"
            label="Delete"
            confirmLabel="Confirm delete"
            aria-label="Delete schedule"
          />
        );
      }, extra);
      const btn = extra.querySelector<HTMLButtonElement>("button")!;
      expect(btn.getAttribute("aria-label")).toBe("Delete schedule");
      btn.click();
      flush();
      expect(btn.getAttribute("aria-label")).toBe("Confirm delete");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flush();
      expect(btn.getAttribute("aria-label")).toBe("Delete schedule");
    } finally {
      stop?.();
      extra.remove();
    }
  });

  it("crossfades ArmedButton on first activation and keeps Button pending/done overlapping", () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const extra = document.createElement("div");
    document.body.append(extra);
    const [pending, setPending] = createSignal(false);
    const [done, setDone] = createSignal(false);
    let stop: (() => void) | null = null;
    try {
      stop = render(() => {
        const confirm = createArmConfirm({ onConfirm: () => {} });
        return (
          <>
            <ArmedButton confirm={confirm} armKey="first" label="Remove" confirmLabel="Confirm" />
            <ArmedButton
              confirm={confirm}
              armKey="icon"
              icon={<span data-icon="trash" />}
              label="Discard"
              confirmLabel="Confirm discard"
            />
            <Button variant="primary" pending={pending()} done={done()}>
              Save
            </Button>
          </>
        );
      }, extra);

      const extraButtons = [...extra.querySelectorAll("button")];
      const textArm = must(extraButtons[0], "textArm");
      const iconArm = must(extraButtons[1], "iconArm");
      const saveBtn = must(extraButtons[2], "saveBtn");
      textArm.click();
      flush();
      expect(textArm.textContent).toBe("Confirm");
      expect(textArm.querySelector('[data-shown="false"]')?.textContent).toBe("Confirm");
      expect(textArm.querySelector('[data-prev="Remove"]')?.getAttribute("data-leaving")).toBe(
        "false",
      );
      frames.flush();
      frames.flush();
      flush();
      expect(textArm.querySelector('[data-shown="true"]')?.textContent).toBe("Confirm");
      expect(textArm.querySelector('[data-prev="Remove"]')?.getAttribute("data-leaving")).toBe(
        "true",
      );
      vi.advanceTimersByTime(COPY_ICON_EXIT_MS);
      flush();
      expect(textArm.querySelector('[data-prev="Remove"]')).toBeNull();

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flush();
      expect(textArm.textContent).toBe("Remove");
      expect(textArm.querySelector("[data-prev]")).toBeNull();
      expect(textArm.querySelector('[data-shown="true"]')?.textContent).toBe("Remove");

      iconArm.click();
      flush();
      expect(iconArm.textContent).toBe("Confirm discard");
      expect(iconArm.querySelector('[data-icon="trash"]')).not.toBeNull();
      expect(iconArm.querySelector('[data-shown="false"]')?.textContent).not.toBeNull();
      frames.flush();
      frames.flush();
      vi.advanceTimersByTime(COPY_ICON_EXIT_MS);
      flush();
      expect(iconArm.querySelector('[data-icon="trash"]')).toBeNull();

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flush();
      expect(iconArm.querySelector("[data-prev]")).toBeNull();
      expect(iconArm.querySelector('[data-icon="trash"]')).not.toBeNull();
      expect(iconArm.querySelector('[data-shown="true"]')).not.toBeNull();

      stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
      setPending(true);
      flush();
      frames.flush();
      frames.flush();
      flush();
      expect(saveBtn.querySelector('[data-status="pending"]')).not.toBeNull();

      setPending(false);
      setDone(true);
      flush();
      const overlays = [...saveBtn.querySelectorAll('[aria-hidden="true"]')];
      expect(overlays.filter((el) => el.hasAttribute("data-shown"))).toHaveLength(2);
      expect(saveBtn.querySelector('[data-status="pending"]')).toBeNull();
      expect(saveBtn.querySelector('[data-status="done"]')?.getAttribute("data-shown")).toBe(
        "false",
      );
      frames.flush();
      frames.flush();
      flush();
      expect(saveBtn.querySelector('[data-status="done"]')?.getAttribute("data-shown")).toBe(
        "true",
      );
      vi.advanceTimersByTime(COPY_ICON_EXIT_MS);
      flush();
      expect(saveBtn.querySelectorAll("[data-shown]")).toHaveLength(1);
    } finally {
      stop?.();
      extra.remove();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
