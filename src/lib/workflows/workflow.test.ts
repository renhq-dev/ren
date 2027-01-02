import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { expect, it } from "vitest";
import { visibleWorkflowPhases } from "./workflow";

function makeRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "run-1",
    name: "build",
    description: "Build batches",
    originAgentId: "agent-1",
    status: "succeeded",
    startedAt: "2027-01-01T00:00:00.000Z",
    completedCalls: 0,
    totalCalls: 0,
    cachedCallCount: 0,
    phases: [
      { title: "Implement", status: "succeeded" },
      { title: "Review", status: "succeeded" },
      { title: "Fix", status: "pending" },
      { title: "Verify", status: "pending" },
    ],
    calls: [],
    ...overrides,
  };
}

it("preserves executed phases reset to pending on succeeded runs while hiding unreached phases", () => {
  const withFix = makeRun({
    calls: [
      {
        id: "c1",
        callIndex: 0,
        phase: "Implement",
        provider: "codex",
        status: "succeeded",
        startedAt: "2027-01-01T00:00:00.000Z",
      },
      {
        id: "c2",
        callIndex: 1,
        phase: "Review",
        provider: "codex",
        status: "succeeded",
        startedAt: "2027-01-01T00:01:00.000Z",
      },
      {
        id: "c3",
        callIndex: 2,
        phase: "Fix",
        provider: "codex",
        status: "succeeded",
        startedAt: "2027-01-01T00:02:00.000Z",
      },
      {
        id: "c4",
        callIndex: 3,
        phase: "Review",
        provider: "codex",
        status: "succeeded",
        startedAt: "2027-01-01T00:03:00.000Z",
      },
    ],
  });
  expect(visibleWorkflowPhases(withFix)).toEqual([
    { title: "Implement", status: "succeeded" },
    { title: "Review", status: "succeeded" },
    { title: "Fix", status: "succeeded" },
  ]);

  const withoutFix = makeRun({
    calls: [
      {
        id: "c1",
        callIndex: 0,
        phase: "Implement",
        provider: "codex",
        status: "succeeded",
        startedAt: "2027-01-01T00:00:00.000Z",
      },
      {
        id: "c2",
        callIndex: 1,
        phase: "Review",
        provider: "codex",
        status: "succeeded",
        startedAt: "2027-01-01T00:01:00.000Z",
      },
    ],
  });
  expect(visibleWorkflowPhases(withoutFix)).toEqual([
    { title: "Implement", status: "succeeded" },
    { title: "Review", status: "succeeded" },
  ]);

  const active = makeRun({
    status: "running",
    phases: [
      { title: "Implement", status: "running" },
      { title: "Review", status: "pending" },
      { title: "Fix", status: "pending" },
      { title: "Verify", status: "pending" },
    ],
    calls: withFix.calls,
  });
  expect(visibleWorkflowPhases(active)).toEqual(active.phases);
});
