import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCopyAnnouncement,
  COPY_FEEDBACK_MS,
  COPY_REANNOUNCE_DELAY_MS,
} from "../../lib/copyFeedback";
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
});
