import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { COPY_ICON_EXIT_MS } from "../../lib/motion/copyIcon";
import {
  ACTION_PENDING_DELAY_MS,
  LoadingStartContext,
  PANE_LOADING_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
} from "../../lib/pending";
import buttonStyles from "./Button.module.css";
import { BusyLabel, LoadingPane, PaneAction } from "./States";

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
    flush();
    expect(spinner()).toBeNull();

    vi.advanceTimersByTime(1);
    flush();
    expect(spinnerLabel()).toBe("Loading thread");
    vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS - PANE_LOADING_DELAY_MS - 1);
    flush();
    expect(caption()).toBe("");

    vi.advanceTimersByTime(1);
    flush();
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
        <LoadingStartContext value={() => startedAt}>
          <LoadingPane label="Loading diff…" />
        </LoadingStartContext>
      ),
      document.body,
    );
    vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS - 1501);
    flush();
    expect(caption()).toBe("");
    vi.advanceTimersByTime(1);
    flush();
    expect(caption()).toBe("Loading diff…");
  });

  it("never captions a wait whose owner is still holding the spinner back", () => {
    const [shown, setShown] = createSignal(false);
    dispose = render(() => <LoadingPane label="Loading thread" shown={shown()} />, document.body);
    vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS);
    flush();
    expect(caption()).toBe("");
    setShown(true);
    flush();
    expect(caption()).toBe("Loading thread…");
  });
});

describe("PaneAction and BusyLabel", () => {
  it("defaults PaneAction to secondary and supports primary for empty-state creation CTAs", () => {
    dispose = render(
      () => (
        <>
          <PaneAction>Retry</PaneAction>
          <PaneAction primary>New profile</PaneAction>
        </>
      ),
      document.body,
    );
    const actionButtons = [...document.body.querySelectorAll("button")];
    const retryBtn = must(actionButtons[0], "retryBtn");
    const createBtn = must(actionButtons[1], "createBtn");
    const secondary = must(buttonStyles.secondary, "buttonStyles.secondary");
    const primary = must(buttonStyles.primary, "buttonStyles.primary");
    expect(retryBtn.classList.contains(secondary)).toBe(true);
    expect(retryBtn.classList.contains(primary)).toBe(false);
    expect(createBtn.classList.contains(primary)).toBe(true);
    expect(createBtn.classList.contains(secondary)).toBe(false);
  });

  it("hides BusyLabel children from assistive tech while its delayed spinner is shown", () => {
    const [busy, setBusy] = createSignal(true);
    dispose = render(
      () => (
        <BusyLabel busy={busy()} label="Restoring thread">
          Restore
        </BusyLabel>
      ),
      document.body,
    );
    const labelSpan = document.body.querySelector("span > span")!;
    expect(labelSpan.getAttribute("aria-hidden")).toBeNull();
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
    flush();
    expect(labelSpan.getAttribute("aria-hidden")).toBe("true");
    expect(document.body.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe(
      "Restoring thread",
    );
    setBusy(false);
    flush();
    expect(labelSpan.getAttribute("aria-hidden")).toBeNull();
    expect(document.body.querySelector('[role="status"]')).toBeNull();
    expect(document.body.querySelector('[data-shown="false"]')).not.toBeNull();
    vi.advanceTimersByTime(COPY_ICON_EXIT_MS);
    flush();
    expect(document.body.querySelector('[data-shown="false"]')).toBeNull();
  });
});
