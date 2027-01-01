import { ShellContext, type ShellRuntime } from "./shell/shellContext";
import { createRoot, createSignal, flush, lazy, Show, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { LazyBoundary } from "../components/shared/LazyBoundary";
import { createBootBarrier, useBootGate } from "./bootBarrier";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("BootBarrier", () => {
  it("tracks initial and dynamically registered gates until all settle or barrier deactivates", () => {
    const out = createRoot((stop) => {
      dispose = stop;
      const [active, setActive] = createSignal(true);
      const [catalogReady, setCatalogReady] = createSignal(false);
      const [optionsReady, setOptionsReady] = createSignal(false);
      const barrier = createBootBarrier(active, [{ id: "catalog", ready: catalogReady }]);
      return { barrier, optionsReady, setActive, setCatalogReady, setOptionsReady };
    });

    expect(out.barrier.settled()).toBe(false);
    expect(out.barrier.pending()).toEqual(["catalog"]);
    expect(out.barrier.has("catalog")).toBe(true);
    expect(out.barrier.has("composer")).toBe(false);

    const release = out.barrier.register("composer", out.optionsReady);
    flush();
    expect(out.barrier.has("composer")).toBe(true);
    expect(out.barrier.pending()).toEqual(["catalog", "composer"]);

    out.setCatalogReady(true);
    flush();
    expect(out.barrier.settled()).toBe(false);
    expect(out.barrier.pending()).toEqual(["composer"]);

    out.setOptionsReady(true);
    flush();
    expect(out.barrier.settled()).toBe(true);
    expect(out.barrier.pending()).toEqual([]);

    out.setOptionsReady(false);
    flush();
    expect(out.barrier.settled()).toBe(false);

    release();
    release();
    flush();
    expect(out.barrier.has("composer")).toBe(false);
    expect(out.barrier.settled()).toBe(true);

    out.setCatalogReady(false);
    flush();
    expect(out.barrier.settled()).toBe(false);

    out.setActive(false);
    flush();
    expect(out.barrier.settled()).toBe(true);
    expect(out.barrier.pending()).toEqual([]);
  });

  it("registers and cleans up via useBootGate on mount/unmount and skips registration once inactive", () => {
    const [active, setActive] = createSignal(true);
    const [showA, setShowA] = createSignal(true);
    const [showB, setShowB] = createSignal(false);
    const [readyA, setReadyA] = createSignal(false);
    let barrier!: ReturnType<typeof createBootBarrier>;

    function Child(props: { id: string; ready: () => boolean }) {
      useBootGate(
        untrack(() => props.id),
        () => props.ready(),
      );
      return <div />;
    }

    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => {
      barrier = createBootBarrier(active);
      return (
        <ShellContext value={{ bootBarrier: barrier } as ShellRuntime}>
          <Show when={showA()}>
            <Child id="a" ready={readyA} />
          </Show>
          <Show when={showB()}>
            <Child id="b" ready={() => false} />
          </Show>
        </ShellContext>
      );
    }, host);
    flush();

    expect(barrier.has("a")).toBe(true);
    expect(barrier.settled()).toBe(false);
    expect(barrier.pending()).toEqual(["a"]);

    setReadyA(true);
    flush();
    expect(barrier.settled()).toBe(true);

    setShowA(false);
    flush();
    expect(barrier.has("a")).toBe(false);

    setActive(false);
    flush();
    setShowB(true);
    flush();
    expect(barrier.has("b")).toBe(false);
    expect(barrier.settled()).toBe(true);
  });

  it.each([true, false])("holds boot for lazy content (inline=%s)", async (inline) => {
    let resolveChunk!: (mod: { default: () => HTMLElement }) => void;
    const LazyChild = lazy(
      () =>
        new Promise<{ default: () => HTMLElement }>((resolve) => {
          resolveChunk = resolve;
        }),
    );
    let barrier!: ReturnType<typeof createBootBarrier>;
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => {
      barrier = createBootBarrier(() => true);
      return (
        <ShellContext value={{ bootBarrier: barrier } as ShellRuntime}>
          <LazyBoundary
            title="Err"
            inline={inline}
            header={<header />}
            {...(inline ? {} : { label: "Loading view" })}
          >
            <LazyChild />
          </LazyBoundary>
        </ShellContext>
      );
    }, host);
    flush();

    expect(barrier.settled()).toBe(false);
    expect(barrier.pending()).toEqual([inline ? "lazy:Err" : "lazy:Loading view"]);
    expect(host.querySelector("header") !== null).toBe(!inline);

    resolveChunk({
      default: () => {
        const el = document.createElement("div");
        el.textContent = "ready";
        return el;
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    flush();

    expect(barrier.settled()).toBe(true);
    expect(barrier.pending()).toEqual([]);
    expect(host.textContent).toContain("ready");
  });
});
