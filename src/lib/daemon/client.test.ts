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
import { asHostId } from "./hostRef";
import { createHostRouting } from "./hostRouting";
import type { ProjectsHost } from "./projects";
import { fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";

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
