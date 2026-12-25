import { describe, expect, it } from "vitest";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@ren/protocol/agent-labels";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import type { SidebarNode } from "../sidebar/sidebar";
import { buildSubagentTree, findAdjacentSubagentTarget, resolveRootThreadId } from "./subagentTree";

function makeThread(
  id: string,
  title: string,
  opts: {
    status?: RenAgent["status"];
    createdAt?: string;
    updatedAt?: string;
    archivedAt?: string | null;
    workspaceId?: string | null;
    labels?: Record<string, string>;
    requiresAttention?: boolean;
    attentionReason?: RenAgent["attentionReason"];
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
    archivedAt: opts.archivedAt ?? null,
    workspaceId: opts.workspaceId ?? null,
    labels: opts.labels ?? {},
    requiresAttention: opts.requiresAttention ?? false,
    attentionReason: opts.attentionReason ?? null,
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
    labels?: Record<string, string>;
    location?: RenWorkspace | null;
  } = {},
): SidebarNode {
  const createdAt = opts.createdAt ?? "2026-12-25T00:00:00.000Z";
  return {
    thread: makeThread(id, title, {
      createdAt,
      ...(opts.labels ? { labels: opts.labels } : {}),
    }),
    location: opts.location ?? null,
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

  it("includes direct and nested archived ren subagents in completedEntries, sets hasTree with zero active subagents, and never increments activeCount or needsInput", () => {
    const soloRoot = makeNode("solo", "Solo root", { ownStatus: "idle" });
    const otherRoot = makeNode("other", "Other root", { ownStatus: "idle" });
    const directArchived = makeThread("arch-direct", "Direct archived", {
      status: "running",
      requiresAttention: true,
      attentionReason: "permission",
      createdAt: "2026-12-25T00:05:00.000Z",
      archivedAt: "2026-12-25T02:00:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "solo" },
    });
    const nestedArchived = makeThread("arch-nested", "Nested archived", {
      createdAt: "2026-12-25T00:06:00.000Z",
      archivedAt: "2026-12-25T03:00:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "arch-direct" },
    });
    const unrelatedArchived = makeThread("arch-other", "Other archived", {
      archivedAt: "2026-12-25T04:00:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "other" },
    });

    const soloTree = buildSubagentTree({
      nodeById: new Map<string, SidebarNode>([
        ["solo", soloRoot],
        ["other", otherRoot],
      ]),
      threadId: "solo",
      threads: [
        soloRoot.thread,
        otherRoot.thread,
        directArchived,
        nestedArchived,
        unrelatedArchived,
      ],
    });

    expect(soloTree.hasTree).toBe(true);
    expect(soloTree.activeCount).toBe(0);
    expect(soloTree.needsInput).toBe(false);
    expect(soloTree.activeEntries.map((entry) => entry.key)).toEqual(["thread:solo"]);
    expect(soloTree.completedEntries.map((entry) => entry.key)).toEqual([
      "archived:arch-nested",
      "archived:arch-direct",
    ]);

    const { map } = makeTreeMap();
    const descendantArchived = makeThread("arch-child-of-tests", "Archived under tests", {
      archivedAt: "2026-12-25T01:30:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "tests" },
    });
    const nestedUnderDescendant = makeThread("arch-grandchild", "Archived grandchild", {
      archivedAt: "2026-12-25T02:30:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "arch-child-of-tests" },
    });
    const fullTree = buildSubagentTree({
      nodeById: map,
      threadId: "tests",
      threads: [descendantArchived, nestedUnderDescendant],
      harnessForThread: (id) =>
        id === "root"
          ? [
              makeHarness("h-done", "explore", "completed", "2026-12-25T02:00:00.000Z"),
              makeHarness("h-cancel", "aborted", "canceled", "2026-12-25T01:00:00.000Z"),
            ]
          : [],
    });

    expect(fullTree.completedEntries.map((entry) => entry.key)).toEqual([
      "archived:arch-grandchild",
      "harness:root:h-done",
      "archived:arch-child-of-tests",
      "harness:root:h-cancel",
    ]);
  });

  it("bridges restored live descendants across archived ancestors and keeps keyboard stepping aligned", () => {
    const root = makeNode("root", "Root task", { ownStatus: "idle" });
    const restoredGrandchild = makeNode("leaf", "Restored leaf", {
      parentId: null,
      ownStatus: "working",
      labels: { [PARENT_AGENT_ID_LABEL]: "mid-archived" },
      createdAt: "2026-12-25T00:05:00.000Z",
    });
    const archivedMiddle = makeThread("mid-archived", "Archived middle", {
      archivedAt: "2026-12-25T02:00:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "root" },
    });
    const archivedUnderLeaf = makeThread("arch-under-leaf", "Archived under leaf", {
      archivedAt: "2026-12-25T03:00:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "leaf" },
    });
    const map = new Map<string, SidebarNode>([
      ["root", root],
      ["leaf", restoredGrandchild],
    ]);

    const fromRoot = buildSubagentTree({
      nodeById: map,
      threadId: "root",
      threads: [archivedMiddle, archivedUnderLeaf],
    });
    expect(fromRoot.rootId).toBe("root");
    expect(fromRoot.hasTree).toBe(true);
    expect(fromRoot.activeCount).toBe(1);
    expect(fromRoot.activeEntries.map((entry) => entry.key)).toEqual([
      "thread:root",
      "thread:leaf",
    ]);
    expect(fromRoot.completedEntries.map((entry) => entry.key)).toEqual([
      "archived:arch-under-leaf",
      "archived:mid-archived",
    ]);

    const fromLeaf = buildSubagentTree({
      nodeById: map,
      threadId: "leaf",
      threads: [archivedMiddle, archivedUnderLeaf],
    });
    expect(fromLeaf.rootId).toBe("root");
    expect(fromLeaf.activeEntries.map((entry) => entry.key)).toEqual([
      "thread:root",
      "thread:leaf",
    ]);
    expect(
      fromLeaf.activeEntries[1]?.kind === "thread" && fromLeaf.activeEntries[1].isCurrent,
    ).toBe(true);

    expect(
      findAdjacentSubagentTarget(map, "root", null, undefined, "next", {
        threads: [archivedMiddle, archivedUnderLeaf],
      }),
    ).toEqual({ kind: "thread", threadId: "leaf" });
    expect(
      findAdjacentSubagentTarget(map, "leaf", null, undefined, "previous", {
        threads: [archivedMiddle, archivedUnderLeaf],
      }),
    ).toEqual({ kind: "thread", threadId: "root" });
  });

  it("includes settled harness subagents of archived ren subagents in completedEntries and keeps failed ones visible and steppable", () => {
    const root = makeNode("root", "Root task", { ownStatus: "idle" });
    const archivedChild = makeThread("arch-child", "Archived worker", {
      status: "closed",
      archivedAt: "2026-12-25T02:00:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "root" },
    });
    const map = new Map<string, SidebarNode>([["root", root]]);
    const harnessFor = (id: string) =>
      id === "arch-child"
        ? [
            makeHarness("h-done", "explore", "completed", "2026-12-25T02:30:00.000Z"),
            makeHarness("h-cancel", "aborted", "canceled", "2026-12-25T01:30:00.000Z"),
            makeHarness("h-fail", "failed", "failed", "2026-12-25T02:45:00.000Z"),
          ]
        : [];

    const tree = buildSubagentTree({
      nodeById: map,
      threadId: "root",
      threads: [archivedChild],
      harnessForThread: harnessFor,
    });

    expect(tree.hasTree).toBe(true);
    expect(tree.activeCount).toBe(0);
    expect(tree.activeEntries.map((entry) => entry.key)).toEqual([
      "thread:root",
      "harness:arch-child:h-fail",
    ]);
    expect(tree.completedEntries.map((entry) => entry.key)).toEqual([
      "harness:arch-child:h-done",
      "archived:arch-child",
      "harness:arch-child:h-cancel",
    ]);

    expect(
      findAdjacentSubagentTarget(map, "root", null, harnessFor, "next", {
        threads: [archivedChild],
      }),
    ).toEqual({
      kind: "harness",
      parentThreadId: "arch-child",
      subagentId: "h-fail",
    });
    expect(
      findAdjacentSubagentTarget(
        map,
        "root",
        { parentThreadId: "arch-child", subagentId: "h-fail" },
        harnessFor,
        "previous",
        { threads: [archivedChild] },
      ),
    ).toEqual({ kind: "thread", threadId: "root" });
  });

  it("resolves cross-host archived parents, workspace metadata parents, and guards against cycles", () => {
    const root = makeNode("root", "Local root", {
      labels: { [PARENT_AGENT_ID_LABEL]: "arch-cycle-root" },
    });
    const remoteRoot = makeNode("srv_remote:remote-root", "Remote root");
    const map = new Map<string, SidebarNode>([
      ["root", root],
      ["srv_remote:remote-root", remoteRoot],
    ]);
    const hostLabelFor = (hostId: string | null) => (hostId === "srv_remote" ? "GPU Box" : "Mac");

    const remoteArchivedChild = makeThread("srv_remote:arch-remote", "Remote archived", {
      archivedAt: "2026-12-25T05:00:00.000Z",
      labels: {
        [PARENT_AGENT_ID_LABEL]: "root",
        [PARENT_SERVER_ID_LABEL]: "srv_local",
      },
    });
    const workspaceArchivedChild = makeThread("arch-ws", "Workspace parent archived", {
      archivedAt: "2026-12-25T04:00:00.000Z",
      workspaceId: "ws-child",
    });
    const selfLoop = makeThread("arch-self", "Self loop", {
      archivedAt: "2026-12-25T06:00:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "arch-self" },
    });
    const cycleA = makeThread("arch-cycle-a", "Cycle A", {
      archivedAt: "2026-12-25T06:01:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "arch-cycle-b" },
    });
    const cycleB = makeThread("arch-cycle-b", "Cycle B", {
      archivedAt: "2026-12-25T06:02:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "arch-cycle-a" },
    });
    const rootCycle = makeThread("arch-cycle-root", "Root cycle", {
      archivedAt: "2026-12-25T06:03:00.000Z",
      labels: { [PARENT_AGENT_ID_LABEL]: "root" },
    });
    const location = {
      id: "ws-child",
      metadata: { parentAgentId: "root" },
    } as unknown as RenWorkspace;

    const tree = buildSubagentTree({
      nodeById: map,
      threadId: "root",
      primaryHostId: "srv_local",
      hostLabelFor,
      locations: [location],
      threads: [remoteArchivedChild, workspaceArchivedChild, selfLoop, cycleA, cycleB, rootCycle],
    });

    expect(tree.completedEntries.map((entry) => entry.key)).toEqual([
      "archived:srv_remote:arch-remote",
      "archived:arch-ws",
    ]);
    const remoteEntry = tree.completedEntries[0];
    const localEntry = tree.completedEntries[1];
    expect(remoteEntry?.kind === "archived" ? remoteEntry.hostLabel : null).toBe("GPU Box");
    expect(localEntry?.kind === "archived" ? localEntry.hostLabel : null).toBeNull();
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
});
