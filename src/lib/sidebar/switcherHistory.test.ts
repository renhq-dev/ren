import { describe, expect, it } from "vitest";
import {
  describeHistoryOption,
  pickActiveOption,
  stepHistoryView,
  type HistoryView,
} from "./switcherHistory";
import { moveActiveOption, switcherKeyAction } from "./switcherNav";

describe("stepHistoryView", () => {
  const hidden: HistoryView = { tab: null, query: "" };

  it("searches only the tab that was picked", () => {
    expect(stepHistoryView(hidden, { tab: "sessions", query: "" })).toEqual({
      invalidate: false,
      search: "now",
    });
    expect(stepHistoryView(hidden, { tab: null, query: "ren" })).toBeNull();
  });

  it("debounces typing on the same tab and drops the old results", () => {
    expect(
      stepHistoryView({ tab: "archived", query: "re" }, { tab: "archived", query: "ren" }),
    ).toEqual({ invalidate: true, search: "later" });
    expect(
      stepHistoryView({ tab: "archived", query: "ren" }, { tab: "archived", query: "ren " }),
    ).toBeNull();
  });

  it("resets the selection when coming back through Active", () => {
    const left: HistoryView = { tab: null, query: "ren" };
    expect(stepHistoryView(left, { tab: "sessions", query: "ren" })).toEqual({
      invalidate: false,
      search: "now",
    });
    expect(stepHistoryView({ tab: null, query: "re" }, { tab: "sessions", query: "ren" })).toEqual({
      invalidate: true,
      search: "now",
    });
  });
});

it("distinguishes switcher moves and activation from modified shortcuts", () => {
  const plain = { ctrlKey: false, shiftKey: false, metaKey: false, altKey: false };
  expect(switcherKeyAction({ ...plain, key: "PageUp" })).toBe(-8);
  expect(switcherKeyAction({ ...plain, key: "P", ctrlKey: true })).toBe(-1);
  expect(switcherKeyAction({ ...plain, key: "Enter", altKey: true })).toBe("peek");
  expect(switcherKeyAction({ ...plain, key: "Enter", metaKey: true })).toBeNull();
  expect(switcherKeyAction({ ...plain, key: "n", ctrlKey: true, altKey: true })).toBeNull();
});

describe("active history option", () => {
  const options = [
    { key: "a", live: false },
    { key: "b", live: true },
    { key: "c", live: true },
  ];
  const isLive = (option: { live: boolean }) => option.live;

  it("never picks a row held over from an older query", () => {
    expect(pickActiveOption(options, "a", isLive)?.key).toBe("b");
    expect(pickActiveOption(options, "c", isLive)?.key).toBe("c");
    expect(pickActiveOption(options.slice(0, 1), "a", isLive)).toBeUndefined();
  });

  it("moves only between live rows and wraps", () => {
    const [, b, c] = options;
    expect(moveActiveOption(options, b, 1, isLive)?.key).toBe("c");
    expect(moveActiveOption(options, c, 1, isLive)?.key).toBe("b");
    expect(moveActiveOption(options, b, -1, isLive)?.key).toBe("c");
    expect(moveActiveOption(options, undefined, -1, isLive)?.key).toBe("c");
    expect(moveActiveOption(options.slice(0, 1), undefined, 1, isLive)).toBeUndefined();
  });
});

describe("describeHistoryOption", () => {
  it("names the action and keeps the details and reason in the description", () => {
    expect(
      describeHistoryOption(
        {
          action: "Resume",
          title: "Login fix",
          details: ["ren / main", null],
          unavailableReason: "Its harness is no longer installed",
        },
        "2h ago",
      ),
    ).toEqual({
      label: "Resume Login fix",
      description: "ren / main, 2h ago, Its harness is no longer installed",
    });

    expect(
      describeHistoryOption(
        {
          action: "Resume",
          title: "Billing audit",
          accountTag: "Work",
          details: ["ren / main"],
          unavailableReason: null,
          error: "Branch is checked out elsewhere",
        },
        "5m ago",
      ),
    ).toEqual({
      label: "Resume Billing audit",
      description: "Work, ren / main, 5m ago, Branch is checked out elsewhere",
    });
  });
});
