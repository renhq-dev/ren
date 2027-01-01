import { describe, expect, it, vi } from "vitest";
import {
  buildTaskPlan,
  parseA11yArgs,
  parseConcurrency,
  parseShard,
  runWithConcurrency,
  selectShardTasks,
} from "./check-a11y.mjs";

type PlannedTask = { name: string; weight: number };

describe("check-a11y CLI parsing", () => {
  it("uses bounded default concurrency and parses valid options", () => {
    const defaults = parseA11yArgs([]);
    expect(defaults.built).toBe(false);
    expect(defaults.shard).toBeNull();
    expect(defaults.concurrency).toBe(2);
    expect(defaults.viewports.map((v) => v.name)).toEqual(["desktop", "phone"]);

    const parsed = parseA11yArgs([
      "--",
      "--built",
      "--viewport",
      "desktop",
      "--shard",
      "2/3",
      "--concurrency",
      "1",
      "--json",
      "/tmp/out.json",
    ]);
    expect(parsed.built).toBe(true);
    expect(parsed.shard).toEqual({ index: 2, total: 3 });
    expect(parsed.concurrency).toBe(1);
    expect(parsed.json).toBe("/tmp/out.json");
    expect(parsed.viewports.map((v) => v.name)).toEqual(["desktop"]);
  });

  it("rejects malformed or out-of-range --shard and --concurrency values", () => {
    for (const bad of ["", "0/3", "4/3", "1/0", "abc", "1/2/3", "-1/2"]) {
      expect(() => parseShard(bad), bad).toThrow(/invalid --shard/);
    }
    for (const bad of ["", "0", "-1", "1.5", "abc"]) {
      expect(() => parseConcurrency(bad), bad).toThrow(/invalid --concurrency/);
    }
  });
});

describe("check-a11y sharding", () => {
  it("retains all 108 checks across the viewport and preference sweeps", () => {
    const plan = buildTaskPlan(parseA11yArgs([]).viewports);
    const counts: Record<string, number> = {};
    for (const task of plan) {
      for (const entry of task.entries) {
        const runs = "checks" in entry && entry.checks ? entry.checks.length : 1;
        counts[entry.label] = (counts[entry.label] ?? 0) + runs;
      }
    }
    expect(counts).toEqual({
      desktop: 31,
      phone: 14,
      "desktop:black": 28,
      "desktop:high-contrast": 23,
      "desktop:reduced-transparency": 6,
      "desktop:black-high-contrast-reduced-transparency": 6,
    });
  });

  it.each([2, 3, 4])("partitions every task exactly once across %i balanced shards", (total) => {
    const plan: PlannedTask[] = buildTaskPlan(parseA11yArgs([]).viewports);
    const shards: PlannedTask[][] = Array.from({ length: total }, (_, i) =>
      selectShardTasks(plan, { index: i + 1, total }),
    );
    const seen = shards.flat().map((task) => task.name);
    expect(new Set(seen).size).toBe(plan.length);
    expect(seen.sort()).toEqual(plan.map((task) => task.name).sort());
    const weights = shards.map((tasks) => tasks.reduce((sum, task) => sum + task.weight, 0));
    expect(Math.max(...weights) - Math.min(...weights)).toBeLessThanOrEqual(5);
  });

  it("rejects shard totals larger than the available task count", () => {
    const phoneOnly = buildTaskPlan(parseA11yArgs(["--viewport", "phone"]).viewports);
    expect(phoneOnly).toHaveLength(4);
    expect(() => selectShardTasks(phoneOnly, { index: 1, total: phoneOnly.length + 1 })).toThrow(
      /exceeds available task count/,
    );
  });
});

describe("check-a11y runWithConcurrency", () => {
  it("bounds in-flight tasks and preserves input result order", async ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let active = 0;
    let peak = 0;
    const delays = [30, 5, 25, 10, 15, 5];
    const results = runWithConcurrency(delays, 2, async (delay: number, index: number) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, delay));
      active--;
      return `${index}:${delay}`;
    });
    await vi.runAllTimersAsync();
    expect(peak).toBe(2);
    expect(await results).toEqual(["0:30", "1:5", "2:25", "3:10", "4:15", "5:5"]);
  });

  it("serializes exclusive items while running non-exclusive items concurrently", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let activeTotal = 0;
    let peakTotal = 0;
    let activeExclusive = 0;
    let peakExclusive = 0;
    const items = [
      { id: "p1", exclusive: true, ms: 20 },
      { id: "p2", exclusive: true, ms: 20 },
      { id: "p3", exclusive: true, ms: 10 },
      { id: "s1", exclusive: false, ms: 15 },
      { id: "s2", exclusive: false, ms: 15 },
    ];
    type ScheduledItem = (typeof items)[number];
    const results = runWithConcurrency(
      items,
      2,
      async (item: ScheduledItem) => {
        activeTotal++;
        peakTotal = Math.max(peakTotal, activeTotal);
        if (item.exclusive) {
          activeExclusive++;
          peakExclusive = Math.max(peakExclusive, activeExclusive);
        }
        await new Promise((resolve) => setTimeout(resolve, item.ms));
        activeTotal--;
        if (item.exclusive) activeExclusive--;
        return item.id;
      },
      { isExclusive: (item: ScheduledItem) => item.exclusive },
    );
    await vi.runAllTimersAsync();
    expect(peakTotal).toBe(2);
    expect(peakExclusive).toBe(1);
    expect(await results).toEqual(["p1", "p2", "p3", "s1", "s2"]);
  });
});
