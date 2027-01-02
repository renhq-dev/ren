import type { ScheduleCadence } from "./schedules";

type DescribeRepeatsFn = (cadence: ScheduleCadence) => { label: string };

let cached: DescribeRepeatsFn | null = null;
let loading: Promise<DescribeRepeatsFn> | null = null;

export function registerDescribeRepeats(fn: DescribeRepeatsFn): void {
  cached = fn;
}

export function getDescribeRepeats(): DescribeRepeatsFn | null {
  return cached;
}

export function loadDescribeRepeats(): Promise<DescribeRepeatsFn> {
  if (cached) return Promise.resolve(cached);
  loading ??= import("./scheduleCron").then((mod) => {
    cached = mod.describeRepeats;
    return mod.describeRepeats;
  });
  return loading;
}
