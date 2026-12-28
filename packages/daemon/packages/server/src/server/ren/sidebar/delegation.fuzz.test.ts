import { join } from "node:path";
import {
  REN_PLUGIN_RPC_SCHEMAS,
  SidebarControllerSchema,
  SidebarReplySchema,
  SidebarRequestSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import { MAX_FOLDER_NAME_LEN } from "@ren/protocol/ren/sidebar";
import { expect, it, vi } from "vitest";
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
