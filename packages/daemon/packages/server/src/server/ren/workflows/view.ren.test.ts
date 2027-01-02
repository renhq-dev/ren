import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { describe, expect, it, vi } from "vitest";
import { sliceSafeHead } from "../utils.js";
import { compact, stripDisplay } from "./view.js";

function referenceCompact(run: WorkflowRun): WorkflowRun {
  const view = structuredClone(run);
  if (view.display && view.result !== undefined) {
    const stripped = stripDisplay(view.result);
    if (stripped === undefined) delete view.result;
    else view.result = stripped;
  }
  const fits = () => Buffer.byteLength(JSON.stringify(view)) < 8192;
  if (fits()) return view;
  if (view.result !== undefined) {
    delete view.result;
    view.resultOmitted = true;
  }
  if (!fits() && view.display) delete view.display.items;
  if (!fits() && view.error) view.error = sliceSafeHead(view.error, 256);
  if (!fits()) view.phases = view.phases.map(({ title, status }) => ({ title, status }));
  if (!fits())
    view.calls = view.calls
      .filter((c) => c.status === "running")
      .concat(view.calls.filter((c) => c.status !== "running").reverse());
  while (!fits() && view.calls.length) view.calls.pop();
  if (!fits()) delete view.display;
  while (!fits() && view.phases.length) view.phases.pop();
  if (!fits()) view.description = sliceSafeHead(view.description, 80);
  return view;
}

function makeCall(
  callIndex: number,
  status: WorkflowRun["calls"][number]["status"],
  label: string,
): WorkflowRun["calls"][number] {
  return {
    id: `call-${callIndex}`,
    callIndex,
    label,
    provider: "claude",
    model: "test",
    status,
    startedAt: "2026-01-01T00:00:00.000Z",
    ...(status === "running" ? {} : { finishedAt: "2026-01-01T00:00:01.000Z" }),
  };
}

function baseRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "run-1",
    originAgentId: "agent-1",
    name: "check",
    description: "Run workflow checks",
    status: "running",
    startedAt: "2026-01-01T00:00:00.000Z",
    totalCalls: 0,
    completedCalls: 0,
    cachedCallCount: 0,
    phases: [],
    calls: [],
    ...overrides,
  };
}

describe("compact workflow view", () => {
  it("matches reference compaction byte-for-byte across all truncation stages", () => {
    const cases: WorkflowRun[] = [
      baseRun({ result: { ok: true } }),
      baseRun({
        display: { summary: "ok" },
        result: { display: { summary: "ok" }, extra: "value" },
      }),
      baseRun({ result: "😀".repeat(3000) }),
      baseRun({
        display: {
          summary: "summary",
          items: Array.from({ length: 24 }, (_, i) => ({
            title: `item-${i}-${"界".repeat(80)}`,
            detail: "d".repeat(200),
          })),
        },
      }),
      baseRun({
        error: "é".repeat(4500),
        phases: [{ title: "phase-1", status: "running", detail: "x".repeat(400) }],
      }),
      baseRun({
        phases: Array.from({ length: 8 }, (_, i) => ({
          title: `phase-${i}`,
          status: "succeeded" as const,
          detail: "detail-".repeat(200),
        })),
      }),
      baseRun({
        calls: Array.from({ length: 120 }, (_, i) =>
          makeCall(i, i % 10 === 0 ? "running" : "succeeded", `call-${i}-${"界".repeat(12)}`),
        ),
      }),
      baseRun({
        display: { summary: "s".repeat(1100) },
        phases: Array.from({ length: 150 }, (_, i) => ({
          title: `phase-${i}-${"😀".repeat(8)}`,
          status: "succeeded" as const,
        })),
        calls: Array.from({ length: 20 }, (_, i) => makeCall(i, "succeeded", `call-${i}`)),
      }),
      baseRun({
        description: "desc-".repeat(2000),
        display: { summary: "s".repeat(1100) },
        phases: Array.from({ length: 200 }, (_, i) => ({
          title: `p-${i}-${"x".repeat(30)}`,
          status: "pending" as const,
        })),
        calls: Array.from({ length: 50 }, (_, i) => makeCall(i, "failed", `c-${i}`)),
      }),
    ];

    for (const run of cases) {
      const actual = compact(run);
      const expected = referenceCompact(run);
      expect(actual).toEqual(expected);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    }
  });

  it("compacts large call and phase lists in linear passes instead of O(N^2)", () => {
    const largeCalls = baseRun({
      calls: Array.from({ length: 2000 }, (_, i) =>
        makeCall(i, i < 3 ? "running" : "succeeded", `worker-${i}-${"a".repeat(60)}`),
      ),
    });
    const spy = vi.spyOn(JSON, "stringify");
    const compactedCalls = compact(largeCalls);
    const callStringifies = spy.mock.calls.length;
    spy.mockRestore();

    expect(Buffer.byteLength(JSON.stringify(compactedCalls))).toBeLessThan(8192);
    expect(compactedCalls.calls.length).toBeGreaterThan(0);
    expect(compactedCalls.calls.length).toBeLessThan(100);
    expect(compactedCalls.calls.slice(0, 3).map((c) => c.callIndex)).toEqual([0, 1, 2]);
    expect(callStringifies).toBeLessThan(compactedCalls.calls.length + 10);

    const largePhases = baseRun({
      phases: Array.from({ length: 2000 }, (_, i) => ({
        title: `phase-${i}-${"b".repeat(40)}`,
        status: "succeeded" as const,
      })),
      calls: [makeCall(0, "succeeded", "c-0")],
    });
    const phaseSpy = vi.spyOn(JSON, "stringify");
    const compactedPhases = compact(largePhases);
    const phaseStringifies = phaseSpy.mock.calls.length;
    phaseSpy.mockRestore();

    expect(Buffer.byteLength(JSON.stringify(compactedPhases))).toBeLessThan(8192);
    expect(compactedPhases.calls).toEqual([]);
    expect(compactedPhases.phases.length).toBeGreaterThan(0);
    expect(compactedPhases.phases.length).toBeLessThan(200);
    expect(phaseStringifies).toBeLessThan(compactedPhases.phases.length + 10);
  });
});
