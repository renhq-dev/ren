import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SidebarRequestSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { afterEach, beforeEach, expect, it } from "vitest";
import { serveSidebarRequest } from "./controller.js";
import { createSidebarDelegation } from "./delegation.js";
import { createSidebarStore } from "./store.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ren-sidebar-replay-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("ignores an attachment cancelled before it can claim the offline queue", async () => {
  const file = join(dir, "sidebar-outbox.json");
  const peer = createSidebarDelegation(createSidebarStore(join(dir, "peer.json")), file);
  const controller = new AbortController();
  const attaching = peer.attach("primary", {
    linkId: randomUUID(),
    signal: controller.signal,
    push: async () => undefined,
  });
  controller.abort();
  await attaching;
  await peer.run({ kind: "organize", threadId: "thread", pinned: true });
  expect(await peer.getDelegationStatus()).toMatchObject({
    inboundControllerId: null,
    outboxPendingCount: 0,
  });
});

it("recovers a bounded peer queue across restart and keeps replay ahead of new calls", async () => {
  const file = join(dir, "sidebar-outbox.json");
  const peer = () => createSidebarDelegation(createSidebarStore(join(dir, "peer.json")), file);
  const initial = peer();
  const signal = new AbortController().signal;
  const release = await initial.attach("primary", {
    linkId: randomUUID(),
    signal,
    push: async () => undefined,
  });
  release?.();
  const restarted = peer();
  await Promise.all(
    Array.from({ length: 257 }, (_, index) =>
      restarted.run({ kind: "organize", threadId: "thread", pinned: index % 2 === 0 }),
    ),
  );
  const box = JSON.parse(await readFile(file, "utf8"));
  expect(box.entries).toHaveLength(256);
  expect(box.entries[0].seq).toBe(2);
  expect(box.batchStartSeq).toBe(1);
  expect(box.entries.at(-1).seq).toBe(257);

  const resumed = peer();
  expect(await resumed.getDelegationStatus()).toMatchObject({
    outboxPendingCount: 256,
    inboundConnected: false,
  });
  await expect(resumed.setPeerControl({ peerId: "primary", enabled: true })).rejects.toThrow(
    /pending/,
  );
  const primary = createSidebarStore(join(dir, "primary.json"));
  const delivered: number[] = [];
  const push: Parameters<typeof resumed.attach>[1]["push"] = async (request) => {
    delivered.push(...request.entries.map(({ seq }) => seq));
    const result = await serveSidebarRequest(
      primary,
      "primary",
      "peer",
      SidebarRequestSchema.parse(request),
    );
    resumed.reply({ requestId: request.requestId, result });
  };
  await expect(resumed.attach("other", { linkId: randomUUID(), signal, push })).rejects.toThrow(
    /controller/,
  );
  const disconnect = await resumed.attach("primary", { linkId: randomUUID(), signal, push });
  await resumed.run({ kind: "organize", threadId: "thread", pinned: false });
  disconnect?.();
  await resumed.attach("primary", { linkId: randomUUID(), signal, push });
  expect(await resumed.run()).toMatchObject({ pinnedIds: [] });
  expect(delivered).toEqual(Array.from({ length: 257 }, (_, index) => index + 2));
  expect(JSON.parse(await readFile(file, "utf8")).entries).toEqual([]);
});

it("queues only resolved offline targets and preserves create, pin and Inbox inputs", async () => {
  const file = join(dir, "sidebar-outbox.json");
  const peer = createSidebarDelegation(createSidebarStore(join(dir, "peer.json")), file);
  const linkId = randomUUID();
  const release = await peer.attach("primary", {
    linkId,
    signal: new AbortController().signal,
    push: async () => undefined,
  });
  const folders = [
    { id: "one", name: "Work" },
    { id: "two", name: "work" },
    { id: "three", name: "Later" },
  ];
  await peer.folders({ linkId, rev: 1, folders });
  release?.();
  const move = { kind: "organize", threadId: "t" } as const;
  const rename = { kind: "folder", action: "rename", name: "Next" } as const;
  const remove = { kind: "folder", action: "delete" } as const;
  for (const operation of [move, rename, remove]) {
    expect(await peer.run({ ...operation, folder: "Work" })).toMatchObject({
      error: expect.stringContaining("ambiguous"),
    });
  }
  const create = { kind: "folder", action: "create", name: "New", folder: "ignored" } as const;
  const operations = [
    { ...move, folder: "Later", pinned: true },
    { ...move, pinned: false },
    { ...move, folder: null, pinned: true },
    { ...rename, folder: "Later" },
    { ...remove, folder: "Next" },
    create,
  ];
  for (const operation of operations) await peer.run(operation);
  const box = JSON.parse(await readFile(file, "utf8"));
  expect(box.entries.map(({ operation }: { operation: unknown }) => operation)).toEqual([
    { ...move, folder: "three", pinned: true },
    { ...move, pinned: false },
    { ...move, folder: null, pinned: true },
    { ...rename, folder: "three" },
    { ...remove, folder: "three" },
    create,
  ]);
});

it("keeps the create ID after a lost reply and honors an empty primary folder list", async () => {
  const store = createSidebarStore(join(dir, "peer.json"));
  const peer = createSidebarDelegation(store, join(dir, "sidebar-outbox.json"));
  const primary = createSidebarStore(join(dir, "primary.json"));
  const linkId = randomUUID();
  const release = await peer.attach("primary", {
    linkId,
    signal: new AbortController().signal,
    push: async (request) => {
      const result = await serveSidebarRequest(primary, "primary", "peer", request);
      if ("created" in result) throw new Error("lost reply");
      peer.reply({ requestId: request.requestId, result });
    },
  });
  await peer.folders({ linkId, rev: 0, folders: [] });
  const created = await peer.run({ kind: "folder", action: "create", name: "Work" });
  const state = await primary.read();
  expect(created).toMatchObject({ created: true, folder: state.folders[0] });
  expect(await peer.run()).toMatchObject({ folders: state.folders });
  const empty = { ...state, folders: [] };
  await primary.save(empty);
  await peer.folders({ linkId, rev: state.rev + 1, folders: [] });
  await peer.folders({ linkId, rev: state.rev, folders: state.folders });
  release?.();
  expect(await peer.run()).toMatchObject({ folders: [] });
  expect(await peer.run({ kind: "organize", folder: "Work", threadId: "thread" })).toMatchObject({
    error: expect.stringContaining("not found"),
  });
  expect(await peer.run({ kind: "folder", action: "create", name: "Work" })).toMatchObject({
    created: true,
  });
});

it.each(["offline", "live"])(
  "recovers a deduplicated %s create after reply loss, restart and a browser save",
  async (mode) => {
    const file = join(dir, "primary.json");
    const primary = createSidebarStore(file);
    const shared = { id: "shared", name: "Work" };
    const initial = await primary.read();
    initial.folders.push(shared);
    await primary.save(initial);
    const outbox = join(dir, "sidebar-outbox.json");
    const restart = () =>
      createSidebarDelegation(createSidebarStore(join(dir, "peer.json")), outbox);
    const peer = restart();
    const linkId = randomUUID();
    let lost: unknown;
    const link = {
      linkId,
      signal: new AbortController().signal,
      push: async (request: Parameters<typeof serveSidebarRequest>[3]) => {
        lost = await serveSidebarRequest(primary, "a", "b", request);
        throw new Error("lost acknowledgement");
      },
    };
    const release = await peer.attach("a", link);
    await peer.folders({ linkId, rev: 0, folders: [] });
    if (mode === "offline") release?.();
    const created = await peer.run({ kind: "folder", action: "create", name: "Work" });
    if (!("created" in created) || !created.created) throw new Error("Expected an offline create");
    const disconnect = mode === "offline" ? await peer.attach("a", link) : release;
    await peer.getDelegationStatus();
    disconnect?.();
    expect(lost).toMatchObject(mode === "live" ? { created: false } : { ackSeq: 1 });
    const alias = { fromId: created.folder.id, toId: shared.id, seq: 1 };
    const receipt = async () => JSON.parse(await readFile(file, "utf8")).sidebarReceipts.b;
    expect(await receipt()).toMatchObject({ seq: 1, folderAliases: [alias] });
    const state = await primary.read();
    expect(state.rev).toBe(1);
    state.folders = [
      { ...shared, name: "Later" },
      { id: "replacement", name: "Work" },
    ];
    await primary.save(state);

    const resumed = restart();
    await resumed.run({ kind: "organize", threadId: "t", folder: "Work", pinned: true });
    const restarted = createSidebarStore(file);
    let retry: Parameters<typeof serveSidebarRequest>[3] | undefined;
    await resumed.attach("a", {
      ...link,
      push: async (request) => {
        retry = SidebarRequestSchema.parse(request);
        const result = await serveSidebarRequest(restarted, "a", "b", retry);
        resumed.reply({ requestId: request.requestId, result });
      },
    });
    expect(await resumed.getDelegationStatus()).toMatchObject({ outboxPendingCount: 0 });
    expect(await receipt()).toMatchObject({ seq: 2, folderAliases: [alias] });
    const moved = await restarted.read();
    expect(moved).toMatchObject({
      rev: 3,
      folders: state.folders,
      agentFolders: { "b:t": shared.id },
      pinnedIds: ["b:t"],
    });
    moved.pinnedIds = [];
    const saved = await restarted.save(moved);
    if (!retry) throw new Error("Expected replay");
    await serveSidebarRequest(restarted, "a", "b", retry);
    expect(await restarted.read()).toEqual(saved.state);
    await resumed.run({ kind: "organize", threadId: "t", pinned: false });
    expect(await receipt()).toEqual({ streamId: retry.streamId, seq: 3 });
    expect(await restarted.read()).toEqual(saved.state);
  },
);

it("retains a legacy alias across eviction but retires it on a fresh full batch or stream", async () => {
  const file = join(dir, "primary.json");
  const streamId = randomUUID();
  const legacy = { streamId, seq: 1, folderIds: { local: "shared" } };
  await writeFile(
    file,
    JSON.stringify({
      folders: [{ id: "shared", name: "Later" }],
      sidebarReceipts: { retry: legacy, fresh: legacy, reset: legacy },
    }),
  );
  const primary = createSidebarStore(file);
  const request = {
    streamId,
    requestId: randomUUID(),
    replay: true,
    entries: Array.from({ length: 256 }, (_, index) => ({
      seq: index + 2,
      operation: { kind: "organize", threadId: "t", folder: "local" },
    })),
  };
  await serveSidebarRequest(primary, "a", "retry", SidebarRequestSchema.parse(request));
  await serveSidebarRequest(
    primary,
    "a",
    "fresh",
    SidebarRequestSchema.parse({ ...request, batchStartSeq: 2 }),
  );
  await serveSidebarRequest(
    primary,
    "a",
    "reset",
    SidebarRequestSchema.parse({ ...request, streamId: randomUUID() }),
  );
  expect((await primary.read()).agentFolders).toEqual({ "retry:t": "shared" });
  const receipts = JSON.parse(await readFile(file, "utf8")).sidebarReceipts;
  expect(receipts.retry.folderAliases).toEqual([{ fromId: "local", toId: "shared", seq: 1 }]);
  expect(receipts.fresh).toEqual({ streamId, seq: 257 });
  expect(receipts.reset).toEqual({ streamId: expect.any(String), seq: 257 });
});

it("skips stale replay entries, resolves offline folder IDs and ignores duplicate delivery after primary restart", async () => {
  const file = join(dir, "primary.json");
  const request = SidebarRequestSchema.parse({
    streamId: randomUUID(),
    requestId: randomUUID(),
    replay: true,
    entries: [
      { seq: 1, operation: { kind: "folder", action: "delete", folder: "gone" } },
      {
        seq: 2,
        operation: { kind: "folder", action: "create", name: "Inbox 2" },
        createdId: "local",
      },
      {
        seq: 3,
        operation: { kind: "organize", threadId: "thread", folder: "local", unread: true },
      },
      { seq: 4, operation: { kind: "folder", action: "rename", folder: "local", name: "Later" } },
    ],
  });
  const store = createSidebarStore(file);
  expect(await serveSidebarRequest(store, "primary", "peer", request)).toMatchObject({ ackSeq: 4 });
  const state = await store.read();
  expect(state.folders).toEqual([{ id: state.agentFolders["peer:thread"], name: "Later" }]);
  expect(state.unreadIds).toEqual(["peer:thread"]);
  state.unreadIds = [];
  const saved = await store.save(state);
  const restarted = createSidebarStore(file);
  expect(await serveSidebarRequest(restarted, "primary", "peer", request)).toMatchObject({
    ackSeq: 4,
  });
  expect(await restarted.read()).toEqual(saved.state);
});

it("rejects unordered batches and unsafe keys before applying a peer request", () => {
  const request = { streamId: randomUUID(), requestId: randomUUID(), replay: true };
  const entry = (seq: number, threadId: string) => ({
    seq,
    operation: { kind: "organize", threadId, pinned: true },
  });
  for (const entries of [
    [entry(2, "a"), entry(1, "b")],
    [entry(1, "__proto__")],
    [entry(1, "primary:constructor")],
    [entry(1, "prototype")],
  ]) {
    expect(SidebarRequestSchema.safeParse({ ...request, entries }).success).toBe(false);
  }
});

it("keeps explicit decisions across restarts and rejects a reverse attachment while offline", async () => {
  const restart = () =>
    createSidebarDelegation(
      createSidebarStore(join(dir, "sidebar.json")),
      join(dir, "sidebar-outbox.json"),
    );
  const before = restart();
  await before.setPeerControl({ peerId: "peer", enabled: true });
  await before.setPeerControl({ peerId: "routing", enabled: false });
  const after = restart();
  expect(await after.getDelegationStatus()).toEqual({
    inboundControllerId: null,
    inboundConnected: false,
    outboxPendingCount: 0,
    controlledPeers: [],
    peerPolicies: { peer: true, routing: false },
  });
  const controller = {
    linkId: randomUUID(),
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
