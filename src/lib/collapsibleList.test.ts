import { expect, it } from "vitest";
import {
  effectiveVisibleLimit,
  partitionCollapsibleList,
  shouldCollapseList,
} from "./collapsibleList";

it.each([0, 1, 2, 3])("partitions %i secondary rows and preserves their order", (count) => {
  const secondary = [1, 2, 3].slice(0, count);
  expect(shouldCollapseList(count)).toBe(count >= 2);
  expect(partitionCollapsibleList([0], secondary)).toEqual(
    count < 2
      ? { visible: [0, ...secondary], collapsed: [] }
      : { visible: [0], collapsed: secondary },
  );
  expect(effectiveVisibleLimit(10 + count, 10, false)).toBe(count === 1 ? 11 : 10);
  expect(effectiveVisibleLimit(10 + count, 10, true)).toBe(10);
});
