import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { findRowRanges } from "../../lib/timeline/searchHighlight";
import { buildSearchPattern } from "../../lib/timeline/timelineSearch";
import type { NoticeLevel } from "../../lib/timeline/timeline";
import { TimelineNotice } from "./TimelineMarkers";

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

    setLevel("warning");
    expect(document.body.querySelector('[data-timeline-key="notice-1"]')).toBe(root);
    expect(root?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Warning");

    setLevel("error");
    expect(document.body.querySelector('[data-timeline-key="notice-1"]')).toBe(root);
    expect(root?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Error");
  });
});
