import type { UsageReport } from "@ren/protocol/messages";

type AvailableReport = Extract<UsageReport, { status: "available" }>;
type Window = AvailableReport["windows"][number];

const MIN_ELAPSED_MS = 60_000;
const MIN_ELAPSED_SHARE = 0.1;
const MIN_EARLY_USED_PCT = 20;
const MIN_USED_PCT = 5;

/**
 * When the window runs out if use continues at its average pace so far: null when it lasts until
 * the reset, undefined when the pace cannot be projected yet.
 */
function projectRunsOutAt(window: Window, readAtMs: number): string | null | undefined {
  const { usedPct, durationSeconds, resetsAt } = window;
  if (usedPct == null || usedPct < MIN_USED_PCT || usedPct >= 100 || !durationSeconds || !resetsAt) return undefined;
  const resetsAtMs = Date.parse(resetsAt);
  const durationMs = durationSeconds * 1000;
  const elapsedMs = durationMs - (resetsAtMs - readAtMs);
  if (!Number.isFinite(elapsedMs) || resetsAtMs <= readAtMs || elapsedMs < MIN_ELAPSED_MS) return undefined;
  if (elapsedMs < durationMs * MIN_ELAPSED_SHARE && usedPct < MIN_EARLY_USED_PCT) return undefined;
  const runsOutAtMs = readAtMs + ((100 - usedPct) / usedPct) * elapsedMs;
  return runsOutAtMs < resetsAtMs ? new Date(runsOutAtMs).toISOString() : null;
}

/** Fills `runsOutAt` on the windows whose source does not report one itself. */
export function withRunOutProjections(report: AvailableReport, fetchedAtMs: number): AvailableReport {
  const observedAtMs = report.observedAt ? Date.parse(report.observedAt) : Number.NaN;
  const readAtMs = Number.isNaN(observedAtMs) ? fetchedAtMs : observedAtMs;
  return {
    ...report,
    windows: report.windows.map((window) => {
      if (window.runsOutAt !== undefined) return window;
      const runsOutAt = projectRunsOutAt(window, readAtMs);
      return runsOutAt === undefined ? window : { ...window, runsOutAt };
    }),
  };
}

/**
 * The run-out fields of a window after a live reading replaced its usage: projected again, or kept
 * from before while the same window is still open and its pace cannot be projected.
 */
export function runOutAfterReading(
  previous: Window,
  next: Window,
  readAtMs: number,
): Pick<Window, "runsOutAt" | "shortfallPct"> {
  const runsOutAt = projectRunsOutAt(next, readAtMs);
  if (runsOutAt !== undefined) return { runsOutAt };
  const resetsAtMs = Date.parse(next.resetsAt ?? "");
  const sameWindow = resetsAtMs > readAtMs && resetsAtMs === Date.parse(previous.resetsAt ?? "");
  if (!sameWindow || previous.runsOutAt === undefined) return {};
  return {
    runsOutAt: previous.runsOutAt,
    ...(previous.shortfallPct === undefined ? {} : { shortfallPct: previous.shortfallPct }),
  };
}
