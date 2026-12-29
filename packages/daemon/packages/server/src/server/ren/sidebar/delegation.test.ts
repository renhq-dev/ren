import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SidebarControllerSchema,
  SidebarPoliciesSchema,
  SidebarReplySchema,
  SidebarRequestSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import * as files from "../json-file.js";
import { createSidebarDelegation, decideAttachment, decideOutgoing } from "./delegation.js";
import { createSidebarStore } from "./store.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ren-sidebar-delegation-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

const idle = {
  inboundControllerId: null,
  inboundConnected: false,
  peerPolicies: {},
};
const bound = { ...idle, inboundControllerId: "a" };
const active = { ...bound, inboundConnected: true };
function restart() {
  return createSidebarDelegation(createSidebarStore(join(dir, "sidebar.json")), dir, vi.fn());
}

it("defaults outgoing control to unbound hosts and honors pairwise overrides", () => {
  expect(decideOutgoing(idle, "b", false)).toBe("start");
  expect(decideOutgoing(idle, "b", true)).toBe("keep");
  expect(decideOutgoing({ ...idle, peerPolicies: { b: false } }, "b", true)).toBe("release");
  for (const authority of [bound, active]) {
    expect(decideOutgoing(authority, "b", false)).toBe("keep");
    expect(decideOutgoing(authority, "b", true)).toBe("release");
    expect(decideOutgoing({ ...authority, peerPolicies: { b: true } }, "b", false)).toBe("start");
  }
});

it("breaks pending reciprocal ties by ID and protects established control", () => {
  expect(decideAttachment(idle, "b")).toBe("allow");
  expect(decideAttachment(idle, "b", { selfId: "a", connected: false })).toBe("cycle");
  expect(decideAttachment(idle, "b", { selfId: "c", connected: false })).toBe("allow");
  expect(decideAttachment(idle, "b", { selfId: "c", connected: true })).toBe("cycle");
  expect(decideAttachment({ ...idle, peerPolicies: { b: true } }, "b")).toBe("cycle");
  expect(decideAttachment({ ...idle, peerPolicies: { c: true, b: false } }, "b")).toBe("allow");
  expect(decideAttachment(bound, "b")).toBe("allow");
  expect(decideAttachment(active, "b")).toBe("busy");
  expect(decideAttachment(active, "a")).toBe("allow");
});

it("ignores an attachment cancelled before it can claim control", async () => {
  const peer = restart();
  const controller = new AbortController();
  const attaching = peer.attach("primary", {
    caller: {},
    signal: controller.signal,
    push: async () => undefined,
  });
  controller.abort();
  await attaching;
  await expect(readFile(join(dir, "sidebar-outbox.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await peer.run({ kind: "organize", threadId: "thread", pinned: true });
  expect(await peer.getDelegationStatus()).toMatchObject({
    inboundControllerId: null,
  });
});

it.each([null, "old"])(
  "restores the previous binding %s when cancelled during the write",
  async (previous) => {
    const file = join(dir, "sidebar-outbox.json");
    if (previous) await writeFile(file, JSON.stringify({ controllerId: previous }));
    const peer = restart();
    const controller = new AbortController();
    const write = files.writeJsonAtomic;
    vi.spyOn(files, "writeJsonAtomic").mockImplementationOnce(async (...args) => {
      await write(...args);
      controller.abort();
    });
    const release = await peer.attach("new", {
      caller: {},
      signal: controller.signal,
      push: vi.fn(),
    });
    expect(release).toBeUndefined();
    for (const instance of [peer, restart()]) {
      expect(await instance.getDelegationStatus()).toMatchObject({
        inboundControllerId: previous,
        inboundConnected: false,
      });
    }
  },
);

it("retains only the controller from legacy state and allows immediate replacement", async () => {
  const file = join(dir, "sidebar-outbox.json");
  await writeFile(file, JSON.stringify({ controllerId: "old", entries: [{ seq: 1 }] }));
  const peer = restart();
  expect(await peer.run()).toMatchObject({ error: expect.stringMatching(/offline/i) });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ controllerId: "old" });
  await peer.attach("new", { caller: {}, signal: new AbortController().signal, push: vi.fn() });
  expect(await restart().getDelegationStatus()).toMatchObject({
    inboundControllerId: "new",
    inboundConnected: false,
  });
});

it("returns to local tools without taking control of the former primary", async () => {
  const peer = restart();
  const release = await peer.attach("primary", {
    caller: {},
    signal: new AbortController().signal,
    push: vi.fn(),
  });
  release?.();
  await expect(peer.releaseController("other")).rejects.toThrow(/controller/);
  await peer.releaseController("primary");
  const local = restart();
  expect(await local.getDelegationStatus()).toEqual({
    ...idle,
    controlledPeers: [],
    peerPolicies: { primary: false },
  });
  expect(await local.run({ kind: "organize", threadId: "child", pinned: true })).toMatchObject({
    pinned: true,
  });
  expect(await restart().run()).toMatchObject({ pinnedIds: ["child"] });
});

it("fails an interrupted request without retrying or writing locally", async () => {
  const peer = restart();
  const controller = new AbortController();
  const push = vi.fn(async () => controller.abort());
  await peer.attach("primary", { caller: {}, signal: controller.signal, push });
  const result = await peer.run({ kind: "organize", threadId: "child", pinned: true });
  expect(result).toMatchObject({ error: expect.stringMatching(/offline/i) });
  expect(push).toHaveBeenCalledOnce();
  await expect(readFile(join(dir, "sidebar.json"))).rejects.toMatchObject({ code: "ENOENT" });
  await peer.setPeerControl({ peerId: "primary", enabled: true });
  expect(await restart().getDelegationStatus()).toMatchObject({ inboundControllerId: null });
});

it("times out a lost reply once and ignores it during the next request", async () => {
  const peer = restart();
  const sent = Promise.withResolvers<string>();
  const next = Promise.withResolvers<string>();
  const push = vi.fn(async ({ requestId }: { requestId: string }) => {
    (push.mock.calls.length === 1 ? sent : next).resolve(requestId);
  });
  const caller = {};
  await peer.attach("primary", { caller, signal: new AbortController().signal, push });
  vi.useFakeTimers();
  const timers = vi.spyOn(globalThis, "setTimeout");
  const first = peer.run();
  const requestId = await sent.promise;
  expect(timers.mock.results[0]?.value.hasRef()).toBe(false);
  await vi.advanceTimersByTimeAsync(10000);
  expect(await first).toMatchObject({ error: expect.stringMatching(/did not respond/i) });
  expect(push).toHaveBeenCalledOnce();
  const second = peer.run();
  const current = await next.promise;
  peer.reply({ requestId, result: { error: "late" } }, caller);
  peer.reply({ requestId: current, result: { error: "current" } }, caller);
  expect(await second).toEqual({ error: "current" });
});

it("rejects unsafe keys before applying a peer request", () => {
  for (const threadId of ["__proto__", "primary:constructor", "prototype", "a:b:c"]) {
    const operation = { kind: "organize", threadId, pinned: true };
    expect(SidebarRequestSchema.safeParse({ requestId: randomUUID(), operation }).success).toBe(
      false,
    );
  }
});

it("keeps explicit decisions across restarts and rejects a reverse attachment while offline", async () => {
  const before = restart();
  await before.setPeerControl({ peerId: "peer", enabled: true });
  await before.setPeerControl({ peerId: "routing", enabled: false });
  const after = restart();
  expect(await after.getDelegationStatus()).toEqual({
    inboundControllerId: null,
    inboundConnected: false,
    controlledPeers: [],
    peerPolicies: { peer: true, routing: false },
  });
  const controller = {
    caller: {},
    signal: new AbortController().signal,
    push: async () => undefined,
  };
  await expect(after.attach("peer", controller)).rejects.toThrow(/cycle/);
  await after.setPeerControl({ peerId: "peer", enabled: false });
  const release = await after.attach("peer", controller);
  release?.();
  await after.setPeerControl({ peerId: "peer", enabled: true });
  expect(await restart().getDelegationStatus()).toMatchObject({ inboundControllerId: null });
});

it("rejects oversized delegation fields and keeps policy files readable at capacity", async () => {
  const long = "x".repeat(257);
  expect(SidebarControllerSchema.safeParse({ controllerId: long }).success).toBe(false);
  const policies = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [i, true]));
  expect(SidebarPoliciesSchema.safeParse({ ...policies, extra: false }).success).toBe(false);
  await writeFile(join(dir, "sidebar-delegation-policy.json"), JSON.stringify(policies));
  await expect(restart().setPeerControl({ peerId: "extra", enabled: true })).rejects.toThrow(
    ZodError,
  );
  expect((await restart().getDelegationStatus()).peerPolicies).toEqual(policies);
  const requestId = randomUUID();
  for (const operation of [
    { kind: "organize", threadId: long.repeat(2) },
    { kind: "organize", threadId: "a:b", folder: long },
    { kind: "folder", action: "create", name: long },
    { kind: "folder", action: "delete", folder: long },
  ]) {
    expect(SidebarRequestSchema.safeParse({ requestId, operation }).success).toBe(false);
  }
  const view = { rev: 1, folders: [], pinnedIds: [], unreadIds: [], agentFolders: {} };
  for (const result of [
    { error: long.repeat(32) },
    { rev: 1, created: true, folder: { id: "id", name: long } },
    { ...view, folders: [{ id: long, name: "name" }] },
    { ...view, pinnedIds: [long.repeat(2)] },
    { ...view, unreadIds: Array<string>(10001).fill("a") },
    { ...view, agentFolders: { "a:b:c": "id" } },
  ]) {
    expect(SidebarReplySchema.safeParse({ requestId, result }).success).toBe(false);
  }
});

function link() {
  const client = new DaemonClient({ url: "ws://localhost" });
  const release = vi.fn(async () => undefined);
  const subscriptionId = randomUUID();
  const subscribe = vi.fn<ReturnType<DaemonClient["observePluginRpc"]>["subscribe"]>(() => vi.fn());
  vi.spyOn(client, "observePluginRpc").mockReturnValue({
    subscriptionId,
    ready: Promise.resolve({ requestId: randomUUID(), subscriptionId }),
    closed: new Promise<never>(() => {}),
    subscribe,
    release,
  });
  const reply = vi.spyOn(client, "invokePluginRpc").mockResolvedValue(null);
  function emit(event: unknown) {
    const observer = subscribe.mock.calls[0]?.[0];
    if (!observer) throw new Error("Missing subscription");
    observer.update({ type: "plugin.rpc.event", payload: { subscriptionId, event } });
  }
  return { client, release, reply, emit };
}

it("releases a replaced peer subscription and ignores the old disconnect", async () => {
  const primary = restart();
  const first = link();
  const second = link();
  const disconnect = primary.connect("primary", "peer", first.client);
  await primary.getDelegationStatus();
  first.emit("attached");
  const close = primary.connect("primary", "peer", second.client);
  expect(first.release).toHaveBeenCalledOnce();
  await primary.getDelegationStatus();
  second.emit("attached");
  disconnect();
  expect((await primary.getDelegationStatus()).controlledPeers).toEqual(["peer"]);
  close();
  expect(second.release).toHaveBeenCalledOnce();
});

it("serializes reads through reply completion and drops queued work on disconnect", async () => {
  const store = createSidebarStore(join(dir, "sidebar.json"));
  const read = vi.spyOn(store, "read");
  const primary = createSidebarDelegation(store, dir, vi.fn());
  const peer = link();
  const blocked = Promise.withResolvers<void>();
  peer.reply.mockReturnValueOnce(blocked.promise);
  const close = primary.connect("primary", "peer", peer.client);
  await primary.getDelegationStatus();
  peer.emit("attached");
  const send = () => peer.emit({ requestId: randomUUID(), operation: null });
  send();
  send();
  await vi.waitFor(() => expect(peer.reply).toHaveBeenCalledOnce());
  expect(read).toHaveBeenCalledOnce();
  blocked.resolve();
  await vi.waitFor(() => expect(peer.reply).toHaveBeenCalledTimes(2));
  send();
  close();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(read).toHaveBeenCalledTimes(2);
});
