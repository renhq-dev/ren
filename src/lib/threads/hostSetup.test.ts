import { describe, expect, it } from "vitest";
import type { RemoteAccessStatus } from "../platform/remoteAccess";
import { hostSetupFinished, hostSetupSteps } from "./hostSetup";

const access = {
  state: "ready",
  canManage: true,
  serverMode: "terminal",
  serviceInstalled: false,
  serviceCommand: "ren service install",
} as RemoteAccessStatus;
const read = (input: Partial<Parameters<typeof hostSetupSteps>[0]>) =>
  hostSetupSteps({ needsProject: false, access, dictationOff: true, ...input }).map(
    ({ id, done }) => `${done ? "✓" : "○"} ${id}`,
  );

describe("hostSetupSteps", () => {
  it("asks for a project before anything optional", () => {
    expect(read({ needsProject: true })).toEqual(["✓ harness", "○ project"]);
  });

  it("keeps finished steps in the list", () => {
    expect(read({})).toEqual([
      "✓ harness",
      "✓ project",
      "○ remote-access",
      "○ service",
      "○ dictation",
    ]);
    expect(read({ access: { ...access, state: "active", serverMode: "service" } })).toEqual([
      "✓ harness",
      "✓ project",
      "✓ remote-access",
      "✓ service",
      "○ dictation",
    ]);
    expect(read({ access: { ...access, serviceInstalled: true, serviceCommand: null } })).toContain(
      "✓ service",
    );
  });

  it("leaves out what doesn't apply to this host or can't be read", () => {
    expect(read({ access: { ...access, serviceCommand: null } })).not.toContain("○ service");
    expect(read({ access: { ...access, canManage: false } })).toEqual(["✓ harness", "✓ project"]);
    expect(read({ access: null })).toEqual(["✓ harness", "✓ project", "○ dictation"]);
    expect(read({ access: null, dictationOff: null })).toEqual(["✓ harness", "✓ project"]);
  });

  it("finishes only once every step is done", () => {
    const steps = (dictationOff: boolean) =>
      hostSetupSteps({
        needsProject: false,
        access: { ...access, state: "active", serverMode: "service" },
        dictationOff,
      });
    expect([hostSetupFinished(steps(true)), hostSetupFinished(steps(false))]).toEqual([
      false,
      true,
    ]);
  });
});
