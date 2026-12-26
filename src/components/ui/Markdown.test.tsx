import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./Markdown";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("Markdown streaming wide table focus", () => {
  it("retains focus on a focused overflowing table wrapper across streaming chunks", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          callbacks.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    const [text, setText] = createSignal(
      "| Col A | Col B | Col C |\n| --- | --- | --- |\n| one | two | three |",
    );
    dispose = render(() => <Markdown text={text()} streaming />, document.body);

    const wrap = document.body.querySelector<HTMLElement>(".ren-table-wrap")!;
    expect(wrap).not.toBeNull();
    Object.defineProperty(wrap, "clientWidth", { configurable: true, get: () => 240 });
    Object.defineProperty(wrap, "scrollWidth", { configurable: true, get: () => 680 });
    for (const cb of callbacks) cb([], {} as ResizeObserver);
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    expect(wrap.getAttribute("tabindex")).toBe("0");
    expect(wrap.getAttribute("role")).toBe("region");
    expect(wrap.getAttribute("aria-label")).toBe("Scrollable table");

    wrap.focus();
    expect(document.activeElement).toBe(wrap);

    const removeAttr = vi.spyOn(wrap, "removeAttribute");
    setText(
      "| Col A | Col B | Col C |\n| --- | --- | --- |\n| one | two | three |\n| four | five | six |",
    );
    const removedFocusAttrs = removeAttr.mock.calls
      .map(([name]) => name)
      .filter((name) => name === "tabindex" || name === "role" || name === "aria-label");
    expect(removedFocusAttrs).toEqual([]);
    expect(document.body.querySelector(".ren-table-wrap")).toBe(wrap);
    expect(document.activeElement).toBe(wrap);
    expect(wrap.getAttribute("tabindex")).toBe("0");
    expect(wrap.getAttribute("role")).toBe("region");
    expect(wrap.getAttribute("aria-label")).toBe("Scrollable table");
  });

  it("renders static non-streaming markdown without instantiating template block patching and upgrades cleanly if streaming starts", () => {
    const spy = vi.spyOn(document, "createElement");
    const [text, setText] = createSignal("Hello **world**\n\nSecond paragraph.");
    const [streaming, setStreaming] = createSignal(false);

    dispose = render(() => <Markdown text={text()} streaming={streaming()} />, document.body);
    const templatesBefore = spy.mock.calls.filter(([tag]) => tag === "template").length;
    expect(templatesBefore).toBe(0);
    expect(document.body.textContent).toContain("Hello world");
    expect(document.body.textContent).toContain("Second paragraph.");
    expect(document.body.querySelectorAll("span[data-word]")).toHaveLength(0);

    setStreaming(true);
    setText("Hello **world**\n\nSecond paragraph. Added");
    const spans = document.body.querySelectorAll("span[data-word]");
    expect(spans.length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("Added");
    spy.mockRestore();
  });

  it("preserves unchanged link nodes, inline image focus, and keyboard focus when static markdown refreshes in place", () => {
    const [text, setText] = createSignal(
      "![shot](/assets/demo.png)\n\nRead [guide](https://example.com) now.",
    );
    dispose = render(() => <Markdown text={text()} />, document.body);

    const img = document.body.querySelector<HTMLImageElement>("img")!;
    Object.defineProperty(img, "complete", { configurable: true, value: true });
    Object.defineProperty(img, "naturalWidth", { configurable: true, value: 320 });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: 180 });
    img.dispatchEvent(new Event("load"));

    const zoomBtn = document.body.querySelector<HTMLButtonElement>("button")!;
    expect(zoomBtn).not.toBeNull();
    zoomBtn.focus();
    expect(document.activeElement).toBe(zoomBtn);

    setText("![shot](/assets/demo.png)\n\nRead [guide](https://example.com) updated.");
    expect(document.body.querySelector("button")).toBe(zoomBtn);
    expect(document.activeElement).toBe(zoomBtn);

    const link = document.body.querySelector<HTMLAnchorElement>("a")!;
    link.focus();
    expect(document.activeElement).toBe(link);

    setText("![shot](/assets/demo.png)\n\nRead [guide](https://example.com) again.");
    expect(document.body.querySelector("a")).toBe(link);
    expect(document.activeElement).toBe(link);
    expect(document.body.textContent).toContain("again.");
  });
});
