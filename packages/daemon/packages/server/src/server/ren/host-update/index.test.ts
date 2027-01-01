import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { HOST_UPDATE_FENCE } from "@ren/protocol/ren/host-update";
import { writeTerminalWorkerRecord } from "../../../terminal/terminal-worker-record.js";
import { admissionGuard, snapshot } from "./index.js";

it("counts only terminals the target cannot adopt or drain and expires abandoned fences", async () => {
  const home = await mkdtemp(join(tmpdir(), "ren-update-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  writeTerminalWorkerRecord(home, {
    recordId: "worker",
    pid: 12345,
    bootId: null,
    createdAt: new Date().toISOString(),
    protocolVersion: 8,
    renProtocolVersion: 1,
    renVersion: "1",
    socketPath: "unused",
    secret: "unused",
    terminals: [{ id: "term", pid: 12346, startedAt: null }],
  });
  const host = {
    home,
    agents: () => ({
      listAgents: () => [],
      hasInFlightRun: () => false,
      runningProviderSubagentCount: () => 0,
    }),
    schedules: () => 0,
  };
  const read = (protocolVersion: number, renProtocolVersion = 1) =>
    snapshot(
      host,
      () => 0,
      () => 0,
      { protocolVersion, renProtocolVersion },
    );
  expect((await read(8)).blocking).toBe(false);
  expect((await read(9)).blocking).toBe(false);
  expect(await read(10)).toMatchObject({ incompatibleTerminals: 1, blocking: true });
  expect((await read(8, 3)).incompatibleTerminals).toBe(1);
  const file = join(home, HOST_UPDATE_FENCE);
  await writeFile(file, "");
  await utimes(file, 1, 1);
  expect(admissionGuard(home)).not.toThrow();
});

it("counts active threads once, pending approvals, provider children and executing schedules", async () => {
  const home = await mkdtemp(join(tmpdir(), "ren-counts-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const agent = (id: string, lifecycle: string, size: number) => ({
    id,
    lifecycle,
    pendingTurnClaim: null,
    pendingPermissions: { size },
  });
  const agents = () => ({
    listAgents: () => [
      agent("running", "running", 1),
      agent("prompt", "idle", 1),
      agent("starting", "initializing", 0),
      agent("parent", "idle", 0),
      agent("closed", "closed", 0),
    ],
    hasInFlightRun: (id: string) => id === "running",
    runningProviderSubagentCount: (id: string) => (id === "parent" ? 2 : 0),
  });
  expect(
    await snapshot(
      { home, agents, schedules: () => 1 },
      () => 0,
      () => 0,
    ),
  ).toMatchObject({
    activeAgents: 5,
    activeSchedules: 1,
    blocking: true,
  });
});
