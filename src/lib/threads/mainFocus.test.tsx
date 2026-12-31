import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubMatchMedia } from "../../test/domStubs";
import { focusOverlayFallback } from "../interaction/focusHandoff";
import { focusOpenedThread, suppressStageMouseFocus } from "./mainFocus";

beforeEach(() => {
  vi.useFakeTimers();
});

function scene(withTitle: boolean) {
  document.body.innerHTML = `
    <aside><div data-thread-row data-thread-row-active="true"><button type="button">Beta (idle)</button></div></aside>
    <header data-top-bar-header>${withTitle ? '<button type="button" data-focus-key="thread-title">Beta</button>' : ""}</header>
    <textarea aria-label="Message"></textarea>`;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each([true, false])("keeps stage taps out of the focus handoff (coarse: %s)", (coarse) => {
  stubMatchMedia((query) => coarse && query === "(pointer: coarse)");
  const click = vi.fn();
  const dispose = render(
    () => (
      <main id="main-content" tabindex={-1} onMouseDown={suppressStageMouseFocus} onClick={click}>
        <div role="region" data-timeline-scroll="" tabindex={0}>
          <div data-timeline-key="live" tabindex={0}>
            <span>Message</span>
          </div>
        </div>
        <div role="group" tabindex={-1}>
          <pre role="region" tabindex={0}>
            Tool output
          </pre>
        </div>
      </main>
    ),
    document.body,
  );
  const main = document.querySelector("main")!;
  const timeline = main.querySelector("div")!;
  const message = main.querySelector("span")!;
  const row = message.parentElement!;
  expect(
    message.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
  ).toBe(true);
  main.focus();
  expect(document.activeElement).toBe(document.body);
  timeline.focus();
  expect(document.activeElement).toBe(coarse ? document.body : timeline);
  row.focus();
  expect(document.activeElement).toBe(coarse ? document.body : row);
  message.click();
  expect(click).toHaveBeenCalledOnce();
  row.blur();
  row.removeAttribute("tabindex");
  vi.runAllTimers();
  row.focus();
  expect(document.activeElement).not.toBe(row);
  timeline.focus({ preventScroll: true });
  expect(document.activeElement).toBe(timeline);
  timeline.blur();
  const output = main.querySelector("pre")!;
  const group = output.parentElement!;
  output.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  for (const target of [group, output]) {
    target.focus();
    expect(document.activeElement).toBe(coarse ? document.body : target);
  }
  vi.runAllTimers();
  group.focus();
  expect(document.activeElement).toBe(group);
  group.blur();
  focusOverlayFallback();
  expect(document.activeElement).toBe(main);
  dispose();
});

describe("focusOpenedThread", () => {
  it("lands on the stage title menu trigger when the bar shows one", () => {
    scene(true);
    focusOpenedThread();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement?.getAttribute("data-focus-key")).toBe("thread-title");
  });

  it("falls back to the opened thread's sidebar row when the bar has no title", () => {
    scene(false);
    focusOpenedThread();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement?.textContent).toBe("Beta (idle)");
  });

  it("skips a hidden drawer and lands in main while the title is inert", () => {
    scene(true);
    document.querySelector("aside")!.setAttribute("aria-hidden", "true");
    document.querySelector("header")!.setAttribute("inert", "");
    const main = document.createElement("main");
    main.id = "main-content";
    main.tabIndex = -1;
    document.body.append(main);
    focusOpenedThread();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(main);
  });

  it("follows keyboard thread navigation from the old row without stealing a later Tab", () => {
    scene(true);
    const previous = document.createElement("button");
    document.body.append(previous);
    previous.focus();
    focusOpenedThread(previous);
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(document.querySelector("aside button"));
    previous.focus();
    focusOpenedThread(previous);
    document.querySelector("textarea")!.focus();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(document.querySelector("textarea"));
  });

  it("leaves focus that something else took first", () => {
    scene(true);
    focusOpenedThread();
    document.querySelector("textarea")!.focus();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
  });
});
