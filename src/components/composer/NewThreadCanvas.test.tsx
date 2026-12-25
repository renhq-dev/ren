import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    expect(exit).toBeNull();
    expect(ghost()).not.toBeNull();
    setOpen(true);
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
    expect(root.querySelector("h1")?.textContent).toContain("Fork of");
    expect(root.querySelector("h1")?.textContent).toContain("Auth refresh");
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
    expect(stageObservers()).toHaveLength(1);
    expect(stageObservers()[0]?.disconnected).toBe(false);

    setBottomInset(142);
    setBottomInset(190);
    expect(stageObservers()).toHaveLength(1);
    expect(stageObservers()[0]?.disconnected).toBe(false);

    setCentered(false);
    expect(stageObservers()[0]?.disconnected).toBe(true);
  });
});
