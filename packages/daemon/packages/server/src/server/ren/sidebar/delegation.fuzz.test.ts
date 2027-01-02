import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  REN_PLUGIN_RPC_SCHEMAS,
  SidebarControllerSchema,
  SidebarReplySchema,
  SidebarRequestSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import { MAX_FOLDER_NAME_LEN } from "@ren/protocol/ren/sidebar";
import { expect, it, onTestFinished, vi } from "vitest";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import * as files from "../json-file.js";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import { createSidebarDelegation } from "./delegation.js";
import { applyMutation, sidebarView } from "./operations.js";
import { createSidebarStore } from "./store.js";
import { createSidebarTools } from "./tools.js";

it("keeps local writes separate through repeated delegation, lost replies and releases", async () => {
  const dir = await tempDir();
  const local = createSidebarStore(join(dir, "local.json"));
  const primary = createSidebarStore(join(dir, "primary.json"));
  const peer = createSidebarDelegation(local, dir, vi.fn());
  const [view, organize, folder] = createSidebarTools(peer.run);
  if (!view || !organize || !folder) throw new Error("Missing sidebar tools");
  const context = { agentId: "thread", signal: new AbortController().signal };
  const pick = seededPick(0x51db);
  let previous = "00000000-0000-4000-8000-000000000000";
  for (let i = 0; i < 16; i++) {
    const id = pick(["a", "b", "primary-1"]);
    const controller = new AbortController();
    let interrupt = false;
    const stale = new AbortController();
    if (pick([true, false]))
      await peer.attach(id, { caller: stale, signal: stale.signal, push: vi.fn() });
    await peer.attach(id, {
      caller: controller,
      signal: controller.signal,
      async push(input) {
        const { requestId, operation } = SidebarRequestSchema.parse(input);
        peer.reply({ requestId: previous, result: { error: "late" } }, controller);
        peer.reply({ requestId, result: { error: "wrong socket" } }, pick([stale, {}]));
        previous = requestId;
        if (interrupt) {
          controller.abort();
          return;
        }
        const result = operation
          ? await primary.mutate((state) => applyMutation(state, operation))
          : sidebarView(await primary.read());
        peer.reply(SidebarReplySchema.parse({ requestId, result }), controller);
      },
    });
    stale.abort();
    await expect(peer.releaseController(id)).rejects.toThrow(/controller/);
    await expect(
      peer.attach("other", { caller: {}, signal: controller.signal, push: vi.fn() }),
    ).rejects.toThrow(/controller/);
    const name = pick([
      "  ",
      "界",
      "x".repeat(MAX_FOLDER_NAME_LEN),
      "x".repeat(MAX_FOLDER_NAME_LEN + 1),
      " 🌿 ",
    ]);
    const created = await folder.execute({ action: "create", name }, context);
    expect(Boolean(created.isError)).toBe(!name.trim() || name.trim().length > MAX_FOLDER_NAME_LEN);
    const pinned = pick([true, false]);
    const mutation = await organize.execute({ pinned }, context);
    expect(mutation.structuredContent).toMatchObject({ threadId: "thread", pinned });
    expect((await view.execute({}, context)).structuredContent).toEqual(
      sidebarView(await primary.read()),
    );
    const before = await primary.read();
    interrupt = true;
    const pending = organize.execute({ pinned: !pinned }, context);
    const queued = view.execute({}, context);
    for (const response of await Promise.all([pending, queued])) {
      expect(response.isError).toBe(true);
      expect(response.text).toMatch(/offline/i);
    }
    expect(await primary.read()).toEqual(before);
    expect((await local.read()).rev).toBe(0);
    await expect(peer.releaseController("other")).rejects.toThrow(/controller/);
    const released = pick([true, false]);
    if (released) await peer.releaseController(id);
    const read = await view.execute({}, context);
    expect(Boolean(read.isError)).toBe(!released);
    expect(read.structuredContent).toEqual(released ? sidebarView(await local.read()) : undefined);
  }
  const { inboundControllerId } = await peer.getDelegationStatus();
  if (inboundControllerId) await peer.releaseController(inboundControllerId);
  expect((await organize.execute({ pinned: true }, context)).isError).toBeUndefined();
  expect((await local.read()).pinnedIds).toEqual(["thread"]);
});

it("agrees on controller IDs and rejects incomplete requests and replies", () => {
  const rpc = REN_PLUGIN_RPC_SCHEMAS["ren-sidebar"];
  const pick = seededPick(0x51dc);
  for (const peerId of ["", "a:b", "two words", "a\n", "__proto__", "prototype", "constructor"]) {
    const input = { controllerId: peerId };
    expect(SidebarControllerSchema.safeParse(input).success).toBe(false);
    expect(rpc["release-controller"].input.safeParse(input).success).toBe(false);
    expect(rpc["set-peer-control"].input.safeParse({ peerId, enabled: true }).success).toBe(false);
  }
  for (let i = 0; i < 24; i++) {
    const requestId = pick(["bad", null, "00000000-0000-4000-8000-000000000000"]);
    const operation = pick([{}, { kind: "organize" }, { kind: "folder", action: "move" }]);
    expect(SidebarRequestSchema.safeParse({ requestId, operation }).success).toBe(false);
    expect(SidebarReplySchema.safeParse({ requestId, result: operation }).success).toBe(false);
  }
});

it("restores the last durable controller across cancelled attachments and restarts", async () => {
  const dir = await tempDir();
  const file = join(dir, "sidebar-outbox.json");
  const store = createSidebarStore(join(dir, "sidebar.json"));
  const restart = () => createSidebarDelegation(store, dir, vi.fn());
  const pick = seededPick(0x51dd);
  const write = files.writeJsonAtomic;
  const spy = vi.spyOn(files, "writeJsonAtomic");
  onTestFinished(() => spy.mockRestore());
  const peer = restart();
  let previous: string | null = null;
  for (let i = 0; i < 24; i++) {
    const id = `controller-${i}`;
    const controller = new AbortController();
    const timing = pick(["before", "queued", "writing", "attached"]);
    if (timing === "before") controller.abort();
    if (timing === "writing") {
      spy.mockImplementationOnce(async (...args) => {
        await write(...args);
        controller.abort();
      });
    }
    const pending = peer.attach(id, { caller: {}, signal: controller.signal, push: vi.fn() });
    if (timing === "queued") controller.abort();
    const release = await pending;
    expect(Boolean(release)).toBe(timing === "attached");
    if (timing === "attached") {
      controller.abort();
      previous = id;
    }
    if (previous && pick([true, false])) {
      await peer.releaseController(previous);
      previous = null;
    }
    const binding = await readFile(file, "utf8").catch((error: unknown) => {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
      return undefined;
    });
    expect(binding === undefined ? undefined : JSON.parse(binding)).toEqual(
      previous ? { controllerId: previous } : undefined,
    );
    for (const instance of [peer, restart()]) {
      expect(await instance.getDelegationStatus()).toMatchObject({
        inboundControllerId: previous,
        inboundConnected: false,
      });
    }
  }
});

it("releases replaced connections exactly once despite stale disconnects and events", async () => {
  const dir = await tempDir();
  const peer = createSidebarDelegation(createSidebarStore(join(dir, "sidebar.json")), dir, vi.fn());
  const pick = seededPick(0x51de);
  const client = new DaemonClient({ url: "ws://localhost" });
  onTestFinished(() => client.close());
  const observe = vi.spyOn(client, "observePluginRpc");
  const links = [];
  for (let i = 0; i < 18; i++) {
    const peerId = pick(["a", "b"]);
    const subscriptionId = String(i);
    const release = vi.fn(async () => undefined);
    const subscribe = vi.fn<ReturnType<DaemonClient["observePluginRpc"]>["subscribe"]>(() =>
      vi.fn(),
    );
    observe.mockReturnValueOnce({
      subscriptionId,
      ready: Promise.resolve({ requestId: subscriptionId, subscriptionId }),
      closed: new Promise<never>(() => {}),
      release,
      subscribe,
    });
    const disconnect = peer.connect("primary", peerId, client);
    await peer.getDelegationStatus();
    const observer = subscribe.mock.calls[0]?.[0];
    if (!observer) throw new Error("Missing observer");
    const attach = () =>
      observer.update({ type: "plugin.rpc.event", payload: { subscriptionId, event: "attached" } });
    links.push({ peerId, disconnect, release, attach });
    const active = new Map(links.map((link) => [link.peerId, link]));
    const stale = links.filter((link) => active.get(link.peerId) !== link);
    if (stale.length) {
      const old = pick(stale);
      old.attach();
      old.disconnect();
    }
    attach();
    expect((await peer.getDelegationStatus()).controlledPeers.sort()).toEqual(
      [...active.keys()].sort(),
    );
    for (const old of stale) expect(old.release).toHaveBeenCalledOnce();
  }
  for (const link of links) {
    link.disconnect();
    expect(link.release).toHaveBeenCalledOnce();
  }
  expect((await peer.getDelegationStatus()).controlledPeers).toEqual([]);
});

it("rejects multiply qualified threads in both directions", () => {
  const pick = seededPick(0x51df);
  const requestId = "00000000-0000-4000-8000-000000000001";
  for (let i = 0; i < 32; i++) {
    const threadId = Array.from({ length: pick([3, 4, 8]) }, () => pick(["a", "b", "thread"])).join(
      ":",
    );
    const operation = { kind: "organize", threadId, pinned: true };
    const result = { threadId, folder: null, pinned: true, unread: false, detached: false, rev: 1 };
    expect(SidebarRequestSchema.safeParse({ requestId, operation }).success).toBe(false);
    expect(SidebarReplySchema.safeParse({ requestId, result }).success).toBe(false);
  }
});
