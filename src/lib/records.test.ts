import { describe, expect, it } from "vitest";
import { isRecord, asRecord } from "@ren/protocol/ren/records";

describe("isRecord / asRecord", () => {
  it("accepts any non-array object and nothing else", () => {
    for (const value of [{}, { a: 1 }, Object.create(null), new Date(0)]) {
      expect(isRecord(value)).toBe(true);
      expect(asRecord(value)).toBe(value);
    }
    for (const value of [null, undefined, "", "text", 0, 1, false, true, [], [{}], () => ({})]) {
      expect(isRecord(value)).toBe(false);
      expect(asRecord(value)).toBeNull();
    }
  });
});
