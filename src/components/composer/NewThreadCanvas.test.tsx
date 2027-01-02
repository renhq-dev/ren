import { createSignal, flush, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asHostId } from "../../lib/daemon/hostRef";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import type { ForkDraftContext } from "../../lib/threads/newThreadStore";
import { NewThreadCanvas } from "./NewThreadCanvas";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

interface MountOptions {
  centered?: boolean;
  onLift?: (lift: number) => void;
  exitRef?: (exit: (() => void) | null) => void;
}

const mount = (hostSwitchable: boolean, noHarnesses = true, options: MountOptions = {}) => {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <NewThreadCanvas
        bottomInset={0}
        noHarnesses={noHarnesses}
        hostSwitchable={hostSwitchable}
        harnessSetup={<div data-harness-setup />}
        centered={options.centered}
        onLift={options.onLift}
        exitRef={options.exitRef}
        selector={<div data-selector />}
      />
    ),
    root,
  );
  return root;
};

const unmount = () => {
  dispose?.();
  dispose = null;
};

describe("NewThreadCanvas", () => {
  it("keeps the location bar under the empty state when another host can be picked", () => {
    const root = mount(true);
    expect(root.querySelector("[data-harness-setup]")).not.toBeNull();
    expect(root.querySelector("[data-selector]")).not.toBeNull();
  });

  it("reserves a composer slot under the target row only while centered with harnesses", () => {
    const lifts: number[] = [];
    const root = mount(false, false, { centered: true, onLift: (lift) => lifts.push(lift) });
    const slot = root.querySelector("[data-composer-slot]");
    expect(slot).not.toBeNull();
    expect(slot!.previousElementSibling?.contains(root.querySelector("[data-selector]"))).toBe(
      true,
    );
    expect(lifts.every((lift) => lift === 0)).toBe(true);
    unmount();
    document.body.replaceChildren();
    expect(mount(false, false).querySelector("[data-composer-slot]")).toBeNull();
    unmount();
    document.body.replaceChildren();
    expect(mount(true, true, { centered: true }).querySelector("[data-composer-slot]")).toBeNull();
  });

  it("leaves an inert copy of the header to fade out on send, cleared when a new draft opens", () => {
    let exit: (() => void) | null = null;
    const [open, setOpen] = createSignal(true);
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <main>
          <Show when={open()}>
            <NewThreadCanvas
              bottomInset={0}
              centered
              exitRef={(fn) => (exit = fn)}
              selector={<div data-selector />}
            />
          </Show>
          <footer />
        </main>
      ),
      root,
    );
    exit!();
    const ghost = () => root.querySelector<HTMLElement>("[inert]");
    expect(ghost()?.getAttribute("aria-hidden")).toBe("true");
    expect(ghost()?.getAttribute("data-centered")).toBe("true");
    expect(ghost()?.textContent).toContain("What should we build?");
    setOpen(false);
    flush();
    expect(exit).toBeNull();
    expect(ghost()).not.toBeNull();
    setOpen(true);
    flush();
    expect(ghost()).toBeNull();
  });

  it("renders the new-thread prompt and preserves fork headings", () => {
    const [forkSource, setForkSource] = createSignal<string | null>(null);
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <NewThreadCanvas
          bottomInset={0}
          forkSourceTitle={forkSource()}
          selector={<button type="button">ren</button>}
        />
      ),
      root,
    );

    expect(root.querySelector("h1")?.textContent).toBe("What should we build?");

    setForkSource("Auth refresh");
    flush();
    expect(root.querySelector("h1")?.textContent).toContain("Fork of");
    expect(root.querySelector("h1")?.textContent).toContain("Auth refresh");
  });

  it("shows fork origin HostTag on remote or cross-host forks and stays silent on primary-only forks", () => {
    const [sourceHostId, setSourceHostId] = createSignal<"srv_bbx" | null>(null);
    const [portable, setPortable] = createSignal(false);
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (id) => (id === "srv_bbx" ? "buildbox" : "Mac Mini"),
          }}
        >
          <NewThreadCanvas
            bottomInset={0}
            forkContext={{
              sourceTitle: "Queue jitter fix",
              sourceHostId: sourceHostId() ? asHostId("srv_bbx") : null,
              turnNumber: null,
              totalTurns: null,
              text: "Transcript body",
              refreshing: false,
              error: null,
              portable: portable(),
            }}
            selector={<button type="button">ren</button>}
          />
        </HostRuntimeContext>
      ),
      root,
    );

    expect(root.querySelector("[data-fork-meta] [data-host-tag]")).toBeNull();

    setSourceHostId("srv_bbx");
    flush();
    expect(root.querySelector("[data-fork-meta] [data-host-tag]")?.textContent).toBe("buildbox");

    root.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click();
    flush();
    expect(document.querySelector("[data-fork-preview-dialog] [data-host-tag]")?.textContent).toBe(
      "buildbox",
    );

    setSourceHostId(null);
    setPortable(true);
    flush();
    expect(root.querySelector("[data-fork-meta] [data-host-tag]")?.textContent).toBe("Mac Mini");
  });

  it("drops no ghost when the composer is docked", () => {
    let exit: (() => void) | null = null;
    const root = mount(false, false, { exitRef: (fn) => (exit = fn) });
    exit!();
    expect(root.querySelector("[inert]")).toBeNull();
  });

  it("shows only the empty state on a single host", () => {
    const root = mount(false);
    expect(root.querySelector("[data-harness-setup]")).not.toBeNull();
    expect(root.querySelector("[data-selector]")).toBeNull();
  });

  it("never constructs or retains a ResizeObserver while not centered", () => {
    const created: { observed: Element[]; disconnected: boolean }[] = [];
    class SpyRO {
      observed: Element[] = [];
      disconnected = false;
      constructor() {
        created.push(this);
      }
      observe(el: Element) {
        this.observed.push(el);
      }
      unobserve() {}
      disconnect() {
        this.disconnected = true;
      }
    }
    vi.stubGlobal("ResizeObserver", SpyRO);

    const [centered, setCentered] = createSignal(false);
    const [bottomInset, setBottomInset] = createSignal(118);
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <NewThreadCanvas
          bottomInset={bottomInset()}
          centered={centered()}
          noHarnesses={false}
          selector={<div data-selector />}
        />
      ),
      root,
    );
    const stageObservers = () => created.filter((ro) => ro.observed.length > 1);
    expect(stageObservers()).toHaveLength(0);

    setCentered(true);
    flush();
    expect(stageObservers()).toHaveLength(1);
    expect(stageObservers()[0]?.disconnected).toBe(false);

    setBottomInset(142);
    flush();
    setBottomInset(190);
    flush();
    expect(stageObservers()).toHaveLength(1);
    expect(stageObservers()[0]?.disconnected).toBe(false);

    setCentered(false);
    flush();
    expect(stageObservers()[0]?.disconnected).toBe(true);
  });

  it("renders fork scope, opens ReadingDialog preview with Escape focus return, and preserves focus across Retry and refresh", async () => {
    const onRemoveFork = vi.fn();
    const [forkContext, setForkContext] = createSignal<ForkDraftContext | null>({
      sourceTitle: "Stream cache latency",
      turnNumber: 3,
      totalTurns: 5,
      text: "## Prior conversation\n\nUser: Check ring buffer\nAssistant: Measured 6.4ms.",
      refreshing: false,
      error: null,
      portable: false,
    });
    const onRetryFork = vi.fn(() => {
      setForkContext((prev) => (prev ? { ...prev, refreshing: true, error: null } : prev));
    });
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <NewThreadCanvas
          bottomInset={0}
          forkContext={forkContext()}
          hostSwitchable
          onRemoveFork={onRemoveFork}
          onRetryFork={onRetryFork}
          hostId={null}
          selector={<button type="button">ren</button>}
        />
      ),
      root,
    );

    const meta = () => root.querySelector<HTMLElement>("[data-fork-meta]");
    const scopeEl = () => meta()?.querySelector<HTMLElement>("[data-fork-scope]");
    const primaryLabel = () =>
      primaryBtn.querySelector<HTMLElement>(":scope > span > span > span:not([aria-hidden])")
        ?.textContent;
    expect(scopeEl()?.textContent).toBe("Up to turn 3 of 5");
    expect(meta()?.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);

    const primaryBtn = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.getAttribute("aria-haspopup") === "dialog",
    )!;
    const removeBtn = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent === "Remove",
    )!;
    expect(primaryBtn).toBeDefined();
    expect(primaryLabel()).toBe("Preview");
    expect(removeBtn).toBeDefined();

    primaryBtn.focus();
    primaryBtn.click();
    flush();
    const dialog = () => document.body.querySelector<HTMLElement>("[data-fork-preview-dialog]");
    expect(dialog()).not.toBeNull();
    expect(dialog()?.textContent).toContain("Fork of Stream cache latency");
    expect(dialog()?.textContent).toContain("Up to turn 3 of 5");
    expect(dialog()?.querySelector('[data-selectable="true"]')?.textContent).toContain(
      "Measured 6.4ms.",
    );

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(document.activeElement).toBe(primaryBtn);

    setForkContext({
      sourceTitle: "Stream cache latency",
      turnNumber: null,
      totalTurns: 5,
      text: "Full transcript text",
      refreshing: false,
      error: null,
      portable: false,
    });
    flush();
    expect(scopeEl()?.textContent).toBe("Full history");

    setForkContext({
      sourceTitle: "Stream cache latency",
      turnNumber: 3,
      totalTurns: 3,
      text: "Turn 3 text",
      refreshing: false,
      error: null,
      portable: false,
    });
    flush();
    expect(scopeEl()?.textContent).toBe("Up to turn 3");

    vi.useFakeTimers();
    try {
      setForkContext({
        sourceTitle: "Stream cache latency",
        turnNumber: 3,
        totalTurns: 5,
        text: null,
        refreshing: true,
        error: null,
        portable: true,
      });
      flush();
      expect(scopeEl()?.textContent).toBe("Up to turn 3 of 5");
      expect(primaryBtn.getAttribute("aria-disabled")).toBe("true");
      expect(primaryBtn.getAttribute("data-tooltip")).toBe("Updating context…");
      expect(primaryBtn.getAttribute("aria-busy")).toBeNull();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
      flush();
      expect(primaryBtn.getAttribute("aria-busy")).toBeNull();
      vi.advanceTimersByTime(1);
      flush();
      expect(primaryBtn.getAttribute("aria-busy")).toBe("true");
      primaryBtn.click();
      flush();
      expect(dialog()).toBeNull();

      setForkContext({
        sourceTitle: "Stream cache latency",
        turnNumber: 3,
        totalTurns: 5,
        text: null,
        refreshing: false,
        error: "Update the ren host to build portable fork context.",
        portable: true,
      });
      flush();
      expect(scopeEl()?.textContent).toBe("Up to turn 3 of 5");
      expect(primaryLabel()).toBe("Retry");
      expect(primaryBtn.getAttribute("aria-busy")).toBeNull();
      primaryBtn.focus();
      primaryBtn.click();
      flush();
      expect(onRetryFork).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(primaryBtn);
      expect(primaryBtn.getAttribute("aria-disabled")).toBe("true");
      expect(primaryBtn.getAttribute("data-tooltip")).toBe("Updating context…");
      expect(scopeEl()?.textContent).toBe("Up to turn 3 of 5");
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
      flush();
      expect(primaryBtn.getAttribute("aria-busy")).toBe("true");

      setForkContext({
        sourceTitle: "Stream cache latency",
        turnNumber: 3,
        totalTurns: 5,
        text: "Recovered portable context",
        refreshing: false,
        error: null,
        portable: true,
      });
      flush();
      expect(document.activeElement).toBe(primaryBtn);
      expect(primaryLabel()).toBe("Preview");
      expect(primaryBtn.getAttribute("aria-disabled")).toBeNull();
      expect(primaryBtn.getAttribute("aria-busy")).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    removeBtn.click();
    expect(onRemoveFork).toHaveBeenCalledTimes(1);
  });

  it("coalesces burst canvas scroll events into one animation frame lift measurement", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      if (id > 0 && id <= frames.length) frames[id - 1] = () => {};
    });

    const lifts: number[] = [];
    const root = mount(false, false, { centered: true, onLift: (lift) => lifts.push(lift) });
    flush();

    const canvas = root.firstElementChild;
    const slot = root.querySelector<HTMLElement>("[data-composer-slot]");
    expect(canvas).not.toBeNull();
    expect(slot).not.toBeNull();

    let slotBottom = 528;
    const canvasReads = vi.fn(() => new DOMRect(0, 0, 800, 900));
    const slotReads = vi.fn(() => new DOMRect(0, slotBottom - 108, 600, 108));
    canvas!.getBoundingClientRect = canvasReads;
    slot!.getBoundingClientRect = slotReads;
    const dummyRect = new DOMRect(0, 0, 1, 1);
    slot!.getClientRects = () => Object.assign([dummyRect], { item: () => dummyRect });
    lifts.length = 0;
    frames.length = 0;

    slotBottom = 500;
    canvas!.dispatchEvent(new Event("scroll"));
    slotBottom = 480;
    canvas!.dispatchEvent(new Event("scroll"));
    slotBottom = 460;
    canvas!.dispatchEvent(new Event("scroll"));

    expect(canvasReads).not.toHaveBeenCalled();
    expect(slotReads).not.toHaveBeenCalled();
    expect(frames.length).toBeGreaterThan(0);

    for (const run of frames.splice(0)) run(16);
    expect(canvasReads).toHaveBeenCalledTimes(1);
    expect(slotReads).toHaveBeenCalledTimes(1);
    expect(lifts).toEqual([440]);
  });
});
