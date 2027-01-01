import { asHostKey } from "../daemon/hostRef";
import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import { buildSidebarSections, indexSidebarNodes, type SidebarNode } from "../sidebar/sidebar";
import {
  buildSubagentTree,
  findAdjacentSubagentTarget,
  partitionSubagentSidebar,
  resolveRootThreadId,
} from "./subagentTree";

function makeThread(
  id: string,
  title: string,
  opts: {
    status?: RenAgent["status"];
    createdAt?: string;
    updatedAt?: string;
  } = {},
): RenAgent {
  const createdAt = opts.createdAt ?? "2026-12-25T00:00:00.000Z";
  return {
    id,
    title,
    status: opts.status ?? "idle",
    provider: "claude",
    createdAt,
    updatedAt: opts.updatedAt ?? createdAt,
    archivedAt: null,
    workspaceId: null,
    labels: {},
    requiresAttention: false,
    attentionReason: null,
  } as unknown as RenAgent;
}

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
    thread: makeThread(id, title, { createdAt }),
    location: null,
    parentId: opts.parentId ? asHostKey(opts.parentId) : null,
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
  createdAt = "2026-12-25T01:00:00.000Z",
): HarnessSubagentInfo {
  return {
    id,
    title,
    subtitle: null,
    status,
    cwd: null,
    provider: "claude",
    model: null,
    createdAt,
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

  it("builds a full Subagent tree separating active entries and completed entries", () => {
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
    expect(tree.completedEntries.map((entry) => entry.key)).toEqual(["harness:root:h1"]);
  });

  it("keeps idle unarchived ren subagents and failed harness subagents in activeEntries without counting failed harness as active", () => {
    const idleChild = makeNode("idle-child", "Idle review", {
      parentId: "root",
      ownStatus: "idle",
      createdAt: "2026-12-25T00:01:00.000Z",
    });
    const root = makeNode("root", "Main task", {
      ownStatus: "idle",
      children: [idleChild],
    });
    const map = new Map<string, SidebarNode>([
      ["root", root],
      ["idle-child", idleChild],
    ]);

    const tree = buildSubagentTree({
      nodeById: map,
      threadId: "root",
      harnessForThread: (id) =>
        id === "root"
          ? [
              makeHarness("h-run", "live-scan", "running", "2026-12-25T01:03:00.000Z"),
              makeHarness("h-fail", "broken-scan", "failed", "2026-12-25T01:02:00.000Z"),
              makeHarness("h-done", "done-scan", "completed", "2026-12-25T01:01:00.000Z"),
              makeHarness("h-cancel", "canceled-scan", "canceled", "2026-12-25T01:04:00.000Z"),
            ]
          : [],
    });

    expect(tree.hasTree).toBe(true);
    expect(tree.activeCount).toBe(1);
    expect(tree.needsInput).toBe(false);
    expect(tree.activeEntries.map((entry) => entry.key)).toEqual([
      "thread:root",
      "harness:root:h-run",
      "harness:root:h-fail",
      "thread:idle-child",
    ]);
    expect(tree.completedEntries.map((entry) => entry.key)).toEqual([
      "harness:root:h-cancel",
      "harness:root:h-done",
    ]);
  });

  it("steps cleanly through active entries and skips completedEntries", () => {
    const { map } = makeTreeMap();
    const harnessFor = (id: string) =>
      id === "root"
        ? [
            makeHarness("h-done", "done", "completed"),
            makeHarness("h-cancel", "canceled", "canceled"),
            makeHarness("h-live", "live", "running"),
          ]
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
    const soloCompletedOnly = (id: string) =>
      id === "solo" ? [makeHarness("h1", "explore", "completed")] : [];
    expect(findAdjacentSubagentTarget(soloMap, "solo", null, soloCompletedOnly, "next")).toBeNull();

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
    expect(rootEntry?.kind === "thread" ? rootEntry.hostLabel : null).toBe("GPU Box");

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
    expect(rootSelf?.kind === "thread" ? rootSelf.hostLabel : null).toBeNull();
    expect(childFromRoot?.kind === "thread" ? childFromRoot.hostLabel : null).toBe("Mac");
  });

  it("partitions the sidebar view omitting root on root threads and exposing Started by on child threads", () => {
    const { map, root } = makeTreeMap();
    root.ownStatus = "working";
    root.effectiveStatus = "working";
    const harnessFor = (id: string) =>
      id === "root"
        ? [makeHarness("h1", "explore", "completed"), makeHarness("h2", "live-scan", "running")]
        : [];

    const onRoot = buildSubagentTree({
      nodeById: map,
      threadId: "root",
      harnessForThread: harnessFor,
    });
    const rootView = partitionSubagentSidebar(onRoot.activeEntries);
    expect(rootView.startedBy).toEqual([]);
    expect(rootView.subagents.map((entry) => [entry.key, entry.depth])).toEqual([
      ["harness:root:h2", 0],
      ["thread:fix", 0],
      ["thread:tests", 1],
      ["thread:retry", 2],
    ]);
    expect(rootView.scopeThreadIds).toBeNull();
    expect(rootView.needsInputCount).toBe(1);
    expect(rootView.workingCount).toBe(3);

    const onDirectChild = buildSubagentTree({
      nodeById: map,
      threadId: "fix",
      harnessForThread: harnessFor,
    });
    const directChildView = partitionSubagentSidebar(onDirectChild.activeEntries);
    expect(directChildView.startedBy.map((entry) => [entry.node.thread.id, entry.depth])).toEqual([
      ["root", 0],
    ]);
    expect(directChildView.subagents.some((entry) => entry.key === "thread:root")).toBe(false);
    expect(directChildView.scopeThreadIds).toBeNull();

    const onNestedGrandchild = buildSubagentTree({
      nodeById: map,
      threadId: "tests",
      harnessForThread: (id) =>
        id === "root"
          ? [makeHarness("h-root", "root-scan", "running")]
          : id === "fix"
            ? [makeHarness("h-fix", "fix-scan", "running")]
            : [],
    });
    const grandchildView = partitionSubagentSidebar(onNestedGrandchild.activeEntries);
    expect(grandchildView.startedBy.map((entry) => [entry.node.thread.id, entry.depth])).toEqual([
      ["root", 0],
      ["fix", 1],
    ]);
    expect(grandchildView.subagents.map((entry) => [entry.key, entry.depth])).toEqual([
      ["harness:fix:h-fix", 0],
      ["thread:tests", 0],
      ["thread:retry", 1],
    ]);
    expect([...(grandchildView.scopeThreadIds ?? [])]).toEqual(["fix", "tests", "retry"]);
    expect(grandchildView.needsInputCount).toBe(0);
    expect(grandchildView.workingCount).toBe(3);

    const soloRoot = makeNode("solo", "code simplification", { ownStatus: "working" });
    const soloMap = new Map<string, SidebarNode>([["solo", soloRoot]]);
    const completedOnlyTree = buildSubagentTree({
      nodeById: soloMap,
      threadId: "solo",
      harnessForThread: () => [
        makeHarness("h1", "views", "completed"),
        makeHarness("h2", "fork", "completed"),
      ],
    });
    const completedOnlyView = partitionSubagentSidebar(completedOnlyTree.activeEntries);
    expect(completedOnlyView.startedBy).toEqual([]);
    expect(completedOnlyView.subagents).toEqual([]);
    expect(completedOnlyView.needsInputCount).toBe(0);
    expect(completedOnlyView.workingCount).toBe(0);
  });

  it("counts only ownStatus for needs_input rollups and excludes waiting threads from workingCount", () => {
    const threadA = makeThread("a", "Root A", { createdAt: "2026-12-25T00:00:00.000Z" });
    const threadB = {
      ...makeThread("b", "Middle B", { createdAt: "2026-12-25T00:01:00.000Z" }),
      labels: { "ren.parent-agent-id": "a" },
    } as unknown as RenAgent;
    const threadC = {
      ...makeThread("c", "Leaf C", { createdAt: "2026-12-25T00:02:00.000Z" }),
      labels: { "ren.parent-agent-id": "b" },
      requiresAttention: true,
      attentionReason: "permission",
    } as unknown as RenAgent;

    const sections = buildSidebarSections([threadA, threadB, threadC], [], DEFAULT_SIDEBAR_STATE);
    const nodeById = indexSidebarNodes(sections);
    expect(nodeById.get("b")?.ownStatus).toBe("idle");
    expect(nodeById.get("b")?.effectiveStatus).toBe("needs_input");
    expect(nodeById.get("c")?.ownStatus).toBe("needs_input");

    const rollupTree = buildSubagentTree({ nodeById, threadId: "a" });
    const rollupView = partitionSubagentSidebar(rollupTree.activeEntries);
    expect(rollupView.needsInputCount).toBe(1);
    expect(rollupView.workingCount).toBe(0);

    const waitingChild = makeNode("w-child", "Waiting child", {
      parentId: "w-root",
      ownStatus: "waiting",
    });
    const waitingRoot = makeNode("w-root", "Root", {
      ownStatus: "idle",
      children: [waitingChild],
    });
    const waitingMap = new Map<string, SidebarNode>([
      ["w-root", waitingRoot],
      ["w-child", waitingChild],
    ]);
    const soleWaiting = partitionSubagentSidebar(
      buildSubagentTree({ nodeById: waitingMap, threadId: "w-root" }).activeEntries,
    );
    expect(soleWaiting.needsInputCount).toBe(0);
    expect(soleWaiting.workingCount).toBe(0);

    const runningLeaf = makeNode("r-leaf", "Running leaf", {
      parentId: "w-mid",
      ownStatus: "working",
    });
    const waitingMid = makeNode("w-mid", "Waiting mid", {
      parentId: "w-top",
      ownStatus: "waiting",
      children: [runningLeaf],
    });
    const waitingTop = makeNode("w-top", "Top", {
      ownStatus: "idle",
      children: [waitingMid],
    });
    const nestedWaitingMap = new Map<string, SidebarNode>([
      ["w-top", waitingTop],
      ["w-mid", waitingMid],
      ["r-leaf", runningLeaf],
    ]);
    const nestedWaiting = partitionSubagentSidebar(
      buildSubagentTree({ nodeById: nestedWaitingMap, threadId: "w-top" }).activeEntries,
    );
    expect(nestedWaiting.needsInputCount).toBe(0);
    expect(nestedWaiting.workingCount).toBe(1);
  });
});
