import { ensureI18nNamespaces, hasI18nNamespaces } from "../i18n/runtime";
import type { ScheduleCadence } from "./scheduleModel";

type DescribeRepeatsFn = (cadence: ScheduleCadence) => { label: string };

let cached: DescribeRepeatsFn | null = null;
let loading: Promise<DescribeRepeatsFn> | null = null;

export function registerDescribeRepeats(fn: DescribeRepeatsFn): void {
  cached = fn;
}

export function getDescribeRepeats(): DescribeRepeatsFn | null {
  return cached && hasI18nNamespaces(["schedules"]) ? cached : null;
}

export function loadDescribeRepeats(): Promise<DescribeRepeatsFn> {
  if (cached && hasI18nNamespaces(["schedules"])) return Promise.resolve(cached);
  loading ??= Promise.all([import("./scheduleCron"), ensureI18nNamespaces(["schedules"])]).then(
    ([mod]) => {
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
