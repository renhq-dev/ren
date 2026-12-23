import type { RenProject } from "@ren/client";
import { describe, expect, it } from "vitest";
import { harnessesMissing, needsProjectCue } from "./firstRun";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { composerPlaceholder } from "../composer/prompts";

const project = {
  projectId: "prj_1",
  projectDisplayName: "toolkit",
  projectRootPath: "/Users/h/toolkit",
  projectKind: "git",
} as RenProject;

describe("harnessesMissing", () => {
  const missing = { connState: "connected" as const, catalogLoaded: true, harnessCount: 0 };

  it("blocks only once connected and the catalog has settled with no harness", () => {
    expect(harnessesMissing(missing)).toBe(true);
    expect(harnessesMissing({ ...missing, harnessCount: 1 })).toBe(false);
  });

  it("never blocks while booting, loading, or reconnecting", () => {
    expect(harnessesMissing({ ...missing, catalogLoaded: false })).toBe(false);
    for (const connState of ["connecting", "reconnecting", "error"] as const) {
      expect(harnessesMissing({ ...missing, connState })).toBe(false);
    }
  });

  it("asks for a harness in the composer only when none is available, and answers prompts first", () => {
    const question = { kind: "question" } as Parameters<typeof composerPlaceholder>[0];
    expect(composerPlaceholder(undefined, true)).not.toBe(composerPlaceholder(undefined, false));
    expect(composerPlaceholder(question, true)).toBe(composerPlaceholder(question, false));
  });
});

describe("project cue", () => {
  it("cues Add project only while the host has no project", () => {
    expect(needsProjectCue(buildNewThreadCatalog([], [], []))).toBe(true);
    expect(needsProjectCue(buildNewThreadCatalog([project], [], []))).toBe(false);
  });
});
