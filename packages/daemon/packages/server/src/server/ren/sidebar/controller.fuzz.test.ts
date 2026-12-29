import { join } from "node:path";
import { SidebarReplySchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { normalizeSidebarState } from "@ren/protocol/ren/sidebar";
import { expect, it, onTestFinished, vi } from "vitest";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import { controlSidebar } from "./controller.js";
import type { SidebarMutation } from "./operations.js";
import { createSidebarStore } from "./store.js";

async function connect() {
  const file = join(await tempDir(), "sidebar.json");
  const store = createSidebarStore(file);
  const client = new DaemonClient({ url: "ws://localhost" });
  onTestFinished(() => client.close());
  const subscriptionId = "control";
  const subscribe = vi.fn<ReturnType<DaemonClient["observePluginRpc"]>["subscribe"]>(() => vi.fn());
  const release = vi.fn(async () => undefined);
  vi.spyOn(client, "observePluginRpc").mockReturnValue({
    subscriptionId,
    ready: Promise.resolve({ subscriptionId, requestId: "open" }),
    closed: new Promise<never>(() => {}),
    subscribe,
    release,
  });
  const replies: unknown[] = [];
  let received = Promise.withResolvers<void>();
  vi.spyOn(client, "invokePluginRpc").mockImplementation(async (_, method, input) => {
    if (method === "reply") {
      replies.push(input);
      received.resolve();
    }
  });
  const closed = vi.fn();
  const control = controlSidebar(store, "primary", "peer", client, closed);
  onTestFinished(control.release);
  const observer = subscribe.mock.calls[0]?.[0];
  if (!observer) throw new Error("Missing controller subscription");
  const emit = (event: unknown) =>
    observer.update({ type: "plugin.rpc.event", payload: { subscriptionId, event } });
  emit("attached");
  let seq = 0;
  async function batch(operations: (SidebarMutation | null)[]) {
    const ids = operations.map((operation) => {
      const requestId = "00000000-0000-4000-8000-" + String(++seq).padStart(12, "0");
      emit({ requestId, operation });
      return requestId;
    });
    while (replies.length < ids.length) {
      await received.promise;
      received = Promise.withResolvers<void>();
    }
    const results = replies.splice(0).map((input) => SidebarReplySchema.parse(input));
    expect(results.map((reply) => reply.requestId)).toEqual(ids);
    return results.map((reply) => reply.result);
  }
  return { batch, emit, store, file, control, closed, release };
}

it.each([0x519a, 0x371c, 0x817d])(
  "serializes peer mutations and persists a flat sidebar, seed %i",
  async (seed) => {
    const pick = seededPick(seed);
    const { batch, emit, store, file } = await connect();
    const names = ["Work", "Play", "界", "Inbox"];
    const keys = new Map([
      ["a", "peer:a"],
      ["primary:a", "a"],
      ["third:a", "third:a"],
      ["b", "peer:b"],
    ]);
    const create = (name: string) => ({ kind: "folder", action: "create", name }) as const;
    await batch(names.map(create));
    const reorder = async () => {
      const prior = await store.read();
      const next = { ...prior, folders: prior.folders.toReversed() };
      expect((await store.save(next)).saved).toBe(true);
      expect((await store.save(next)).saved).toBe(false);
      expect((await store.read()).folders).toEqual(next.folders);
    };
    for (let i = 0; i < 12; i++) {
      if (i % 3 === 0) await reorder();
      const expectedNames = (await store.read()).folders.map((item) => item.name);
      const name = pick(names);
      const folder = pick([...names, "missing"]);
      const threadId = pick([...keys.keys()]);
      const organize: SidebarMutation = {
        kind: "organize",
        threadId,
        pinned: pick([true, false]),
        unread: pick([true, false]),
        folder: pick([name, null]),
      };
      const change = pick<Extract<SidebarMutation, { kind: "folder" }>>([
        create(name),
        { kind: "folder", action: "rename", folder, name },
        { kind: "folder", action: "delete", folder },
      ]);
      const index = expectedNames.indexOf(folder);
      if (change.action === "create" && !expectedNames.includes(name)) expectedNames.push(name);
      if (change.action === "delete" && index >= 0) expectedNames.splice(index, 1);
      if (change.action === "rename" && index >= 0 && !expectedNames.includes(name))
        expectedNames[index] = name;
      emit({
        requestId: "00000000-0000-4000-8000-000000000000",
        operation: {
          kind: "organize",
          threadId: pick(["__proto__", "peer:", "bad:id:x", "constructor", ""]),
          pinned: true,
        },
      });
      const [, first, again, view] = await batch([change, organize, organize, null]);
      expect(again).toEqual(first);
      const saved = await createSidebarStore(file).read();
      expect(saved).toEqual(normalizeSidebarState(saved));
      const ids = new Set(saved.folders.map((item) => item.id));
      expect(ids.size).toBe(saved.folders.length);
      for (const value of Object.values(saved.agentFolders)) expect(ids.has(value)).toBe(true);
      if (!view || !("folders" in view)) throw new Error("Missing sidebar view");
      expect(view.folders.map((item) => item.name)).toEqual(expectedNames);
      expect(view.folders).toEqual(saved.folders);
      expect(view.rev).toBe(saved.rev);
      const project = (id: string) => [...keys].find(([, stored]) => stored === id)?.[0];
      expect(view.pinnedIds).toEqual(saved.pinnedIds.map(project));
      expect(view.unreadIds).toEqual(saved.unreadIds.map(project));
      expect(view.agentFolders).toEqual(
        Object.fromEntries(
          Object.entries(saved.agentFolders).map(([id, value]) => [project(id), value]),
        ),
      );
      if (organize.folder && !expectedNames.includes(organize.folder)) {
        if (!first || !("error" in first)) throw new Error("Accepted unknown folder");
        continue;
      }
      if (!first || !("threadId" in first)) throw new Error("Expected organization reply");
      expect(first.threadId).toBe(threadId);
      expect(first.folder?.name ?? null).toBe(organize.folder);
      expect(view.agentFolders[threadId]).toBe(first.folder?.id);
      expect(view.pinnedIds.includes(threadId)).toBe(organize.pinned);
      expect(view.unreadIds.includes(threadId)).toBe(organize.unread);
    }
  },
);

it("drops queued mutations and reports disconnection immediately on release", async () => {
  const { control, store, emit, release, closed } = await connect();
  expect(control.connected()).toBe(true);
  emit({
    requestId: "00000000-0000-4000-8000-000000000001",
    operation: { kind: "folder", action: "create", name: "late" },
  });
  control.release();
  control.release();
  emit("attached");
  expect(control.connected()).toBe(false);
  expect(closed).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect((await store.read()).rev).toBe(0);
});
