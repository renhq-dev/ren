import type { RenAgent, RenAgentHandle, RenApi } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { describe, expect, it, vi } from "vitest";
import {
  createRenDaemonClient,
  createRoutedRenDaemonClient,
  type RenDaemonClient,
  type RenThreadHandle,
  type RoutedRenDaemonClient,
} from "./client";
import { toHarnessSubagentInfo } from "./clientSubscriptions";
import { createTranslator } from "../i18n/messages.ts";
import { setLocale, t } from "../i18n/runtime";
import { asHostId } from "./hostRef";
import { createHostRouting } from "./hostRouting";
import type { ProjectsHost } from "./projects";
import { fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
import { must } from "../../test/assert";

function makeFullSdkHandle() {
  const timeline = { refetch: vi.fn(), subscribe: vi.fn() };
  const queue = { list: vi.fn(), withdraw: vi.fn(), promote: vi.fn(), subscribe: vi.fn() };
  const backgroundWork = { stop: vi.fn(), list: vi.fn(), subscribe: vi.fn() };
  const setOptions = vi.fn(async () => {});
  const reload = vi.fn(async () => null);
  const send = vi.fn(async () => {});
  const full = {
    id: "t1",
    timeline,
    queue,
    backgroundWork,
    setOptions,
    reload,
    send,
  } as unknown as RenAgentHandle;
  return { full, timeline, queue, backgroundWork, setOptions, reload, send };
}

function makeClientWithRef(ref: RenApi["agents"]["ref"]): RenDaemonClient {
  return createRenDaemonClient({
    daemon: {} as unknown as DaemonClient,
    api: {
      config: {} as RenApi["config"],
      agents: { ref },
      providers: {} as RenApi["providers"],
    } as unknown as RenApi,
    projectsHost: {} as ProjectsHost,
    confirmLocalThread: vi.fn(async () => {}),
    mergeLocalOptions: vi.fn(() => ({ options: {} })),
    upsertLocalThread: vi.fn(),
  });
}

describe("RenThreadHandle narrowing", () => {
  it("exposes only timeline, queue, and backgroundWork at runtime on createRenDaemonClient", () => {
    const sdk = makeFullSdkHandle();
    const ref = vi.fn(() => sdk.full);
    const client = makeClientWithRef(ref);

    const handle = client.agents.ref("t1");

    expect(ref).toHaveBeenCalledExactlyOnceWith("t1");
    expect(handle.timeline).toBe(sdk.timeline);
    expect(handle.queue).toBe(sdk.queue);
    expect(handle.backgroundWork).toBe(sdk.backgroundWork);
    expect(Object.keys(handle).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in handle).toBe(false);
    expect("reload" in handle).toBe(false);
    expect("send" in handle).toBe(false);
    expect("id" in handle).toBe(false);
    expect((handle as Record<string, unknown>).setOptions).toBeUndefined();
    expect((handle as Record<string, unknown>).reload).toBeUndefined();
  });

  it("preserves multi-host routing, strips unsafe methods on routed handles, and never falls back to primary when offline", () => {
    const primarySdk = makeFullSdkHandle();
    const peerSdk = makeFullSdkHandle();
    const primaryRef = vi.fn(() => primarySdk.full);
    const peerRef = vi.fn(() => peerSdk.full);
    const primary = {
      agents: { ref: primaryRef },
    } as unknown as RenDaemonClient;
    const peer = {
      agents: { ref: peerRef },
    } as unknown as RenDaemonClient;

    let activeRouted: RoutedRenDaemonClient | null = null;
    const routing = createHostRouting({
      hostPool: fakeHostPool({ connectedChannels: () => [fakePeer("srv_gpu", peer)] }),
      connection: () => (activeRouted ? { primaryClient: primary, client: activeRouted } : null),
      connected: () => true,
      primaryContext: () => ({
        projects: [],
        locations: [],
        profiles: fakeProfiles(),
        alternateAccounts: [],
      }),
    });
    const routedRef = routing.createRoutedClient(primary);
    activeRouted = routedRef;

    const peerThreadClient = routing.getClientForThread("srv_gpu:remote_2");
    expect(peerThreadClient).not.toBeNull();
    const viaThreadClient = peerThreadClient!.agents.ref("srv_gpu:remote_2");
    expect(peerRef).toHaveBeenCalledWith("remote_2");
    expect(viaThreadClient.timeline).toBe(peerSdk.timeline);
    expect(Object.keys(viaThreadClient).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in viaThreadClient).toBe(false);
    expect("reload" in viaThreadClient).toBe(false);

    const localHandle = routedRef.agents.ref("local_1");
    expect(primaryRef).toHaveBeenCalledExactlyOnceWith("local_1");
    expect(localHandle.timeline).toBe(primarySdk.timeline);
    expect(Object.keys(localHandle).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in localHandle).toBe(false);
    expect("reload" in localHandle).toBe(false);

    const remoteHandle = routedRef.agents.ref("srv_gpu:remote_2");
    expect(peerRef).toHaveBeenCalledWith("remote_2");
    expect(remoteHandle.queue).toBe(peerSdk.queue);
    expect(Object.keys(remoteHandle).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in remoteHandle).toBe(false);
    expect("reload" in remoteHandle).toBe(false);

    const remoteThreadObj = { id: "srv_gpu:remote_3" } as RenAgent;
    const remoteObjHandle = routedRef.agents.ref(remoteThreadObj);
    expect(peerRef).toHaveBeenCalledWith({ id: "remote_3" });
    expect(remoteObjHandle.backgroundWork).toBe(peerSdk.backgroundWork);
    expect("setOptions" in remoteObjHandle).toBe(false);
    expect("reload" in remoteObjHandle).toBe(false);

    expect(routing.getClientForThread("srv_offline:x")).toBeNull();
    expect(() => routedRef.agents.ref("srv_offline:x")).toThrow("Host is offline.");
    expect(primaryRef).toHaveBeenCalledTimes(1);

    const directRouted = createRoutedRenDaemonClient({
      primary,
      resolveHostClient: (hostId) => (hostId === asHostId("srv_gpu") ? peer : primary),
      resolvePrimaryHostId: () => asHostId("srv_mac"),
      listPeerClients: () => [{ serverId: asHostId("srv_gpu"), client: peer }],
    });
    const directRemote = directRouted.agents.ref("srv_gpu:remote_4");
    expect(Object.keys(directRemote).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in directRemote).toBe(false);
    expect("reload" in directRemote).toBe(false);
  });

  it("rejects setOptions and reload at compile time on both direct and routed thread handles", () => {
    const checkRejections = (client: RenDaemonClient, routed: RoutedRenDaemonClient) => {
      const directHandle = client.agents.ref("t1");
      const routedHandle = routed.agents.ref("srv_gpu:t1");

      // @ts-expect-error setOptions is not exposed on RenThreadHandle
      void directHandle.setOptions({ model: "x" });
      // @ts-expect-error reload is not exposed on RenThreadHandle
      void directHandle.reload();
      // @ts-expect-error setOptions is not exposed on routed RenThreadHandle
      void routedHandle.setOptions({ model: "x" });
      // @ts-expect-error reload is not exposed on routed RenThreadHandle
      void routedHandle.reload();

      const narrowed: readonly RenThreadHandle[] = [directHandle, routedHandle];
      return [
        narrowed,
        directHandle.timeline,
        directHandle.queue,
        directHandle.backgroundWork,
        routedHandle.timeline,
        routedHandle.queue,
        routedHandle.backgroundWork,
      ];
    };

    expect(typeof checkRejections).toBe("function");
  });
});

describe("subscribeArchivedThreads", () => {
  it("observes archived agents, paginates advancing cursors without clobbering live deltas, renews after failure, and scopes peer hosts", async () => {
    type SnapPayload = {
      entries: Array<{ agent: RenAgent }>;
      pageInfo: { hasMore: boolean; nextCursor: string | null };
    };
    type AgentUpdateMsg =
      | { type: "agent_update"; payload: { kind: "upsert"; agent: RenAgent } }
      | { type: "agent_update"; payload: { kind: "remove"; agentId: string } };
    type SubListeners = {
      snapshot?: (snap: SnapPayload) => void;
      update?: (msg: AgentUpdateMsg) => void;
      error?: (err: unknown) => void;
    };
    const subListeners: SubListeners[] = [];
    const statusListeners = new Set<(state: { status: string }) => void>();
    const releasePrimary = vi.fn(async () => {});
    const observeAgents = vi.fn(() => {
      let current: SubListeners = {};
      return {
        subscribe: (next: SubListeners) => {
          current = next;
          subListeners.push(current);
          return vi.fn();
        },
        release: releasePrimary,
      };
    });
    const subscribeConnectionStatus = vi.fn((listener: (state: { status: string }) => void) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    });
    let resolvePage2!: (value: SnapPayload) => void;
    const fetchAgents = vi.fn((opts?: { page?: { cursor?: string } }) => {
      if (opts?.page?.cursor === "cursor-2") {
        return new Promise<SnapPayload>((resolve) => {
          resolvePage2 = resolve;
        });
      }
      const index = Number(opts?.page?.cursor?.replace("cursor-", "") ?? "0");
      return Promise.resolve({
        entries: [{ agent: archived(`page-${index}`) }],
        pageInfo:
          index < 55
            ? { hasMore: true, nextCursor: `cursor-${index + 1}` }
            : { hasMore: false, nextCursor: null },
      });
    });

    const primary = createRenDaemonClient({
      daemon: { observeAgents, fetchAgents, subscribeConnectionStatus } as unknown as DaemonClient,
      api: {
        config: {} as RenApi["config"],
        agents: { ref: vi.fn() },
        providers: {} as RenApi["providers"],
      } as unknown as RenApi,
      projectsHost: {} as ProjectsHost,
      confirmLocalThread: vi.fn(async () => {}),
      mergeLocalOptions: vi.fn(() => ({ options: {} })),
      upsertLocalThread: vi.fn(),
    });

    let peerHandlers: Parameters<RenDaemonClient["subscribeArchivedThreads"]>[0] | null = null;
    const peerRelease = vi.fn();
    const peer = {
      subscribeArchivedThreads: vi.fn(
        (handlers: Parameters<RenDaemonClient["subscribeArchivedThreads"]>[0]) => {
          peerHandlers = handlers;
          return { hostKeys: [""], release: peerRelease };
        },
      ),
    } as unknown as RenDaemonClient;

    const routed = createRoutedRenDaemonClient({
      primary,
      resolveHostClient: (hostId) => (hostId === asHostId("srv_gpu") ? peer : primary),
      resolvePrimaryHostId: () => asHostId("srv_mac"),
      listPeerClients: () => [{ serverId: asHostId("srv_gpu"), client: peer }],
    });

    const snapshots: Array<{ hostKey: string; ids: string[] }> = [];
    const upserts: Array<{ hostKey: string; id: string }> = [];
    const removes: Array<{ hostKey: string; id: string }> = [];

    const sub = routed.subscribeArchivedThreads({
      onSnapshot: (hostKey, threads) =>
        snapshots.push({ hostKey, ids: threads.map((thread) => thread.id) }),
      onUpsert: (hostKey, thread) => upserts.push({ hostKey, id: thread.id }),
      onRemove: (hostKey, threadId) => removes.push({ hostKey, id: threadId }),
    });

    expect(sub.hostKeys).toEqual(["", "srv_gpu"]);
    expect(observeAgents).toHaveBeenCalledWith({
      filter: { archivedOnly: true },
      page: { limit: 200 },
    });

    const archived = (id: string, archivedAt: string | null = "2026-12-25T01:00:00.000Z") =>
      ({ id, archivedAt, workspaceId: "ws-1" }) as unknown as RenAgent;

    must(subListeners[0]).snapshot?.({
      entries: [{ agent: archived("a1") }, { agent: archived("active", null) }],
      pageInfo: { hasMore: true, nextCursor: "cursor-2" },
    });
    expect(snapshots).toEqual([{ hostKey: "", ids: ["a1"] }]);

    must(subListeners[0]).update?.({
      type: "agent_update",
      payload: { kind: "remove", agentId: "a2" },
    });
    must(subListeners[0]).update?.({
      type: "agent_update",
      payload: { kind: "upsert", agent: archived("a3", "2026-12-25T02:00:00.000Z") },
    });
    expect(upserts).toEqual([{ hostKey: "", id: "a3" }]);
    expect(removes).toEqual([{ hostKey: "", id: "a2" }]);

    resolvePage2({
      entries: [
        { agent: archived("a2") },
        { agent: archived("a3", "2026-12-25T00:30:00.000Z") },
        { agent: archived("a4") },
      ],
      pageInfo: { hasMore: true, nextCursor: "cursor-3" },
    });
    await vi.waitFor(() => {
      expect(snapshots.at(-1)?.ids).toContain("page-55");
    });
    expect(snapshots.at(-1)?.ids.slice(0, 4)).toEqual(["a1", "a3", "a4", "page-3"]);
    expect(snapshots.at(-1)?.ids).not.toContain("a2");

    must(subListeners[0]).error?.(new Error("reconnect snapshot failed"));
    for (const listener of statusListeners) listener({ status: "connected" });
    expect(observeAgents).toHaveBeenCalledTimes(2);
    expect(subListeners).toHaveLength(2);
    must(subListeners[1]).snapshot?.({
      entries: [{ agent: archived("after-reconnect") }],
      pageInfo: { hasMore: false, nextCursor: null },
    });
    expect(snapshots.at(-1)).toEqual({ hostKey: "", ids: ["after-reconnect"] });

    peerHandlers!.onSnapshot("", [archived("p1")]);
    peerHandlers!.onUpsert("", archived("p2"));
    peerHandlers!.onRemove("", "p1");
    expect(snapshots.at(-1)).toEqual({ hostKey: "srv_gpu", ids: ["srv_gpu:p1"] });
    expect(upserts.at(-1)).toEqual({ hostKey: "srv_gpu", id: "srv_gpu:p2" });
    expect(removes.at(-1)).toEqual({ hostKey: "srv_gpu", id: "srv_gpu:p1" });

    sub.release();
    expect(releasePrimary).toHaveBeenCalledTimes(2);
    expect(peerRelease).toHaveBeenCalledOnce();
  });
});

describe("providers.subscribe renewal", () => {
  it("renews on error and fires onRestored after offline start and reconnect snapshots", () => {
    type EventObserver = {
      snapshot?: () => void;
      update?: (msg: unknown) => void;
      error?: (err: unknown) => void;
    };
    const observers: EventObserver[] = [];
    const statusListeners = new Set<(state: { status: string }) => void>();
    const release = vi.fn(async () => {});
    const observeEvents = vi.fn(() => ({
      ready: Promise.resolve(),
      subscribe: (observer: EventObserver) => {
        observers.push(observer);
        return vi.fn();
      },
      release,
    }));
    const daemon = {
      isConnected: false,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    } as unknown as DaemonClient;
    const client = createRenDaemonClient({
      daemon,
      api: {
        config: {} as RenApi["config"],
        agents: { ref: vi.fn() },
        providers: {} as RenApi["providers"],
        observeEvents,
      } as unknown as RenApi,
      projectsHost: {} as ProjectsHost,
      confirmLocalThread: vi.fn(async () => {}),
      mergeLocalOptions: vi.fn(() => ({ options: {} })),
      upsertLocalThread: vi.fn(),
    });

    const onUpdate = vi.fn();
    const onRestored = vi.fn();
    const unsub = client.providers.subscribe(onUpdate, { onRestored });

    expect(observeEvents).toHaveBeenCalledWith(["providers_snapshot_update"]);
    must(observers[0]).snapshot?.();
    expect(onRestored).toHaveBeenCalledTimes(1);

    must(observers[0]).update?.({
      type: "providers_snapshot_update",
      payload: { entries: [] },
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);

    must(observers[0]).snapshot?.();
    expect(onRestored).toHaveBeenCalledTimes(2);

    must(observers[0]).error?.(new Error("dropped"));
    for (const listener of statusListeners) listener({ status: "connected" });
    expect(observeEvents).toHaveBeenCalledTimes(2);
    must(observers[1]).snapshot?.();
    expect(onRestored).toHaveBeenCalledTimes(3);

    unsub();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("re-evaluates fallback subagent titles when locale changes and honors explicit translators", async () => {
    const info = toHarnessSubagentInfo({
      id: "sub_1",
      title: null,
      description: null,
      status: "running",
      createdAt: "2026-12-26T00:00:00.000Z",
    });
    expect(info.title).toBe("Subagent");

    await setLocale("en-XA", "en");
    try {
      expect(info.title).toBe(t("locations.daemon.subagentFallback"));
      expect(info.title).not.toBe("Subagent");
    } finally {
      await setLocale("en", "en");
    }
    expect(info.title).toBe("Subagent");

    const custom = createTranslator({
      locale: "ja",
      catalog: { "locations.daemon.subagentFallback": "サブエージェント" },
    });
    expect(
      toHarnessSubagentInfo(
        {
          id: "sub_2",
          title: null,
          description: null,
          status: "running",
          createdAt: "2026-12-26T00:00:00.000Z",
        },
        custom,
      ).title,
    ).toBe("サブエージェント");
  });
});
