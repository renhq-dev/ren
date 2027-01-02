import type { RenWorkspace } from "@ren/client";
import { parseHostTarget } from "@ren/protocol/host-target";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  asHostId,
  asRawId,
  contentHostAttr,
  contentHostId,
  optionalContentHostAttr,
  relativeHost,
  crossHostLabel,
  effectiveMultiHost,
  formatHostTargetLabel,
  hostDisplayLabel,
  hostTargetDetail,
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
  type RegistrationId,
  type RegistrationIdInput,
  type HostKeyInput,
  type HostIdInput,
  type RawIdInput,
} from "./hostRef";
import { createHostRouting } from "./hostRouting";
import type { createDaemonStore } from "./daemon";
import type { RenDaemonClient, RoutedRenDaemonClient } from "./client";
import { fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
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
  it("separates registrations, raw peer IDs and routed keys at client boundaries", () => {
    expectTypeOf<RegistrationId>().not.toExtend<HostIdInput | HostKeyInput | RawIdInput>();
    expectTypeOf<HostId>().not.toExtend<RegistrationIdInput>();
    expectTypeOf<HostKey>().not.toExtend<RegistrationIdInput>();
    expectTypeOf<RawId>().not.toExtend<RegistrationIdInput>();
    expectTypeOf<RenDaemonClient>().not.toExtend<RoutedRenDaemonClient>();
    expectTypeOf<RoutedRenDaemonClient>().not.toExtend<RenDaemonClient>();
    type PeerRef = Parameters<RenDaemonClient["threads"]["ref"]>[0];
    type RoutedRef = Parameters<RoutedRenDaemonClient["threads"]["ref"]>[0];
    expectTypeOf<RenDaemonClient["threads"]>().not.toExtend<RoutedRenDaemonClient["threads"]>();
    expectTypeOf<HostKey>().not.toExtend<PeerRef>();
    expectTypeOf<RawId>().toExtend<PeerRef>();
    expectTypeOf<RawId>().not.toExtend<RoutedRef>();
    expectTypeOf<HostKey>().toExtend<RoutedRef>();
    expectTypeOf<HostKey>().not.toExtend<Parameters<RenDaemonClient["sendMessage"]>[0]>();
    expectTypeOf<HostKey>().not.toExtend<Parameters<RenDaemonClient["killTerminal"]>[0]>();
    expectTypeOf<RegistrationId>().not.toExtend<Parameters<typeof toHostKey>[0]>();
  });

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

  it("normalizes known self without guessing explicit sender identity during boot", () => {
    expect(relativeHost(" srv_mac ", "srv_mac")).toBeNull();
    expect(relativeHost("srv_gpu", null)).toBe("srv_gpu");
    expect(parseHostKey(toHostKey("srv_gpu", "a:1", "srv_mac"))).toEqual({
      hostId: "srv_gpu",
      rawId: "a:1",
    });
    const sender = { senderId: "a", senderServerId: "srv_mac" };
    expect(senderThreadKey(sender, "srv_gpu", null)).toBeNull();
    expect(senderThreadKey(sender, "srv_gpu", "srv_mac")).toBe("a");
    expect(senderThreadKey(sender, null, "srv_gpu")).toBe("srv_mac:a");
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

  it("picks the cleanest display label for a host and normalizes raw targets", () => {
    expect(hostDisplayLabel({ label: "Studio", targetDescription: "ssh studio" })).toBe("Studio");
    expect(
      hostDisplayLabel({
        label: " ",
        hostname: "build-mini",
        targetDescription: "wss://build-mini.tail7d459a.ts.net:5173",
      }),
    ).toBe("build-mini");
    expect(hostDisplayLabel({ label: " ", targetDescription: "ssh gpu-1" })).toBe("gpu-1");
    expect(
      hostDisplayLabel({
        label: null,
        targetDescription: "wss://hectors-macbook-pro.tail7d459a.ts.net:5173",
      }),
    ).toBe("hectors-macbook-pro");
    expect(hostDisplayLabel({ label: null, targetDescription: "", serverId: "srv_gpu" })).toBe(
      "srv_gpu",
    );
  });

  it.each([
    ["wss://hectors-macbook-pro.tail7d459a.ts.net:5173", "hectors-macbook-pro"],
    ["ws://hectors-macbook-pro.tail7d459a.ts.net:5173/ws", "hectors-macbook-pro"],
    ["https://staging.example.com/ws", "staging.example.com"],
    ["http://dev.internal:8080/api?x=1", "dev.internal"],
    ["tcp://buildbox:6768", "buildbox"],
    ["ssh://ml@gpu-box:22", "gpu-box"],
    ["ssh ml@gpu-box", "gpu-box"],
    ["SSH   deploy@build-box.local", "build-box"],
    [parseHostTarget("ssh://deploy@build-box").description, "build-box"],
    [parseHostTarget("ssh://deploy@build-box:2222").description, "build-box"],
    [parseHostTarget("ssh://deploy@build-box:2222?daemonPort=7777").description, "build-box"],
    [parseHostTarget("unix:///tmp/ren.sock").description, "/tmp/ren.sock"],
    [parseHostTarget("unix:///tmp/ren2.sock").description, "/tmp/ren2.sock"],
    [parseHostTarget("pipe://\\\\.\\pipe\\ren-daemon").description, "ren-daemon"],
    [parseHostTarget("pipe://\\\\.\\pipe\\ren-daemon-2").description, "ren-daemon-2"],
    ["pipe://ren-box", "ren-box"],
    ["custom://foo/bar", "custom://foo/bar"],
    ["foo:bar/baz", "foo:bar/baz"],
    ["mini.local:6768", "mini"],
    ["10.0.0.5:6768", "10.0.0.5"],
    ["wss://[fd7a:115c:a1e0::1]:5173/ws", "fd7a:115c:a1e0::1"],
    ["buildbox", "buildbox"],
    ["wss://", "wss://"],
    ["unix://", "unix://"],
    ["pipe://", "pipe://"],
    ["  ", ""],
    [null, ""],
  ])("formats raw host target %j as %j", (raw, expected) => {
    expect(formatHostTargetLabel(raw)).toBe(expected);
  });

  it("exposes raw target detail only when hostDisplayLabel normalized targetDescription", () => {
    const tailscale = "wss://hectors-macbook-pro.tail7d459a.ts.net:5173";
    const sshDaemon = parseHostTarget("ssh://deploy@build-box:2222?daemonPort=7777").description;
    const unixTarget = parseHostTarget("unix:///tmp/ren.sock").description;
    const pipeTarget = parseHostTarget("pipe://\\\\.\\pipe\\ren-daemon").description;
    expect(hostTargetDetail({ label: null, targetDescription: tailscale })).toBe(tailscale);
    expect(hostTargetDetail({ label: null, targetDescription: sshDaemon })).toBe(sshDaemon);
    expect(hostTargetDetail({ label: null, targetDescription: unixTarget })).toBe(unixTarget);
    expect(hostTargetDetail({ label: null, targetDescription: pipeTarget })).toBe(pipeTarget);
    expect(hostTargetDetail({ label: "MacBook Pro", targetDescription: tailscale })).toBeNull();
    expect(hostTargetDetail({ hostname: "mbp", targetDescription: tailscale })).toBeNull();
    expect(hostTargetDetail({ label: null, targetDescription: "buildbox" })).toBeNull();
    expect(hostTargetDetail({ label: null, targetDescription: "custom://foo/bar" })).toBeNull();
    expect(hostTargetDetail({ label: null, targetDescription: " " })).toBeNull();
  });

  it("gates single-host silence while keeping remote and cross-host targets visible", () => {
    expect(effectiveMultiHost(null, false)).toBe(false);
    expect(effectiveMultiHost(undefined, false, null)).toBe(false);
    expect(effectiveMultiHost("srv_gpu", false)).toBe(true);
    expect(effectiveMultiHost(null, false, "srv_gpu")).toBe(true);
    expect(effectiveMultiHost(null, true)).toBe(true);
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

      void routing.getClientForThread(k)?.sendMessage(k, "hello");
      void routed.fetchThread(k);
      routed.threads.ref(k);
      void routed.listSkills({ threadId: k, harnessId: "codex" });
      void routed.listSkills({ harnessId: "codex", model: "gpt", cwd: "/" });
      void routed.searchThreadTimeline({ threadId: k, query: "x" });
      void daemon.renameThread(k, "x");
      daemon.setSelectedId(k);

      // @ts-expect-error RawId cannot be passed to routed sendAgentMessage
      void routing.getClientForThread(k)?.sendMessage(r, "hello");
      // @ts-expect-error HostId cannot be passed to routed sendAgentMessage
      void routed.sendMessage(h, "hello");
      // @ts-expect-error RawId cannot be passed to routed fetchAgent
      void routed.fetchThread(r);
      // @ts-expect-error RawId cannot be passed to routed agents.ref
      routed.threads.ref(r);
      // @ts-expect-error RawId cannot be passed to routed listSkills
      void routed.listSkills({ threadId: r, harnessId: "codex" });
      const mixedSkillSource = { harnessId: "codex", model: "gpt", cwd: "/", threadId: r };
      // @ts-expect-error draft-shaped payload with RawId threadId cannot be passed to routed listSkills
      void routed.listSkills(mixedSkillSource);
      // @ts-expect-error RawId cannot be passed to routed searchAgentTimeline
      void routed.searchThreadTimeline({ threadId: r, query: "x" });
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
      connection: () => ({ primaryClient: primary, client: routing.createRoutedClient(primary) }),
      connected: () => true,
      primaryContext: () => ({
        projects: [],
        locations: [],
        profiles: fakeProfiles(),
        alternateAccounts: [],
      }),
    });

    expect(routing.getHostContext("srv_mac")).toMatchObject({ hostId: null, serverId: "srv_mac" });
    expect(routing.getHostContext("srv_gpu")).toMatchObject({
      hostId: "srv_gpu",
      serverId: "srv_gpu",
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
    closest: () => (hostId === null ? null : { getAttribute: () => hostId }),
  });

  it("treats an explicit empty host scope as this host", () => {
    expect(contentHostId(at(""))).toBeNull();
    expectTypeOf(contentHostAttr).parameter(0).toEqualTypeOf<HostIdInput | null>();
    expectTypeOf(contentHostAttr).returns.toEqualTypeOf<string>();
    expect([null, "srv_gpu"].map(contentHostAttr)).toEqual(["", "srv_gpu"]);
    expect([null, "srv_gpu", undefined].map(optionalContentHostAttr)).toEqual([
      "",
      "srv_gpu",
      undefined,
    ]);
  });

  it("reads a remote scope's host and leaves content outside every scope unresolved", () => {
    expect(contentHostId(at("srv_gpu"))).toBe("srv_gpu");
    expect(contentHostId(at(null))).toBeUndefined();
    expect(contentHostId(null)).toBeUndefined();
  });
});
