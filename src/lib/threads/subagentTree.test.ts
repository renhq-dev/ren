import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import type { SidebarNode } from "../sidebar/sidebar";
import { buildSubagentTree, findAdjacentSubagentTarget, resolveRootThreadId } from "./subagentTree";

function makeNode(
  id: string,
  title: string,
  opts: {
    parentId?: string | null;
    ownStatus?: SidebarNode["ownStatus"];
    createdAt?: string;
    children?: SidebarNode[];
  } = {},
): SidebarNode {
  const createdAt = opts.createdAt ?? "2026-12-25T00:00:00.000Z";
  return {
    thread: {
      id,
      title,
      status: "idle",
      provider: "claude",
      createdAt,
      updatedAt: createdAt,
    } as unknown as RenAgent,
    location: null,
    parentId: opts.parentId ?? null,
    contextLabel: null,
    ownStatus: opts.ownStatus ?? "idle",
    effectiveStatus: opts.ownStatus ?? "idle",
    latestActivityAt: createdAt,
    children: opts.children ?? [],
  };
}

function makeHarness(
  id: string,
  title: string,
  status: HarnessSubagentInfo["status"],
): HarnessSubagentInfo {
  return {
    id,
    title,
    subtitle: null,
    status,
    cwd: null,
    provider: "claude",
    model: null,
    createdAt: "2026-12-25T01:00:00.000Z",
  };
}

function makeTreeMap() {
  const retry = makeNode("retry", "retry-spec", {
    parentId: "tests",
    ownStatus: "working",
    createdAt: "2026-12-25T00:03:00.000Z",
  });
  const tests = makeNode("tests", "oauth-tests", {
    parentId: "fix",
    ownStatus: "working",
    createdAt: "2026-12-25T00:02:00.000Z",
    children: [retry],
  });
  const fix = makeNode("fix", "fix-auth", {
    parentId: "root",
    ownStatus: "needs_input",
    createdAt: "2026-12-25T00:01:00.000Z",
    children: [tests],
  });
  const root = makeNode("root", "auth-overhaul", {
    ownStatus: "idle",
    children: [fix],
  });
  const map = new Map<string, SidebarNode>([
    ["root", root],
    ["fix", fix],
    ["tests", tests],
    ["retry", retry],
  ]);
  return { root, fix, tests, retry, map };
}

describe("subagentTree", () => {
  it("resolves root thread ID across nested subagents", () => {
    const { map } = makeTreeMap();
    expect(resolveRootThreadId(map, "retry")).toBe("root");
    expect(resolveRootThreadId(map, "tests")).toBe("root");
    expect(resolveRootThreadId(map, "root")).toBe("root");
  });

  it("builds a full Subagent tree separating running and completed harness subagents", () => {
    const { map } = makeTreeMap();
    const tree = buildSubagentTree({
      nodeById: map,
      threadId: "tests",
      harnessForThread: (id) =>
        id === "root"
          ? [makeHarness("h1", "explore", "completed"), makeHarness("h2", "live-scan", "running")]
          : [],
    });

    expect(tree.hasTree).toBe(true);
    expect(tree.rootId).toBe("root");
    expect(tree.needsInput).toBe(true);
    expect(tree.activeCount).toBe(4);
    expect(tree.activeEntries.map((entry) => entry.key)).toEqual([
      "thread:root",
      "harness:root:h2",
      "thread:fix",
      "thread:tests",
      "thread:retry",
    ]);
    expect(tree.completedHarness.map((entry) => entry.key)).toEqual(["harness:root:h1"]);
  });

  it("steps cleanly through daemon and running harness entries in Subagent tree order", () => {
    const { map } = makeTreeMap();
    const harnessFor = (id: string) =>
      id === "root"
        ? [makeHarness("h-done", "done", "completed"), makeHarness("h-live", "live", "running")]
        : [];
    expect(findAdjacentSubagentTarget(map, "root", null, harnessFor, "next")).toEqual({
      kind: "harness",
      parentThreadId: "root",
      subagentId: "h-live",
    });
    expect(
      findAdjacentSubagentTarget(
        map,
        "root",
        { parentThreadId: "root", subagentId: "h-live" },
        harnessFor,
        "next",
      ),
    ).toEqual({ kind: "thread", threadId: "fix" });
    expect(
      findAdjacentSubagentTarget(
        map,
        "root",
        { parentThreadId: "root", subagentId: "h-live" },
        harnessFor,
        "previous",
      ),
    ).toEqual({ kind: "thread", threadId: "root" });
    expect(findAdjacentSubagentTarget(map, "fix", null, harnessFor, "previous")).toEqual({
      kind: "harness",
      parentThreadId: "root",
      subagentId: "h-live",
    });
    expect(findAdjacentSubagentTarget(map, "retry", null, harnessFor, "next")).toBeNull();

    const soloRoot = makeNode("solo", "solo-root");
    const soloMap = new Map<string, SidebarNode>([["solo", soloRoot]]);
    const soloHarness = (id: string) =>
      id === "solo" ? [makeHarness("h1", "explore", "running")] : [];
    expect(findAdjacentSubagentTarget(soloMap, "solo", null, soloHarness, "next")).toEqual({
      kind: "harness",
      parentThreadId: "solo",
      subagentId: "h1",
    });
    expect(
      findAdjacentSubagentTarget(
        soloMap,
        "solo",
        { parentThreadId: "solo", subagentId: "h1" },
        soloHarness,
        "previous",
      ),
    ).toEqual({ kind: "thread", threadId: "solo" });
  });

  it("labels a cross-host root when viewing a descendant on another host", () => {
    const child = makeNode("local-child", "Local child", { parentId: "srv_remote:root-1" });
    const root = makeNode("srv_remote:root-1", "Remote root", { children: [child] });
    const map = new Map<string, SidebarNode>([
      [root.thread.id, root],
      [child.thread.id, child],
    ]);
    const hostLabelFor = (hostId: string | null) => (hostId === "srv_remote" ? "GPU Box" : "Mac");

    const fromChild = buildSubagentTree({
      nodeById: map,
      threadId: child.thread.id,
      hostLabelFor,
    });
    const rootEntry = fromChild.activeEntries.find(
      (entry) => entry.kind === "thread" && entry.isRoot,
    );
    expect(rootEntry && rootEntry.kind === "thread" ? rootEntry.hostLabel : null).toBe("GPU Box");

    const fromRoot = buildSubagentTree({
      nodeById: map,
      threadId: root.thread.id,
      hostLabelFor,
    });
    const rootSelf = fromRoot.activeEntries.find(
      (entry) => entry.kind === "thread" && entry.isRoot,
    );
    const childFromRoot = fromRoot.activeEntries.find(
      (entry) => entry.kind === "thread" && !entry.isRoot,
    );
    expect(rootSelf && rootSelf.kind === "thread" ? rootSelf.hostLabel : null).toBeNull();
    expect(childFromRoot && childFromRoot.kind === "thread" ? childFromRoot.hostLabel : null).toBe(
      "Mac",
    );
  });
});
