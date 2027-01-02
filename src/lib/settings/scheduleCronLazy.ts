import { createRoot, createSignal, untrack } from "solid-js";
import { ensureI18nNamespaces, hasI18nNamespaces } from "../i18n/runtime";
import type { ScheduleCadence } from "./scheduleModel";

type DescribeRepeatsFn = (cadence: ScheduleCadence) => { label: string };

let cached: DescribeRepeatsFn | null = null;
let loading: Promise<DescribeRepeatsFn> | null = null;
const [revision, setRevision] = createRoot(() => createSignal(0));

export function registerDescribeRepeats(fn: DescribeRepeatsFn): void {
  cached = fn;
  setRevision((n) => n + 1);
}

export function getDescribeRepeats(): DescribeRepeatsFn | null {
  revision();
  return cached && hasI18nNamespaces(["schedules"]) ? cached : null;
}

export function loadDescribeRepeats(): Promise<DescribeRepeatsFn> {
  if (cached && untrack(() => hasI18nNamespaces(["schedules"]))) return Promise.resolve(cached);
  loading ??= Promise.all([import("./scheduleCron"), ensureI18nNamespaces(["schedules"])]).then(
    ([mod]) => {
      registerDescribeRepeats(mod.describeRepeats);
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
