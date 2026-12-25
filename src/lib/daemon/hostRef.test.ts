import type { RenWorkspace } from "@ren/client";
import { describe, expect, it } from "vitest";
import {
  asHostId,
  asRawId,
  contentHostId,
  crossHostLabel,
  hostDisplayLabel,
  isRemoteHostKey,
  parseHostKey,
  rawIdFromKey,
  scopeRemoteThread,
  scopeRemoteLocation,
  senderThreadKey,
  hostIdFromKey,
  toHostKey,
  type HostId,
  type HostKey,
  type RawId,
} from "./hostRef";
import { createHostRouting } from "./hostRouting";
import type { createDaemonStore } from "./daemon";
import type { RenDaemonClient, RoutedRenDaemonClient } from "./client";
import { fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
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

  it("enforces compile-time separation between HostKey, RawId, and HostId while remaining string-compatible", () => {
    const key: HostKey = toHostKey("srv_gpu", "a1", "srv_mac");
    const parsed = parseHostKey(key);
    const raw: RawId = rawIdFromKey(key);
    const host: HostId | null = hostIdFromKey(key);
    const sender: HostKey | null = senderThreadKey(
      { senderId: "a2", senderServerId: "srv_gpu" },
      null,
      "srv_mac",
    );
    const domHost: HostId | null | undefined = contentHostId(null);
    const explicitHost: HostId = asHostId("srv_gpu");
    const explicitRaw: RawId = asRawId("a1");

    const asStringKey: string = key;
    const asStringRaw: string = raw;
    const asStringHost: string = explicitHost;
    const parsedHost: HostId | null = parsed.hostId;
    const parsedRaw: RawId = parsed.rawId;

    const checkRejections = (
      routing: ReturnType<typeof createHostRouting>,
      daemon: ReturnType<typeof createDaemonStore>,
      routed: RoutedRenDaemonClient,
      k: HostKey,
      r: RawId,
      h: HostId,
      s: string,
    ) => {
      // @ts-expect-error HostKey is not assignable to RawId
      const badRawFromKey: RawId = k;
      // @ts-expect-error RawId is not assignable to HostId
      const badHostFromRaw: HostId = r;
      // @ts-expect-error HostKey is not assignable to HostId
      const badHostFromKey: HostId = k;
      // @ts-expect-error HostId is not assignable to RawId
      const badRawFromHost: RawId = h;
      // @ts-expect-error RawId is not assignable to HostKey
      const badKeyFromRaw: HostKey = r;
      // @ts-expect-error HostId is not assignable to HostKey
      const badKeyFromHost: HostKey = h;
      // @ts-expect-error bare string is not assignable to HostKey
      const badKeyFromStr: HostKey = s;
      // @ts-expect-error bare string is not assignable to RawId
      const badRawFromStr: RawId = s;
      // @ts-expect-error bare string is not assignable to HostId
      const badHostFromStr: HostId = s;

      // @ts-expect-error RawId cannot be passed to parseHostKey
      parseHostKey(r);
      // @ts-expect-error HostId cannot be passed to parseHostKey
      parseHostKey(h);
      // @ts-expect-error RawId cannot be passed to rawIdFromKey
      rawIdFromKey(r);
      // @ts-expect-error RawId cannot be passed to hostIdFromKey
      hostIdFromKey(r);
      // @ts-expect-error RawId cannot be passed to isRemoteHostKey
      isRemoteHostKey(r);
      // @ts-expect-error HostKey cannot be passed as threadId to toHostKey
      toHostKey(h, k);
      // @ts-expect-error HostId cannot be passed as threadId to toHostKey
      toHostKey(h, h);
      // @ts-expect-error HostKey cannot be passed as hostId to toHostKey
      toHostKey(k, r);
      // @ts-expect-error RawId cannot be passed as hostId to toHostKey
      toHostKey(r, r);
      // @ts-expect-error HostKey cannot be passed as senderId to senderThreadKey
      senderThreadKey({ senderId: k }, h, h);
      // @ts-expect-error HostKey cannot be passed as senderServerId to senderThreadKey
      senderThreadKey({ senderId: r, senderServerId: k }, h, h);
      // @ts-expect-error RawId cannot be passed as senderServerId to senderThreadKey
      senderThreadKey({ senderId: r, senderServerId: r }, h, h);
      // @ts-expect-error HostKey cannot be passed to asRawId
      asRawId(k);
      // @ts-expect-error HostId cannot be passed to asRawId
      asRawId(h);
      // @ts-expect-error HostKey cannot be passed to asHostId
      asHostId(k);
      // @ts-expect-error RawId cannot be passed to asHostId
      asHostId(r);

      // @ts-expect-error HostKey cannot be passed to getClientForHost
      routing.getClientForHost(k);
      // @ts-expect-error RawId cannot be passed to getClientForHost
      routing.getClientForHost(r);
      // @ts-expect-error HostKey cannot be passed to getHostContext
      routing.getHostContext(k);
      // @ts-expect-error RawId cannot be passed to getHostContext
      routing.getHostContext(r);
      // @ts-expect-error HostKey cannot be passed to remoteHostId
      routing.remoteHostId(k);
      // @ts-expect-error RawId cannot be passed to remoteHostId
      routing.remoteHostId(r);
      // @ts-expect-error RawId cannot be passed to getClientForThread
      routing.getClientForThread(r);
      // @ts-expect-error HostId cannot be passed to getClientForThread
      routing.getClientForThread(h);
      // @ts-expect-error RawId cannot be passed to resolveHostKey
      routing.resolveHostKey(r);
      // @ts-expect-error HostId cannot be passed to resolveHostKey
      routing.resolveHostKey(h);

      void routing.getClientForThread(k)?.sendAgentMessage(k, "hello");
      void routed.fetchAgent({ agentId: k });
      routed.agents.ref(k);
      void routed.listCommands({ threadId: k, harnessId: "codex" });
      void routed.listCommands({ harnessId: "codex", model: "gpt", cwd: "/" });
      void routed.searchAgentTimeline({ agentId: k, query: "x" });
      void daemon.resumeThread({ id: k });
      daemon.setSelectedId(k);

      // @ts-expect-error RawId cannot be passed to routed sendAgentMessage
      void routing.getClientForThread(k)?.sendAgentMessage(r, "hello");
      // @ts-expect-error HostId cannot be passed to routed sendAgentMessage
      void routed.sendAgentMessage(h, "hello");
      // @ts-expect-error RawId cannot be passed to routed fetchAgent
      void routed.fetchAgent({ agentId: r });
      // @ts-expect-error RawId cannot be passed to routed agents.ref
      routed.agents.ref(r);
      // @ts-expect-error RawId cannot be passed to routed listCommands
      void routed.listCommands({ threadId: r, harnessId: "codex" });
      const mixedSkillSource = { harnessId: "codex", model: "gpt", cwd: "/", threadId: r };
      // @ts-expect-error draft-shaped payload with RawId threadId cannot be passed to routed listCommands
      void routed.listCommands(mixedSkillSource);
      // @ts-expect-error RawId cannot be passed to routed searchAgentTimeline
      void routed.searchAgentTimeline({ agentId: r, query: "x" });
      // @ts-expect-error RawId cannot be passed to resumeThread
      void daemon.resumeThread({ id: r });
      // @ts-expect-error RawId cannot be passed to setSelectedId
      daemon.setSelectedId(r);

      return [
        badRawFromKey,
        badHostFromRaw,
        badHostFromKey,
        badRawFromHost,
        badKeyFromRaw,
        badKeyFromHost,
        badKeyFromStr,
        badRawFromStr,
        badHostFromStr,
      ];
    };

    const primary = {} as RenDaemonClient;
    const peer = {} as RenDaemonClient;
    const routing = createHostRouting({
      hostPool: fakeHostPool({ connectedChannels: () => [fakePeer("srv_gpu", peer)] }),
      connection: () => ({ primaryClient: primary, client: primary }),
      connected: () => true,
      primaryContext: () => ({
        projects: [],
        locations: [],
        profiles: fakeProfiles(),
        alternateAccounts: [],
      }),
    });

    const peerRoute = routing.resolveHostKey(key);
    expect(peerRoute?.hostId).toBe(explicitHost);
    expect(peerRoute?.rawId).toBe(explicitRaw);
    expect(peerRoute?.client).toBe(peer);

    const primaryRoute = routing.resolveHostKey(toHostKey("srv_mac", "a1", "srv_mac"));
    expect(primaryRoute?.hostId).toBeNull();
    expect(primaryRoute?.rawId).toBe(explicitRaw);
    expect(primaryRoute?.client).toBe(primary);

    expect(routing.resolveHostKey(toHostKey("srv_offline", "a1", "srv_mac"))).toBeNull();

    expect([
      asStringKey,
      asStringRaw,
      asStringHost,
      parsedHost,
      parsedRaw,
      host,
      sender,
      domHost,
      typeof checkRejections,
    ]).toEqual([
      "srv_gpu:a1",
      "a1",
      "srv_gpu",
      "srv_gpu",
      "a1",
      "srv_gpu",
      "srv_gpu:a2",
      undefined,
      "function",
    ]);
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
