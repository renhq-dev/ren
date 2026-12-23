import type { RenWorkspace } from "@ren/client";
import { describe, expect, it } from "vitest";
import {
  contentHostId,
  crossHostLabel,
  hostDisplayLabel,
  isRemoteHostKey,
  parseHostKey,
  rawIdFromKey,
  scopeRemoteThread,
  scopeRemoteLocation,
  hostIdFromKey,
  toHostKey,
} from "./hostRef";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { buildSidebarSections, readParentThreadId } from "../sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { formatThreadLink, parseThreadHref } from "../threads/threadLinks";
import { resolveForkLocation } from "../threads/threadActions";
import { makeThread } from "../../test/builders";

function makeWorkspace(id: string, overrides: Partial<RenWorkspace> = {}): RenWorkspace {
  return {
    id,
    name: id,
    workspaceDirectory: "/work",
    workspaceKind: "directory",
    status: "active",
    ...overrides,
  } as RenWorkspace;
}

describe("hostRef tuple addressing", () => {
  it("keeps primary threads bare and prefixes remote threads with hostId:", () => {
    expect(toHostKey(null, "a1", "srv_mac")).toBe("a1");
    expect(toHostKey(undefined, "a1", "srv_mac")).toBe("a1");
    expect(toHostKey("srv_mac", "a1", "srv_mac")).toBe("a1");
    expect(toHostKey("srv_linux", "a1", "srv_mac")).toBe("srv_linux:a1");

    expect(parseHostKey("a1")).toEqual({ hostId: null, rawId: "a1" });
    expect(parseHostKey("srv_linux:a1")).toEqual({ hostId: "srv_linux", rawId: "a1" });
    expect(isRemoteHostKey("a1")).toBe(false);
    expect(isRemoteHostKey("srv_linux:a1")).toBe(true);
    expect(rawIdFromKey("srv_linux:a1")).toBe("a1");
    expect(hostIdFromKey("srv_linux:a1")).toBe("srv_linux");
    expect(hostIdFromKey("a1")).toBeNull();
  });

  it("scopes remote agent and workspace IDs while leaving primary untouched", () => {
    const agent = makeThread("t1", { workspaceId: "ws1" });
    const ws = makeWorkspace("ws1");

    expect(scopeRemoteThread(agent, "srv_mac", "srv_mac")).toBe(agent);
    expect(scopeRemoteLocation(ws, "srv_mac", "srv_mac")).toBe(ws);

    const remoteAgent = scopeRemoteThread(agent, "srv_gpu", "srv_mac");
    expect(remoteAgent.id).toBe("srv_gpu:t1");
    expect(remoteAgent.workspaceId).toBe("srv_gpu:ws1");

    const remoteLocation = scopeRemoteLocation(ws, "srv_gpu", "srv_mac");
    expect(remoteLocation.id).toBe("srv_gpu:ws1");
  });

  it("picks the cleanest display label for a host", () => {
    expect(hostDisplayLabel({ label: "Studio", targetDescription: "ssh studio" })).toBe("Studio");
    expect(hostDisplayLabel({ label: " ", targetDescription: "ssh gpu-1" })).toBe("ssh gpu-1");
    expect(hostDisplayLabel({ label: null, targetDescription: "", serverId: "srv_gpu" })).toBe(
      "srv_gpu",
    );
  });
});

describe("crossHostLabel", () => {
  const labelFor = (serverId: string | null) => (serverId ? `peer ${serverId}` : "This Mac");

  it("labels a thread only when it lives on a different host than its anchor", () => {
    expect(crossHostLabel("child", "parent", labelFor)).toBeNull();
    expect(crossHostLabel("srv_a:child", "srv_a:parent", labelFor)).toBeNull();
    expect(crossHostLabel("child", "srv_a:parent", labelFor)).toBe("This Mac");
    expect(crossHostLabel("srv_a:child", "parent", labelFor)).toBe("peer srv_a");
    expect(crossHostLabel("srv_b:child", "srv_a:parent", labelFor)).toBe("peer srv_b");
    expect(crossHostLabel("child", null, labelFor)).toBeNull();
  });
});

describe("contentHostId", () => {
  const at = (hostId: string | null) => ({
    closest: () =>
      hostId === null ? null : ({ getAttribute: () => hostId } as unknown as Element),
  });

  it("treats an explicit empty host scope as this host", () => {
    expect(contentHostId(at(""))).toBeNull();
  });

  it("reads a remote scope's host and leaves content outside every scope unresolved", () => {
    expect(contentHostId(at("srv_gpu"))).toBe("srv_gpu");
    expect(contentHostId(at(null))).toBeUndefined();
    expect(contentHostId(null)).toBeUndefined();
  });
});

describe("cross-host parent-child trees", () => {
  it("resolves local-to-remote, remote-to-remote, and remote-to-local subagent links", () => {
    const selfId = "srv_mac";
    const localParent = makeThread("p_local");
    const remoteChildOfLocal = scopeRemoteThread(
      makeThread("c_remote", {
        labels: { "ren.parent-agent-id": "p_local", "ren.parent-server-id": "srv_mac" },
      }),
      "srv_linux",
      selfId,
    );
    const remoteParent = scopeRemoteThread(makeThread("p_remote"), "srv_linux", selfId);
    const remoteChildSameHost = scopeRemoteThread(
      makeThread("c_same", {
        labels: { "ren.parent-agent-id": "p_remote" },
      }),
      "srv_linux",
      selfId,
    );
    const localChildOfRemote = makeThread("c_local", {
      labels: { "ren.parent-agent-id": "p_remote", "ren.parent-server-id": "srv_linux" },
    });

    expect(readParentThreadId(remoteChildOfLocal, null, selfId)).toBe("p_local");
    expect(readParentThreadId(remoteChildSameHost, null, selfId)).toBe("srv_linux:p_remote");
    expect(readParentThreadId(localChildOfRemote, null, selfId)).toBe("srv_linux:p_remote");

    const sections = buildSidebarSections(
      [localParent, remoteChildOfLocal, remoteParent, remoteChildSameHost, localChildOfRemote],
      [],
      DEFAULT_SIDEBAR_STATE,
      { primaryHostId: selfId },
    );

    const rootIds = sections.inbox
      .map((n) => n.thread.id)
      .slice()
      .sort();
    expect(rootIds).toEqual(["p_local", "srv_linux:p_remote"]);

    const localRoot = sections.inbox.find((n) => n.thread.id === "p_local")!;
    expect(localRoot.children.map((c) => c.thread.id)).toEqual(["srv_linux:c_remote"]);

    const remoteRoot = sections.inbox.find((n) => n.thread.id === "srv_linux:p_remote")!;
    expect(
      remoteRoot.children
        .map((c) => c.thread.id)
        .slice()
        .sort(),
    ).toEqual(["c_local", "srv_linux:c_same"]);
  });

  it("parses remote composite thread hrefs generated by formatThreadLink", () => {
    const link = formatThreadLink("GPU Run", "srv_gpu:agent_42");
    expect(link).toBe("[@GPU Run](thread://srv_gpu:agent_42)");
    expect(parseThreadHref("thread://srv_gpu:agent_42")).toBe("srv_gpu:agent_42");
  });

  it("preserves remote host targeting when resolving fork locations", () => {
    const remoteLocation = scopeRemoteLocation(
      {
        id: "ws_remote",
        workspaceDirectory: "/home/ml/app",
        projectId: "prj_1",
        projectKind: "git",
      } as unknown as RenWorkspace,
      "srv_gpu",
      "srv_mac",
    );
    const remoteAgent = scopeRemoteThread(
      makeThread("a_remote", { workspaceId: "ws_remote", cwd: "/home/ml/app" }),
      "srv_gpu",
      "srv_mac",
    );
    const emptyCatalog = buildNewThreadCatalog([], [], []);
    expect(resolveForkLocation(remoteAgent, [remoteLocation], emptyCatalog)).toEqual({
      kind: "workspace",
      workspaceId: "srv_gpu:ws_remote",
      projectId: "prj_1",
      label: "app",
    });

    const dirOnlyAgent = scopeRemoteThread(
      makeThread("a_dir", { workspaceId: undefined, cwd: "/home/ml/scratch" }),
      "srv_gpu",
      "srv_mac",
    );
    expect(resolveForkLocation(dirOnlyAgent, [], emptyCatalog)).toEqual({
      kind: "directory",
      projectId: undefined,
      directoryPath: "/home/ml/scratch",
      serverId: "srv_gpu",
    });
  });
});
