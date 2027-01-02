import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("./scheduleCron");
  vi.doUnmock("../i18n/runtime");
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

  it("gates getDescribeRepeats until the schedules i18n namespace is loaded in parallel", async () => {
    vi.resetModules();
    const nsGate = Promise.withResolvers<void>();
    let schedulesLoaded = false;
    const requested: string[] = [];

    vi.doMock("../i18n/runtime", () => ({
      ensureI18nNamespaces: async (namespaces: readonly string[]) => {
        requested.push(...namespaces);
        await nsGate.promise;
        schedulesLoaded = true;
      },
      hasI18nNamespaces: (namespaces: readonly string[]) =>
        namespaces.every((ns) => ns === "schedules" && schedulesLoaded),
    }));

    const describeRepeats = () => ({ label: "Every hour" });
    vi.doMock("./scheduleCron", async () => ({ describeRepeats }));

    const lazyCron = await import("./scheduleCronLazy");
    lazyCron.registerDescribeRepeats(describeRepeats);
    expect(lazyCron.getDescribeRepeats()).toBeNull();

    const pending = lazyCron.loadDescribeRepeats();
    await Promise.resolve();
    expect(requested).toEqual(["schedules"]);
    expect(lazyCron.getDescribeRepeats()).toBeNull();

    nsGate.resolve();
    expect(await pending).toBe(describeRepeats);
    expect(lazyCron.getDescribeRepeats()).toBe(describeRepeats);
  });

  it("reactively notifies tracking memos when describeRepeats is registered", async () => {
    vi.resetModules();
    vi.doMock("../i18n/runtime", () => ({
      ensureI18nNamespaces: async () => {},
      hasI18nNamespaces: () => true,
    }));

    const { createMemo, createRoot, flush } = await import("solid-js");
    const lazyCron = await import("./scheduleCronLazy");
    const describeRepeats = () => ({ label: "Every hour" });

    const { current, dispose } = createRoot((dispose) => ({
      current: createMemo(() => lazyCron.getDescribeRepeats()),
      dispose,
    }));

    try {
      expect(current()).toBeNull();
      lazyCron.registerDescribeRepeats(describeRepeats);
      flush();
      expect(current()).toBe(describeRepeats);
    } finally {
      dispose();
    }
  });
});
