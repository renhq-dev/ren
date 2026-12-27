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
  it("partitions the full task plan cleanly into 3 balanced shards summing to 108 runs", () => {
    const plan: PlannedTask[] = buildTaskPlan(parseA11yArgs([]).viewports);
    expect(plan.reduce((sum, task) => sum + task.weight, 0)).toBe(108);

    const shards: PlannedTask[][] = [1, 2, 3].map((index) =>
      selectShardTasks(plan, { index, total: 3 }),
    );
    const seen = shards.flatMap((tasks) => tasks.map((task) => task.name));
    expect(new Set(seen).size).toBe(plan.length);
    const cmp = (a: string, b: string) => a.localeCompare(b);
    expect([...seen].sort(cmp)).toEqual(plan.map((task) => task.name).sort(cmp));

    const weights = shards.map((tasks) => tasks.reduce((sum, task) => sum + task.weight, 0));
    expect(weights.reduce((a, b) => a + b, 0)).toBe(108);
    expect(Math.max(...weights) - Math.min(...weights)).toBeLessThanOrEqual(5);
  });

  it("rejects shard totals larger than the available task count", () => {
    const phoneOnly = buildTaskPlan(parseA11yArgs(["--viewport", "phone"]).viewports);
    expect(phoneOnly).toHaveLength(1);
    expect(() => selectShardTasks(phoneOnly, { index: 2, total: 2 })).toThrow(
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
});
