import { isRecord } from "@ren/protocol/ren/records";
import {
  WorkflowBadgeSchema,
  WorkflowDisplaySchema,
  type WorkflowRun,
  type WorkflowBadge,
  type WorkflowDisplay,
} from "@ren/protocol/ren/workflows";
import { sliceSafeHead, stripControlChars } from "../utils.js";

function text(value: unknown, max: number) {
  if (typeof value !== "string") return undefined;
  return sliceSafeHead(stripControlChars(value.replace(/<[^>]*>/g, "")).trim(), max) || undefined;
}

export function badge(value: unknown): WorkflowBadge | undefined {
  if (!isRecord(value)) return undefined;
  return WorkflowBadgeSchema.safeParse({ ...value, label: text(value.label, 80) }).data;
}

export function display(result: unknown): WorkflowDisplay | undefined {
  if (!isRecord(result) || !isRecord(result.display)) return undefined;
  const { verdict, summary, badge: copy, items } = result.display;
  const data = WorkflowDisplaySchema.safeParse({
    verdict: badge(verdict),
    summary: text(summary, 1200),
    badge:
      isRecord(copy) && text(copy.text, 120)
        ? {
            text: text(copy.text, 120),
            copy: text(copy.copy, 512),
            mono: copy.mono === true,
          }
        : undefined,
    items: Array.isArray(items)
      ? items
          .slice(0, 32)
          .filter(isRecord)
          .flatMap((item) => {
            const title = text(item.title, 240);
            return title
              ? [
                  {
                    title,
                    tag: badge(item.tag),
                    titleMono: item.titleMono === true,
                    meta: text(item.meta, 240),
                    detail: text(item.detail, 1200),
                  },
                ]
              : [];
          })
      : undefined,
  }).data;
  return data && (data.verdict || data.summary || data.badge || data.items?.length)
    ? data
    : undefined;
}

export function stripDisplay(result: unknown): unknown {
  if (!isRecord(result) || !("display" in result)) return result;
  const { display: _display, ...rest } = result;
  return Object.keys(rest).length ? rest : undefined;
}

const MAX_COMPACT_BYTES = 8192;

function prefixLengthToFit(items: readonly object[], baseBytes: number, limit: number): number {
  let total = baseBytes;
  let keep = 0;
  for (let i = 0; i < items.length; i++) {
    const itemBytes = Buffer.byteLength(JSON.stringify(items[i])) + (i > 0 ? 1 : 0);
    if (total + itemBytes >= limit) break;
    total += itemBytes;
    keep = i + 1;
  }
  return keep;
}

export function compact(run: WorkflowRun) {
  const view = structuredClone(run);
  if (view.display && view.result !== undefined) {
    const stripped = stripDisplay(view.result);
    if (stripped === undefined) delete view.result;
    else view.result = stripped;
  }
  const fits = () => Buffer.byteLength(JSON.stringify(view)) < MAX_COMPACT_BYTES;
  if (fits()) return view;
  if (view.result !== undefined) {
    delete view.result;
    view.resultOmitted = true;
    if (fits()) return view;
  }
  if (view.display) {
    delete view.display.items;
    if (fits()) return view;
  }
  if (view.error) {
    view.error = sliceSafeHead(view.error, 256);
    if (fits()) return view;
  }
  view.phases = view.phases.map(({ title, status }) => ({ title, status }));
  if (fits()) return view;
  const orderedCalls = view.calls
    .filter((c) => c.status === "running")
    .concat(view.calls.filter((c) => c.status !== "running").reverse());
  view.calls = [];
  const callsBaseBytes = Buffer.byteLength(JSON.stringify(view));
  if (callsBaseBytes < MAX_COMPACT_BYTES) {
    view.calls = orderedCalls.slice(
      0,
      prefixLengthToFit(orderedCalls, callsBaseBytes, MAX_COMPACT_BYTES),
    );
    return view;
  }
  if (view.display !== undefined) {
    delete view.display;
    if (fits()) return view;
  }
  const phases = view.phases;
  view.phases = [];
  const phasesBaseBytes = Buffer.byteLength(JSON.stringify(view));
  if (phasesBaseBytes < MAX_COMPACT_BYTES) {
    view.phases = phases.slice(0, prefixLengthToFit(phases, phasesBaseBytes, MAX_COMPACT_BYTES));
    return view;
  }
  view.description = sliceSafeHead(view.description, 80);
  return view;
}

function cleanFirstLine(value: string, max: number) {
  const first = text(value.split("\n")[0]?.replace(/^Error:\s*/, ""), max);
  if (first && !/^[[{]$/.test(first)) return first;
  return text(value.replace(/\s+/g, " ").replace(/^Error:\s*/, ""), max);
}

function failedCallDetails(
  run: WorkflowRun,
  error: string,
  parallelErrors?: readonly string[],
): string[] {
  const details: string[] = [];
  const seen = new Set<string>();
  const add = (detail: string) => {
    if (seen.has(detail)) return;
    seen.add(detail);
    details.push(detail);
  };
  const failedCalls = run.calls
    .filter((call): call is WorkflowRun["calls"][number] & { error: string } =>
      Boolean(call.status === "failed" && call.error),
    )
    .map((call) => ({
      firstLine: cleanFirstLine(call.error, 200),
      label: call.label || call.phase || call.profileId || call.model || call.provider,
    }));
  if (parallelErrors?.length) {
    for (const raw of parallelErrors) {
      const firstLine = cleanFirstLine(raw, 200);
      if (!firstLine || error.includes(firstLine)) continue;
      const matching = failedCalls.filter((call) => call.firstLine === firstLine);
      if (matching.length) {
        for (const call of matching) {
          add(call.label ? `${call.label}: ${firstLine}` : firstLine);
        }
      } else {
        add(firstLine);
      }
    }
    return details;
  }
  for (const call of failedCalls) {
    if (!call.firstLine) continue;
    if (error.includes(call.firstLine)) return [];
    add(call.label ? `${call.label}: ${call.firstLine}` : call.firstLine);
  }
  return details;
}

export function finish(
  run: WorkflowRun,
  status: Exclude<WorkflowRun["status"], "running">,
  error?: string,
  parallelErrors?: readonly string[],
) {
  run.status = status;
  run.finishedAt = new Date().toISOString();
  for (const call of run.calls)
    if (call.status === "running") {
      call.status = status === "succeeded" ? "stopped" : status;
      call.finishedAt = run.finishedAt;
    }
  if (error) {
    const causes = status === "failed" ? failedCallDetails(run, error, parallelErrors) : [];
    const baseSummary = cleanFirstLine(error, 240);
    run.error = sliceSafeHead(
      causes.length
        ? `${error}\nFailed workers:\n${causes.map((c) => `- ${c}`).join("\n")}`
        : error,
      4096,
    );
    run.errorSummary =
      causes.length && baseSummary
        ? text(`${baseSummary} (${causes.join("; ")})`, 240)
        : baseSummary;
  }
  const executedPhases =
    status === "succeeded"
      ? new Set(
          run.calls.map((call) => call.phase).filter((phase): phase is string => Boolean(phase)),
        )
      : undefined;
  for (const phase of run.phases) {
    if (phase.status === "running") phase.status = status;
    else if (phase.status === "pending" && executedPhases?.has(phase.title))
      phase.status = "succeeded";
  }
  if (status === "interrupted" || status === "failed") {
    run.cachedCallCount = run.calls.filter((c) => c.status === "succeeded").length;
    run.resumeFromCallIndex =
      run.calls.find((c) => c.status !== "succeeded")?.callIndex ?? run.totalCalls;
  }
}
