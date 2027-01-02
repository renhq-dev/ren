import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCopyAnnouncement,
  COPY_FEEDBACK_MS,
  COPY_REANNOUNCE_DELAY_MS,
} from "../../lib/copyFeedback";
import { WORKER_HIGHLIGHT_MIN_CHARS } from "../../lib/timeline/highlightOffload";
import { createHighlightWorkerHandler } from "../../lib/timeline/highlightWorkerRuntime";
import { findRowRanges } from "../../lib/timeline/searchHighlight";
import { buildSearchPattern } from "../../lib/timeline/timelineSearch";
import { CodeBlock } from "./CodeBlock";

const copyMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../lib/platform/clipboard", () => ({ copyText: copyMock }));

let host: HTMLDivElement;
let dispose: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  clearCopyAnnouncement();
  copyMock.mockClear();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  clearCopyAnnouncement();
  dispose?.();
  host.remove();
  vi.useRealTimers();
});

describe("CodeBlock accessibility", () => {
  it("exposes a language-specific region, concise tooltip, and polite copy announcement when lang is set", async () => {
    dispose = render(() => <CodeBlock lang="typescript" code="const x = 1;" />, host);

    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    expect(region).not.toBeNull();
    expect(region.getAttribute("aria-label")).toBe("typescript code");

    const lang = region.querySelector<HTMLElement>("[data-tooltip-overflow]")!;
    expect(lang.textContent).toBe("typescript");
    expect(lang.getAttribute("aria-hidden")).toBe("true");
    expect(lang.getAttribute("translate")).toBe("no");
    expect(lang.getAttribute("data-tooltip")).toBe("typescript");

    const button = region.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("Copy typescript code");
    expect(button.getAttribute("data-tooltip")).toBe("Copy code");

    const pre = region.querySelector<HTMLElement>("pre")!;
    expect(pre.getAttribute("data-selectable")).toBe("true");
    expect(pre.hasAttribute("data-search-text")).toBe(true);

    const announcer = document.body.querySelector<HTMLElement>("[data-live-announce]")!;
    button.click();
    await Promise.resolve();
    flush();
    expect(copyMock).toHaveBeenCalledExactlyOnceWith("const x = 1;");
    expect(button.getAttribute("aria-label")).toBe("Copied typescript code");
    expect(button.getAttribute("data-tooltip")).toBe("Copied");
    expect(announcer.textContent).toBe("Copied typescript code");

    button.click();
    await Promise.resolve();
    flush();
    expect(announcer.textContent).toBe("");
    await vi.advanceTimersByTimeAsync(COPY_REANNOUNCE_DELAY_MS);
    expect(announcer.textContent).toBe("Copied typescript code");

    await vi.advanceTimersByTimeAsync(COPY_FEEDBACK_MS);
    expect(button.getAttribute("aria-label")).toBe("Copy typescript code");
    expect(button.getAttribute("data-tooltip")).toBe("Copy code");
    expect(announcer.textContent).toBe("");
  });

  it("keeps oversized fence identifiers out of tooltips", () => {
    const lang = "x".repeat(500);
    dispose = render(() => <CodeBlock lang={lang} code="plain text" />, host);
    expect(host.textContent).toContain(lang);
    expect(host.querySelector("[data-tooltip-overflow]")).toBeNull();
  });

  it("falls back to generic code labels when lang is empty or whitespace", async () => {
    dispose = render(() => <CodeBlock lang="   " code="plain text" />, host);

    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    expect(region.getAttribute("aria-label")).toBe("Code");

    const lang = region.querySelector<HTMLElement>('span[aria-hidden="true"]')!;
    expect(lang.hasAttribute("data-tooltip-overflow")).toBe(false);
    expect(lang.textContent).toBe("text");
    expect(lang.getAttribute("aria-hidden")).toBe("true");
    expect(lang.getAttribute("translate")).toBeNull();
    expect(lang.getAttribute("data-tooltip")).toBeNull();

    const button = region.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("Copy code");
    expect(button.getAttribute("data-tooltip")).toBe("Copy code");

    const announcer = document.body.querySelector<HTMLElement>("[data-live-announce]")!;
    button.click();
    await Promise.resolve();
    flush();
    expect(button.getAttribute("aria-label")).toBe("Copied code");
    expect(button.getAttribute("data-tooltip")).toBe("Copied");
    expect(announcer.textContent).toBe("Copied code");
  });

  it("marks fenced diff blocks with full-row add/del markers, tinted signs, and searchable line separators", () => {
    dispose = render(
      () => (
        <CodeBlock
          lang="diff"
          code={"--- a/tokens.css\n+++ b/tokens.css\n@@ -1 +1 @@\n-old\n+new\n context\n"}
        />
      ),
      host,
    );

    const pre = host.querySelector<HTMLElement>("pre")!;
    expect(pre.getAttribute("data-diff")).toBe("true");
    const lines = [...pre.querySelectorAll<HTMLElement>("[class*='line']")];
    expect(lines.map((el) => el.getAttribute("data-diff"))).toEqual([
      null,
      null,
      null,
      "del",
      "add",
      null,
    ]);
    expect(lines[3]?.textContent).toBe("-old\n");
    expect(lines[3]?.firstElementChild?.textContent).toBe("-");
    expect(lines[4]?.textContent).toBe("+new\n");
    expect(lines[4]?.firstElementChild?.textContent).toBe("+");
    expect(lines[5]?.textContent).toBe(" context\n");
    expect(findRowRanges(host, buildSearchPattern("old +new")!)).toHaveLength(1);
    expect(findRowRanges(host, buildSearchPattern("old+new")!)).toHaveLength(0);
  });

  it("skips arrival attributes on static historical code blocks while keeping arrival and settle on live blocks", () => {
    dispose = render(
      () => (
        <>
          <CodeBlock lang="ts" code={"const a = 1;\nconst b = 2;"} />
          <CodeBlock lang="ts" code={"const c = 3;"} arrive />
        </>
      ),
      host,
    );

    const regions = [...host.querySelectorAll<HTMLElement>('[role="region"]')];
    expect(regions[0]?.hasAttribute("data-arrive")).toBe(false);
    expect(regions[1]?.getAttribute("data-arrive")).toBe("materialize");
    regions[1]?.dispatchEvent(new Event("animationend"));
    flush();
    expect(regions[1]?.hasAttribute("data-arrive")).toBe(false);
  });

  it("preserves user selection across async worker syntax coloring and defers offscreen line spans while keeping full searchable text", async () => {
    vi.useRealTimers();
    const pending: (() => Promise<void>)[] = [];

    class FakeWorker {
      private listeners = new Map<string, ((event: MessageEvent<unknown>) => void)[]>();
      private handler = createHighlightWorkerHandler((response) => {
        const event = { data: response } as MessageEvent<unknown>;
        for (const fn of this.listeners.get("message") ?? []) fn(event);
      });

      postMessage(data: unknown) {
        pending.push(() => this.handler(data));
      }

      addEventListener(type: string, fn: (event: MessageEvent<unknown>) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }

      terminate() {}
    }

    vi.stubGlobal("Worker", FakeWorker);
    vi.resetModules();
    const freshSolid = await import("solid-js");
    const freshWeb = await import("@solidjs/web");
    const { CodeBlock: FreshCodeBlock } = await import("./CodeBlock");

    const lines = Array.from(
      { length: 720 },
      (_, i) => `const row_${i + 1}: number = ${i + 1};`,
    ).join("\n");
    expect(lines.length).toBeGreaterThanOrEqual(WORKER_HIGHLIGHT_MIN_CHARS);

    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    host.append(scroller);

    let scrollTop = 0;
    Object.defineProperty(scroller, "getBoundingClientRect", {
      value: () => ({
        top: 0,
        bottom: 400,
        left: 0,
        right: 800,
        width: 800,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => {},
      }),
    });

    try {
      dispose = freshWeb.render(() => <FreshCodeBlock lang="ts" code={lines} />, scroller);
      const codeEl = scroller.querySelector<HTMLElement>("code")!;
      Object.defineProperty(codeEl, "getBoundingClientRect", {
        value: () => ({
          top: -scrollTop,
          bottom: 720 * 20 - scrollTop,
          left: 0,
          right: 800,
          width: 800,
          height: 720 * 20,
          x: 0,
          y: -scrollTop,
          toJSON: () => {},
        }),
      });
      const rowEls = [...codeEl.children] as HTMLElement[];
      rowEls.forEach((el, idx) => {
        Object.defineProperty(el, "getBoundingClientRect", {
          value: () => ({
            top: idx * 20 - scrollTop,
            bottom: (idx + 1) * 20 - scrollTop,
            left: 0,
            right: 800,
            width: 800,
            height: 20,
            x: 0,
            y: idx * 20 - scrollTop,
            toJSON: () => {},
          }),
        });
      });

      expect(rowEls).toHaveLength(720);
      expect(rowEls[0]?.querySelectorAll("span:not([class*='eol'])").length).toBe(0);
      expect(findRowRanges(scroller, buildSearchPattern("row_640")!)).toHaveLength(1);

      const sel = window.getSelection()!;
      const range = document.createRange();
      range.setStart(rowEls[1]!.firstChild!, 6);
      range.setEnd(rowEls[3]!.firstChild!, 11);
      sel.removeAllRanges();
      sel.addRange(range);
      const beforeSelection = sel.toString();
      expect(beforeSelection).toContain("row_2: number = 2;");
      expect(beforeSelection).toContain("const row_4");

      await vi.waitFor(() => expect(pending).toHaveLength(1));
      await pending.shift()!();
      freshSolid.flush();
      await Promise.resolve();

      expect(rowEls[0]?.querySelectorAll("span:not([class*='eol'])").length).toBeGreaterThan(0);
      expect(rowEls[500]?.querySelectorAll("span:not([class*='eol'])").length).toBe(0);
      expect(sel.rangeCount).toBe(1);
      expect(sel.toString()).toBe(beforeSelection);
      expect(findRowRanges(scroller, buildSearchPattern("row_640")!)).toHaveLength(1);

      scrollTop = 500 * 20;
      scroller.dispatchEvent(new Event("scroll"));
      scroller.dispatchEvent(new Event("scroll"));
      expect(rowEls[500]?.querySelectorAll("span:not([class*='eol'])").length).toBe(0);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(rowEls[500]?.querySelectorAll("span:not([class*='eol'])").length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("paints an initially offscreen block when a disclosure collapse above brings it into the scroll viewport at fixed scrollTop", async () => {
    vi.useRealTimers();
    const pending: (() => Promise<void>)[] = [];

    class FakeWorker {
      private listeners = new Map<string, ((event: MessageEvent<unknown>) => void)[]>();
      private handler = createHighlightWorkerHandler((response) => {
        const event = { data: response } as MessageEvent<unknown>;
        for (const fn of this.listeners.get("message") ?? []) fn(event);
      });

      postMessage(data: unknown) {
        pending.push(() => this.handler(data));
      }

      addEventListener(type: string, fn: (event: MessageEvent<unknown>) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }

      terminate() {}
    }

    const observed = new Set<Element>();
    let ioCallback: IntersectionObserverCallback | null = null;
    let ioDisconnected = 0;

    class FakeIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }

      observe(el: Element) {
        observed.add(el);
      }

      unobserve(el: Element) {
        observed.delete(el);
      }

      disconnect() {
        observed.clear();
        ioDisconnected++;
      }
    }

    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.resetModules();
    const freshSolid = await import("solid-js");
    const freshWeb = await import("@solidjs/web");
    const { CodeBlock: FreshCodeBlock } = await import("./CodeBlock");

    const lines = Array.from({ length: 720 }, (_, i) =>
      i % 20 === 19 ? "" : `const step_${i + 1}: number = ${i + 1};`,
    ).join("\n");
    expect(lines.length).toBeGreaterThanOrEqual(WORKER_HIGHLIGHT_MIN_CHARS);

    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    host.append(scroller);

    let blockOffsetTop = 531;
    Object.defineProperty(scroller, "getBoundingClientRect", {
      value: () => ({
        top: 0,
        bottom: 448,
        left: 0,
        right: 800,
        width: 800,
        height: 448,
        x: 0,
        y: 0,
        toJSON: () => {},
      }),
    });

    try {
      dispose = freshWeb.render(() => <FreshCodeBlock lang="ts" code={lines} />, scroller);
      const codeEl = scroller.querySelector<HTMLElement>("code")!;
      Object.defineProperty(codeEl, "getBoundingClientRect", {
        value: () => ({
          top: blockOffsetTop,
          bottom: blockOffsetTop + 720 * 20,
          left: 0,
          right: 800,
          width: 800,
          height: 720 * 20,
          x: 0,
          y: blockOffsetTop,
          toJSON: () => {},
        }),
      });
      const rowEls = [...codeEl.children] as HTMLElement[];
      rowEls.forEach((el, idx) => {
        Object.defineProperty(el, "getBoundingClientRect", {
          value: () => ({
            top: blockOffsetTop + idx * 20,
            bottom: blockOffsetTop + (idx + 1) * 20,
            left: 0,
            right: 800,
            width: 800,
            height: 20,
            x: 0,
            y: blockOffsetTop + idx * 20,
            toJSON: () => {},
          }),
        });
      });

      await vi.waitFor(() => expect(pending).toHaveLength(1));
      await pending.shift()!();
      freshSolid.flush();
      await Promise.resolve();

      expect(rowEls[0]?.querySelectorAll("span:not([class*='eol'])").length).toBe(0);
      expect(observed.has(codeEl)).toBe(true);
      expect(rowEls[19]?.textContent).toBe("\n");
      expect(rowEls[19]?.querySelectorAll("span").length).toBe(0);

      blockOffsetTop = 271;
      ioCallback!(
        [{ isIntersecting: true, target: codeEl } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );

      expect(rowEls[0]?.querySelectorAll("span:not([class*='eol'])").length).toBeGreaterThan(0);
      expect(rowEls[500]?.querySelectorAll("span:not([class*='eol'])").length).toBe(0);

      dispose();
      dispose = () => {};
      expect(ioDisconnected).toBeGreaterThan(0);
      expect(observed.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
