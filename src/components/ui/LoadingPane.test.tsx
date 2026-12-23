import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LoadingStartContext,
  PANE_LOADING_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
} from "../../lib/pending";
import { LoadingPane } from "./States";

let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const pane = () => document.querySelector('[aria-busy="true"]');
const spinner = () => pane()?.querySelector("svg");
const spinnerLabel = () => spinner()?.getAttribute("aria-label") ?? null;
const caption = () => {
  const copy = pane()?.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
  return copy.textContent;
};

describe("LoadingPane", () => {
  it("shows a labelled spinner first, then names a stalled wait once in visible text", () => {
    dispose = render(() => <LoadingPane label="Loading thread" />, document.body);
    vi.advanceTimersByTime(PANE_LOADING_DELAY_MS - 1);
    expect(spinner()).toBeNull();

    vi.advanceTimersByTime(1);
    expect(spinnerLabel()).toBe("Loading thread");
    vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS - PANE_LOADING_DELAY_MS - 1);
    expect(caption()).toBe("");

    vi.advanceTimersByTime(1);
    expect(caption()).toBe("Loading thread…");
    expect(spinner()).not.toBeNull();
    expect(spinnerLabel()).toBeNull();
    expect(pane()?.getAttribute("aria-busy")).toBe("true");
  });

  it("counts the time a lazy view already spent loading", () => {
    const startedAt = performance.now();
    vi.advanceTimersByTime(1500);
    dispose = render(
      () => (
        <LoadingStartContext.Provider value={() => startedAt}>
          <LoadingPane label="Loading diff…" />
        </LoadingStartContext.Provider>
      ),
      document.body,
    );
    vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS - 1501);
    expect(caption()).toBe("");
    vi.advanceTimersByTime(1);
    expect(caption()).toBe("Loading diff…");
  });

  it("never captions a wait whose owner is still holding the spinner back", () => {
    const [shown, setShown] = createSignal(false);
    dispose = render(() => <LoadingPane label="Loading thread" shown={shown()} />, document.body);
    vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS);
    expect(caption()).toBe("");
    setShown(true);
    expect(caption()).toBe("Loading thread…");
  });
});
