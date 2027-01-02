import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { findRowRanges } from "../../lib/timeline/searchHighlight";
import { buildSearchPattern } from "../../lib/timeline/timelineSearch";
import type { NoticeLevel } from "../../lib/timeline/timeline";
import { TimelineNotice } from "./TimelineMarkers";
import { TimelineRow } from "./TimelineRow";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("TimelineNotice", () => {
  it("finds a failed turn by its lead, code, and detail", () => {
    dispose = render(
      () => (
        <TimelineNotice
          itemKey="failure"
          level="error"
          text="Sandbox"
          code="rate_limit"
          detail="HTTP 429 from the provider. Try again in a minute."
        />
      ),
      document.body,
    );
    const count = (query: string) =>
      findRowRanges(document.body, buildSearchPattern(query)!).length;
    expect(count("Sandbox")).toBe(1);
    expect(count("rate_limit")).toBe(1);
    expect(count("HTTP 429")).toBe(1);
  });

  it("renders error notices as danger EditorialCompactCards with code badge and neutral diagnostic", () => {
    dispose = render(
      () => (
        <TimelineNotice
          itemKey="rate-limit-1"
          level="error"
          text="You've hit your individual spend limit · run /usage-credits to ask your admin for a higher limit · your 5-hour limit resets 10pm (Asia/Tokyo)"
          code="rate_limit"
          detail="Warning: claude.ai MCP servers blocked by enterprise policy: claude.ai Gmail"
        />
      ),
      document.body,
    );

    const card = document.body.querySelector<HTMLElement>('section[data-tone="danger"]');
    expect(card).not.toBeNull();
    expect(card?.querySelector("h3")?.textContent).toBe("Rate limit reached");
    expect(card?.querySelector("code")?.textContent).toBe("rate_limit");
    expect(card?.querySelector("p")?.textContent).toBe(
      "You've hit your individual spend limit · your 5-hour limit resets 10pm (Asia/Tokyo)",
    );
    expect(card?.textContent).not.toContain("/usage-credits");

    const diagnostic = card?.querySelector<HTMLElement>('div[data-selectable="true"]');
    expect(diagnostic?.textContent).toContain("Warning: claude.ai MCP servers blocked");
    expect(diagnostic?.className).not.toContain("diagnosticDanger");

    const count = (query: string) =>
      findRowRanges(document.body, buildSearchPattern(query)!).length;
    expect(count("Rate limit reached")).toBe(1);
    expect(count("rate_limit")).toBe(1);
    expect(count("individual spend limit")).toBe(1);
    expect(count("enterprise policy")).toBe(1);
  });

  it("preserves selectability, search text, and icon semantics across level transitions", () => {
    const [level, setLevel] = createSignal<NoticeLevel | undefined>(undefined);
    dispose = render(
      () => <TimelineNotice itemKey="notice-1" level={level()} text="Stop hook problem" />,
      document.body,
    );

    const root = document.body.querySelector<HTMLElement>('[data-timeline-key="notice-1"]');
    expect(root).not.toBeNull();
    expect(root?.getAttribute("data-selectable")).toBe("true");
    expect(findRowRanges(document.body, buildSearchPattern("Stop hook")!).length).toBe(1);
    expect(root?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Notice");
    expect(root?.querySelector("[data-callout]")?.getAttribute("role")).toBeNull();
    expect(root?.querySelector('section[data-tone="danger"]')).toBeNull();

    setLevel("warning");
    flushSync();
    expect(document.body.querySelector('[data-timeline-key="notice-1"]')).toBe(root);
    expect(root?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Warning");
    expect(root?.querySelector("[data-callout]")?.getAttribute("role")).toBeNull();
    expect(root?.querySelector('section[data-tone="danger"]')).toBeNull();

    setLevel("error");
    flushSync();
    expect(document.body.querySelector('[data-timeline-key="notice-1"]')).toBe(root);
    expect(root?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Error");
    expect(root?.querySelector('section[data-tone="danger"]')).toBeNull();
    const errorCallout = root?.querySelector("[data-callout]");
    expect(errorCallout?.getAttribute("role")).toBe("alert");
    expect(errorCallout?.textContent).toContain("Stop hook problem");
    expect(findRowRanges(document.body, buildSearchPattern("Stop hook")!).length).toBe(1);
  });

  it("renders plain one-line error notifications as compact danger Callouts and wires active search matches", () => {
    dispose = render(
      () => (
        <>
          <TimelineRow
            item={{
              key: "note-err",
              type: "notification",
              level: "error",
              text: "The harness exited with code 1.",
            }}
            searchActive
          />
          <TimelineRow
            item={{
              key: "err-box",
              type: "error",
              text: "Command exited with code 1: missing binary in PATH",
            }}
            searchActive
          />
        </>
      ),
      document.body,
    );

    const noticeRoot = document.body.querySelector<HTMLElement>('[data-timeline-key="note-err"]')!;
    expect(noticeRoot.dataset.searchMatch).toBe("active");
    const callout = noticeRoot.querySelector("[data-callout]");
    expect(callout?.getAttribute("role")).toBe("alert");
    expect(callout?.textContent).toContain("The harness exited with code 1.");
    expect(noticeRoot.querySelector('section[data-tone="danger"]')).toBeNull();
    expect(noticeRoot.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Error");

    const errorRoot = document.body.querySelector<HTMLElement>('[data-timeline-key="err-box"]')!;
    expect(errorRoot.dataset.searchMatch).toBe("active");
    expect(errorRoot.querySelector('section[data-tone="danger"]')).not.toBeNull();
  });

  it("renders raw ErrorBox rows as editorial error cards without duplicating single-line text", () => {
    dispose = render(
      () => (
        <TimelineRow
          item={{
            key: "err-1",
            type: "error",
            text: "Command exited with code 1: missing binary in PATH",
          }}
        />
      ),
      document.body,
    );

    const root = document.body.querySelector<HTMLElement>('[data-timeline-key="err-1"]');
    expect(root?.querySelector('section[data-tone="danger"]')).not.toBeNull();
    expect(root?.querySelector("h3")?.textContent).toBe("Turn failed");
    expect(root?.querySelector("p")?.textContent).toBe(
      "Command exited with code 1: missing binary in PATH",
    );
    expect(root?.querySelector('div[data-selectable="true"]')).toBeNull();
    expect(findRowRanges(document.body, buildSearchPattern("missing binary")!).length).toBe(1);
  });
});
