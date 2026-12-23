import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { findRowRanges } from "../../lib/timeline/searchHighlight";
import { buildSearchPattern } from "../../lib/timeline/timelineSearch";
import { TimelineNotice } from "./TimelineMarkers";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("TimelineNotice in thread search", () => {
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
});
