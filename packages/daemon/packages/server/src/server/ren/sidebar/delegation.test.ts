import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SidebarRequestSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSidebarDelegation, decideAttachment, decideOutgoing } from "./delegation.js";
import { createSidebarStore } from "./store.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ren-sidebar-delegation-"));
});
afterEach(async () => {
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
    signal: controller.signal,
    push: async () => undefined,
  });
  controller.abort();
  await attaching;
  await peer.run({ kind: "organize", threadId: "thread", pinned: true });
  expect(await peer.getDelegationStatus()).toMatchObject({
    inboundControllerId: null,
  });
});

it("retains only the controller from legacy state and allows immediate replacement", async () => {
  const file = join(dir, "sidebar-outbox.json");
  await writeFile(file, JSON.stringify({ controllerId: "old", entries: [{ seq: 1 }] }));
  const peer = restart();
  expect(await peer.run()).toMatchObject({ error: expect.stringMatching(/offline/i) });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ controllerId: "old" });
  await peer.attach("new", { signal: new AbortController().signal, push: vi.fn() });
  expect(await restart().getDelegationStatus()).toMatchObject({
    inboundControllerId: "new",
    inboundConnected: false,
  });
});

it("returns to local tools without taking control of the former primary", async () => {
  const peer = restart();
  const release = await peer.attach("primary", {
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
  await peer.attach("primary", { signal: controller.signal, push });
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
  await peer.attach("primary", { signal: new AbortController().signal, push });
  vi.useFakeTimers();
  const first = peer.run();
  const requestId = await sent.promise;
  await vi.advanceTimersByTimeAsync(10000);
  expect(await first).toMatchObject({ error: expect.stringMatching(/did not respond/i) });
  expect(push).toHaveBeenCalledOnce();
  const second = peer.run();
  const current = await next.promise;
  peer.reply({ requestId, result: { error: "late" } });
  peer.reply({ requestId: current, result: { error: "current" } });
  expect(await second).toEqual({ error: "current" });
});

it("rejects unsafe keys before applying a peer request", () => {
  for (const threadId of ["__proto__", "primary:constructor", "prototype"]) {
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
