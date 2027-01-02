import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("./scheduleCron");
  vi.resetModules();
});

describe("scheduleCronLazy", () => {
  it("clears the in-flight promise after rejection so a later call retries", async () => {
    vi.resetModules();
    let attempts = 0;
    vi.doMock("./scheduleCron", async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("chunk failed");
      return {
        describeRepeats: () => ({ label: "Every hour" }),
      };
    });

    const lazyCron = await import("./scheduleCronLazy");
    expect(lazyCron.getDescribeRepeats()).toBeNull();
    await expect(lazyCron.loadDescribeRepeats()).rejects.toThrow(/chunk failed|mocking a module/i);
    expect(attempts).toBe(1);
    expect(lazyCron.getDescribeRepeats()).toBeNull();

    const describeRepeats = await lazyCron.loadDescribeRepeats();
    expect(attempts).toBe(2);
    expect(describeRepeats({ type: "every", everyMs: 3_600_000 }).label).toBe("Every hour");
    expect(lazyCron.getDescribeRepeats()).toBe(describeRepeats);
  });
});
