import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocationFlow, type LocationHost } from "../locations/locationFlow";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { guardAddProject } from "./projectSettings";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";

const added: NewThreadLocation = { kind: "worktree", projectId: "p2", label: "new" };
const settle = () => new Promise((resolve) => setTimeout(resolve));

let dispose = () => {};
afterEach(() => dispose());

function setup() {
  let fail!: (err: Error) => void;
  let finish!: (location: NewThreadLocation) => void;
  const cloneProject = vi.fn<LocationHost["cloneProject"]>(
    () =>
      new Promise((resolve, reject) => {
        fail = reject;
        finish = resolve;
      }),
  );
  const host = {
    addProject: vi.fn(async () => added),
    cloneProject,
    createDirectory: vi.fn(async () => added),
    setWorktreeBaseBranch: vi.fn(async () => {}),
    suggestBranches: vi.fn(async () => []),
    suggestDirectories: vi.fn(async () => []),
    inspectPath: vi.fn(async (path: string) => ({
      path,
      exists: false,
      isDirectory: false,
      isGit: false,
      branch: null,
      repoRoot: null,
    })),
    searchRepositories: vi.fn(async () => []),
  } as LocationHost;
  const out = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [open] = createSignal(true);
    const flow = createLocationFlow({
      host,
      catalog: () => buildNewThreadCatalog([], [], []),
      location: () => null,
      chosenLocation: () => null,
      worktreeOptions: () => null,
      connected: () => true,
      isOpen: open,
      onSelect: () => {},
      onDone: () => {},
    });
    const guard = (reason: "escape" | "close") => {
      const held = guardAddProject(reason, flow);
      flush();
      return held;
    };
    return {
      flow,
      guard,
      fail: (err: Error) => fail(err),
      finish: (l: NewThreadLocation) => finish(l),
    };
  });
  flush();
  return out;
}

describe("guardAddProject", () => {
  it("keeps Settings open on its tab while a clone runs, so a failure and the entered URL stay visible", async () => {
    const { flow, guard, fail } = setup();
    flow.openAdd();
    flush();
    flow.patch({
      source: "github",
      repository: "https://github.com/a/b",
      targetDirectory: "/code",
    });
    flush();
    flow.submit();
    flush();
    expect(flow.busy()).toBe(true);

    expect(guard("close")).toBe(true);
    expect(guard("escape")).toBe(true);
    expect(flow.view().kind).toBe("add");

    fail(new Error("Checkout path already exists: /code/b"));
    await settle();
    expect(flow.busy()).toBe(false);
    expect(flow.view().kind).toBe("add");
    expect(flow.error()).toBe("Checkout path already exists: /code/b");
    expect(flow.form().repository).toBe("https://github.com/a/b");

    expect(guard("close")).toBe(false);
    expect(guard("escape")).toBe(true);
    expect(flow.view().kind).toBe("list");
  });

  it("lets Settings close again once the clone lands", async () => {
    const { flow, guard, finish } = setup();
    flow.openAdd();
    flush();
    flow.patch({ source: "github", repository: "a/b", targetDirectory: "/code" });
    flush();
    flow.submit();
    flush();
    expect(guard("close")).toBe(true);
    finish(added);
    await settle();
    expect(flow.view().kind).toBe("list");
    expect(guard("close")).toBe(false);
  });
});
