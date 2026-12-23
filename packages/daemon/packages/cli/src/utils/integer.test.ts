import { expect, test } from "vitest";
import { parseSafeInteger } from "./integer.js";

test.each(["", " 2", "+2", "-1", "2runs", "2.5", "3.0", "1e2", "9007199254740992"])(
  "rejects %j",
  (value) => {
    expect(parseSafeInteger(value)).toBeUndefined();
  },
);

test("accepts whole numbers up to the largest safe one", () => {
  expect(parseSafeInteger("0")).toBe(0);
  expect(parseSafeInteger("9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
});
