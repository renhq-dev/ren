import { afterEach, describe, expect, it } from "vitest";
import { focusOpenedThread } from "./mainFocus";

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

function scene(withTitle: boolean) {
  document.body.innerHTML = `
    <aside><div data-thread-row data-thread-row-active="true"><button type="button">Beta (idle)</button></div></aside>
    <header data-top-bar-header>${withTitle ? '<button type="button" data-focus-key="thread-title">Beta</button>' : ""}</header>
    <textarea aria-label="Message"></textarea>`;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("focusOpenedThread", () => {
  it("lands on the stage title menu trigger when the bar shows one", async () => {
    scene(true);
    focusOpenedThread();
    await frame();
    expect(document.activeElement?.getAttribute("data-focus-key")).toBe("thread-title");
  });

  it("falls back to the opened thread's sidebar row when the bar has no title", async () => {
    scene(false);
    focusOpenedThread();
    await frame();
    expect(document.activeElement?.textContent).toBe("Beta (idle)");
  });

  it("leaves focus that something else took first", async () => {
    scene(true);
    focusOpenedThread();
    document.querySelector("textarea")!.focus();
    await frame();
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
  });
});
