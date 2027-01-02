import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { DiffCounts, diffRemovalColWidth } from "./EntityTags";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("DiffCounts", () => {
  it("formats counts with locale grouping by default and respects custom formatters", () => {
    dispose = render(() => <DiffCounts added={2800} removed={1250} />, document.body);
    expect(document.body.textContent).toContain("+2,800");
    expect(document.body.textContent).toContain("−1,250");
    dispose();
    document.body.replaceChildren();

    dispose = render(
      () => <DiffCounts added={2800} removed={0} hideZero aligned format={(n) => `${n}L`} />,
      document.body,
    );
    expect(document.body.textContent).toContain("+2800L");
    expect(document.body.textContent).not.toContain("−");
    expect(document.body.querySelector('[data-aligned="true"]')).toBeTruthy();
    expect(diffRemovalColWidth([0, 7, 128, 2800], (n) => n.toLocaleString("en-US"))).toBe("6.25ch");
    expect(diffRemovalColWidth([0, 0])).toBe("3.2ch");
  });
});
