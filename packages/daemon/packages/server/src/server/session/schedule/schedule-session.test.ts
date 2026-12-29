import { describe, expect, it } from "vitest";
import pino from "pino";
import { ScheduleSession } from "./schedule-session.js";
import { createStub } from "../../test-utils/class-mocks.js";
import { findByType } from "../../test-utils/session-stubs.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type { ScheduleService } from "../../schedule/service.js";

function makeSession(schedule: { [K in keyof ScheduleService]?: unknown }) {
  const emitted: SessionOutboundMessage[] = [];
  const session = new ScheduleSession({
    host: { emit: (message) => emitted.push(message) },
    scheduleService: createStub<ScheduleService>(schedule),
    logger: pino({ level: "silent" }),
    flushLiveHeartbeats: async () => {},
  });
  return { session, emitted };
}

describe("ScheduleSession", () => {
  it("schedule/create returns a summary with the runs stripped", async () => {
    const stored = {
      id: "s1",
      name: null,
      prompt: "p",
      cadence: { type: "every" as const, everyMs: 1000 },
      target: { type: "agent" as const, agentId: "a" },
      status: "active" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [
        {
          id: "run-1",
          scheduledFor: "2026-01-01T00:00:00.000Z",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: null,
          status: "running" as const,
          agentId: null,
          output: null,
          error: null,
        },
      ],
    };
    const { session, emitted } = makeSession({ create: async () => stored });

    await session.handleScheduleCreateRequest({
      type: "schedule/create",
      requestId: "sc1",
      prompt: "p",
      cadence: { type: "every", everyMs: 1000 },
      target: { type: "agent", agentId: "a" },
    });

    const response = findByType(emitted, "schedule/create/response");
    expect(response?.payload.schedule).toBeDefined();
    expect(response?.payload.schedule).not.toHaveProperty("runs");
    expect(response?.payload.schedule.id).toBe("s1");
  });

  it("schedule/list includes each schedule's runs", async () => {
    const runs = [
      {
        id: "run-1",
        scheduledFor: "2026-01-01T00:00:00.000Z",
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: "2026-01-01T00:01:00.000Z",
        status: "succeeded" as const,
        agentId: null,
        output: "done",
        error: null,
      },
    ];
    const { session, emitted } = makeSession({ list: async () => [{ id: "s1", runs }] });

    await session.handleScheduleListRequest({ type: "schedule/list", requestId: "sl1" });

    expect(findByType(emitted, "schedule/list/response")?.payload.schedules[0]?.runs).toEqual(runs);
  });

  it("schedule/list bounds each schedule to its most recent runs", async () => {
    const history = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `run-${index}`, output: "done" }));
    const { session, emitted } = makeSession({
      list: async () => [
        { id: "long", runs: history(500) },
        { id: "short", runs: history(25) },
      ],
    });

    await session.handleScheduleListRequest({ type: "schedule/list", requestId: "sl2" });

    const [long, short] = findByType(emitted, "schedule/list/response")?.payload.schedules ?? [];
    expect(long?.runs.map((run) => run.id)).toEqual(
      Array.from({ length: 25 }, (_, index) => `run-${475 + index}`),
    );
    expect(long?.hasEarlierRuns).toBe(true);
    expect(short?.runs).toHaveLength(25);
    expect(short?.hasEarlierRuns).toBe(false);
  });

  it("schedule/run-once returns the started run's id", async () => {
    const { session, emitted } = makeSession({
      runOnce: async () => ({ schedule: { id: "s1", runs: [] }, runId: "run-1" }),
    });

    await session.handleScheduleRunOnceRequest({
      type: "schedule/run-once",
      requestId: "sr1",
      scheduleId: "s1",
    });

    expect(findByType(emitted, "schedule/run-once/response")?.payload).toMatchObject({
      runId: "run-1",
      error: null,
    });
  });
});
