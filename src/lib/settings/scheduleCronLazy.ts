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
  loading ??= import("./scheduleCron").then(
    (mod) => {
      cached = mod.describeRepeats;
      loading = null;
      return mod.describeRepeats;
    },
    (err: unknown) => {
      loading = null;
      throw err;
    },
  );
  return loading;
}
