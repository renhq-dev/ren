import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FADE_MS } from "../../lib/timeline/streamFade";
import { Markdown } from "./Markdown";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("Markdown link icons", () => {
  it("marks each file kind and external links with distinct decorative SVGs", () => {
    const paths = ["src/", "a.ts", "a.json", "a.md", "a.csv", "a.png", "a.sh", "LICENSE"];
    const files = paths.map((path) => `[file](file:///repo/${path})`).join(" ");
    dispose = render(
      () => <Markdown text={`${files} [guide](https://example.com)`} />,
      document.body,
    );
    const icons = document.querySelectorAll(
      'button.ren-file-link > svg:first-child, a[target="_blank"] > svg:last-child',
    );
    expect(icons).toHaveLength(paths.length + 1);
    expect(new Set(Array.from(icons, (icon) => icon.innerHTML)).size).toBe(icons.length);
    for (const icon of icons) {
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(icon.getAttribute("stroke")).toBe("currentColor");
    }
  });

  it("keeps icons through streaming patches and removes them when links wrap images", () => {
    const links = "[file](file:///repo/a.ts) [guide](https://example.com)";
    const [text, setText] = createSignal(links);
    dispose = render(() => <Markdown text={text()} streaming />, document.body);
    const icons = () => document.querySelectorAll("button.ren-file-link > svg, a > svg");
    const initial = icons();
    expect(initial).toHaveLength(2);
    setText(`${links} and more`);
    flush();
    expect(icons()).toHaveLength(2);
    expect(icons()[0]).toBe(initial[0]);
    expect(icons()[1]).toBe(initial[1]);

    setText(links.replace("a.ts", "a.md"));
    flush();
    expect(icons()[0]?.innerHTML).not.toBe(initial[0]?.innerHTML);
    setText("[![a](/a.png)](file:///repo/a.md) [![b](/b.png)](https://example.com)");
    flush();
    expect(
      document.querySelectorAll(
        "button.ren-file-link [data-md-image-host], a [data-md-image-host]",
      ),
    ).toHaveLength(2);
    expect(icons()).toHaveLength(0);
  });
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
    flush();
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
    flush();
    const spans = document.body.querySelectorAll("span[data-word]");
    expect(spans.length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("Added");
    spy.mockRestore();
  });

  it("keeps hydrated content mounted and skips unchanged blocks while streaming", () => {
    const intro =
      '<p><a href="https://example.com">Guide</a> <img src="/shot.png" alt="demo"></p>\n';
    const code = (text: string) =>
      `<div class="ren-list-code" data-lang="sh"><pre><code>${text}</code></pre></div>\n`;
    const [blocks, setBlocks] = createSignal([intro, code("echo")]);
    const [hydrating, setHydrating] = createSignal(true);
    dispose = render(
      () => (
        <Markdown
          blocks={blocks()}
          streaming
          hydrating={hydrating()}
          listCode={(props) => <pre>{props.code}</pre>}
        />
      ),
      document.body,
    );
    const root = document.querySelector('[data-selectable="true"]')!;
    expect(root.querySelector("[data-word]")).toBeNull();
    const link = root.querySelector("a")!;
    const img = root.querySelector("img")!;
    const pre = root.querySelector("pre")!;
    const scanRoot = vi.spyOn(root, "querySelectorAll");
    const scanIntro = vi.spyOn(root.firstElementChild!, "querySelectorAll");
    setHydrating(false);
    setBlocks([intro, code("echo hi"), "<p>more words</p>"]);
    flush();
    expect(scanRoot).not.toHaveBeenCalled();
    expect(scanIntro).not.toHaveBeenCalled();
    expect(root.querySelector("a")).toBe(link);
    expect(root.querySelector("img")).toBe(img);
    expect(root.querySelector("pre")).toBe(pre);
    expect(pre.textContent).toBe("echo hi");
    expect(root.querySelector("span[data-word]")?.textContent).toBe("more words");
  });

  it("keeps inline markup and selection through burst expiry and a later append", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const intro =
      "Read **these notes** and *this guide* at [the link](https://example.com) with `npm test`.";
    const [text, setText] = createSignal(intro);
    dispose = render(() => <Markdown text={text()} streaming />, document.body);
    const inline = Array.from(document.querySelectorAll("strong, em, a, code"));
    expect(inline).toHaveLength(4);
    const selection = window.getSelection()!;
    const word = document.querySelector("strong span[data-word]")!.firstChild!;
    selection.setBaseAndExtent(word, 0, word, 3);
    now.mockReturnValue(FADE_MS + 1);
    setText(`${intro} Next burst`);
    flush();
    const live = document.querySelector("p > span[data-word]:last-of-type");
    expect(live?.textContent).toBe("Next burst");
    expect(selection.anchorNode).toBe(word);
    expect(selection.toString()).toBe("the");
    selection.removeAllRanges();
    setText(`${intro} Next burst continues`);
    flush();
    expect(document.querySelector("strong span[data-word]")).toBeNull();
    expect(document.querySelector("span[data-word]")).toBe(live);
    const after = document.querySelectorAll("strong, em, a, code");
    inline.forEach((node, i) => expect(after[i]).toBe(node));
    now.mockRestore();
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
    flush();

    const zoomBtn = document.body.querySelector<HTMLButtonElement>("button")!;
    expect(zoomBtn).not.toBeNull();
    zoomBtn.focus();
    expect(document.activeElement).toBe(zoomBtn);

    setText("![shot](/assets/demo.png)\n\nRead [guide](https://example.com) updated.");
    flush();
    expect(document.body.querySelector("button")).toBe(zoomBtn);
    expect(document.activeElement).toBe(zoomBtn);

    const link = document.body.querySelector<HTMLAnchorElement>("a")!;
    link.focus();
    expect(document.activeElement).toBe(link);

    setText("![shot](/assets/demo.png)\n\nRead [guide](https://example.com) again.");
    flush();
    expect(document.body.querySelector("a")).toBe(link);
    expect(document.activeElement).toBe(link);
    expect(document.body.textContent).toContain("again.");
  });

  it("skips post-mount DOM selector scans for plain static blocks and still detaches tables, images, and list code when removed", () => {
    const querySpy = vi.spyOn(Element.prototype, "querySelectorAll");
    dispose = render(
      () => (
        <Markdown
          blocks={["<p>First plain paragraph</p>", "<p>Second <strong>plain</strong> block</p>"]}
          listCode={(props) => <pre>{props.code}</pre>}
        />
      ),
      document.body,
    );
    expect(querySpy).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("First plain paragraph");
    expect(document.body.textContent).toContain("Second plain block");
    querySpy.mockRestore();
    dispose();
    dispose = null;

    const [blocks, setBlocks] = createSignal<readonly string[]>([
      '<div class="ren-table-wrap"><table><tr><td>Cell</td></tr></table></div>',
      '<div class="ren-list-code" data-lang="ts"><pre><code>const x = 1;</code></pre></div>',
      '<p><img src="/demo.png" alt="demo"></p>',
    ]);
    dispose = render(
      () => <Markdown blocks={blocks()} listCode={(props) => <pre>{props.code}</pre>} />,
      document.body,
    );
    expect(document.body.querySelector(".ren-table-wrap")).not.toBeNull();
    expect(document.body.querySelector("[data-md-image-host]")).not.toBeNull();
    expect(document.body.querySelector(".ren-list-code pre")?.textContent).toBe("const x = 1;");

    setBlocks(["<p>Only plain prose remains</p>"]);
    flush();
    expect(document.body.querySelector(".ren-table-wrap")).toBeNull();
    expect(document.body.querySelector("[data-md-image-host]")).toBeNull();
    expect(document.body.querySelector(".ren-list-code")).toBeNull();
    expect(document.body.textContent).toContain("Only plain prose remains");
  });
});
