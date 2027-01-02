import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RenApi } from "@ren/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSwarmService,
  type SwarmChangeEvent,
  type SwarmHost,
  type SwarmServiceOptions,
} from "./service.js";
import { SwarmStore } from "./store.js";

const goal = { name: "changes", goal: "Work together", peers: [{ name: "one" }, { name: "two" }] };
const send = vi.fn(async () => {});
const cancel = vi.fn(async () => {});
const archive = vi.fn(async () => ({ archivedAt: new Date().toISOString() }));
const create = vi.fn(
  async (_opts: { title?: string; env?: Record<string, string>; prompt?: string }) => ({
    cancel,
    archive,
  }),
);
const ren = {
  workspaces: { ref: () => ({ agents: { create } }) },
  agents: { ref: () => ({ send, cancel, archive }) },
} as unknown as RenApi;
const stateListeners = new Set<(id: string) => void>();
const stopListeners = new Set<(id: string) => void>();
const workspaceListeners = new Set<(workspaceId: string) => void>();
const host: SwarmHost = {
  profiles: () => [],
  canUseTools: () => true,
  runOrigin: async () => ({
    cwd,
    workspaceId: "local",
    config: { provider: "claude", model: "test" },
    denyTools: false,
  }),
  runWorkspace: async () => ({
    cwd,
    branch: "peers",
    title: null,
    displayName: "board",
    archivedAt: null,
  }),
  runProvider: async () => ({ provider: "claude", enabled: true, status: "ready" }),
  peerActivity: () => "working",
  peerLastActivityAt: () => undefined,
  onThreadStateChanged: (listener) => {
    stateListeners.add(listener);
    return () => {
      stateListeners.delete(listener);
    };
  },
  onThreadStopped: (listener) => {
    stopListeners.add(listener);
    return () => {
      stopListeners.delete(listener);
    };
  },
  onWorkspaceBackingChanged: (listener) => {
    workspaceListeners.add(listener);
    return () => {
      workspaceListeners.delete(listener);
    };
  },
  onThreadDeleted: () => () => undefined,
  isThreadActive: async () => true,
  setBackgroundWork: vi.fn(),
  removeBackgroundWork: vi.fn(),
};

let root: string;
let cwd: string;
let service: ReturnType<typeof createSwarmService>;
let one: string;
let two: string;
let runId: string;
const open = (options?: SwarmServiceOptions) =>
  createSwarmService(host, ren, join(root, "swarms"), ["swarm_done"], undefined, {
    waitCoalesceMs: 0,
    ...options,
  });
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const wait = (agentId: string, signal = new AbortController().signal, timeoutSec?: number) =>
  service.board.wait(...service.peer(agentId), signal, timeoutSec);
const read = (agentId: string) => service.board.read(...service.peer(agentId));
const commit = (agentId: string, file: string, allowUnread = false) =>
  service.commit(agentId, { paths: [file], message: "Update " + file, allowUnread });

beforeEach(async () => {
  vi.clearAllMocks();
  root = await realpath(await mkdtemp(join(tmpdir(), "swarm-")));
  cwd = join(root, "repo");
  await mkdir(cwd);
  git("init", "-b", "base");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  await mkdir(join(cwd, "src"));
  await writeFile(join(cwd, "src/a.ts"), "base");
  git("add", "src/a.ts");
  git("commit", "-m", "base");
  git("worktree", "add", "-b", "peers", join(root, "shared"));
  cwd = join(root, "shared");
  service = open();
  const run = await service.start("origin", goal);
  runId = run.id;
  one = run.peers.at(0)!.agentId;
  two = run.peers.at(1)!.agentId;
});

afterEach(async () => {
  vi.useRealTimers();
  await service.dispose();
  await rm(root, { recursive: true, force: true });
});

it("detects soft prefix conflicts, prunes expired claims and restores cursors and attachments", async () => {
  const claim = (id: string, path: string) =>
    service.board.claim(...service.peer(id), { paths: [path], ttlSec: 1 });
  expect(claim(one, "src/../src/").paths).toEqual(["src"]);
  expect(claim(two, "src2").conflicts).toEqual([]);
  expect(claim(two, "src/a.ts")).toMatchObject({
    conflicts: [{ path: "src", peer: "one" }],
    unread: 1,
  });
  expect(claim(one, "src").conflicts).toMatchObject([{ path: "src/a.ts" }]);
  expect(claim(two, "src").conflicts).toMatchObject([{ path: "src" }]);
  expect(service.board.relinquish(...service.peer(two), ["src2"]).released).toEqual(["src2"]);
  read(one);
  const file = join(root, "swarms", runId, "scratch", "board image.png");
  await writeFile(file, "image");
  await service.board.post(...service.peer(two), { attachments: [file] });
  await rm(file);
  read(two);
  const pending = wait(two);
  await service.dispose();
  await expect(pending).resolves.toMatchObject({ closed: true });
  vi.setSystemTime(Date.now() + 2000);
  vi.mocked(host.setBackgroundWork).mockClear();
  service = open();
  expect(host.setBackgroundWork).toHaveBeenCalledWith(expect.objectContaining({ id: runId }));
  expect(service.list(one)[0]).toMatchObject({ status: "active", claims: [] });
  const message = read(one).messages.at(0)!;
  if (message.kind !== "chat") throw new Error("Missing chat");
  const attachment = message.attachments.at(0)!;
  expect(attachment.name).toBe("board_image.png");
  expect(await readFile(attachment.path, "utf8")).toBe("image");
  expect(service.messages({ runId, limit: 1 })).toMatchObject({
    nextCursor: 1,
    messages: [{ kind: "claim" }],
  });
  expect(create).toHaveBeenCalledTimes(2);
});

it("wakes on other senders only, cancels outstanding waits and closes on stop", async () => {
  const controller = new AbortController();
  const pending = wait(one, controller.signal);
  expect(service.status(runId, "origin").peers[0]?.activity).toBe("waiting");
  await service.board.post(...service.peer(one), { body: "own" });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(service.status(runId, "origin").peers[0]?.activity).toBe("working");
  const waiting = wait(one);
  service.note(runId, "now");
  await expect(waiting).resolves.toMatchObject({
    messages: [{ kind: "user", sender: "user" }],
    unread: 0,
  });
  await expect(wait(two)).resolves.toMatchObject({
    messages: [{ sender: "one" }, { sender: "user" }],
  });
  const chat = wait(one);
  await service.board.post(...service.peer(two), { body: "ready" });
  await expect(chat).resolves.toMatchObject({ messages: [{ sender: "two", body: "ready" }] });
  expect(send).not.toHaveBeenCalled();
  const stopped = wait(one);
  await service.stop(runId);
  await expect(stopped).resolves.toMatchObject({ closed: true });
  expect(cancel).toHaveBeenCalledTimes(2);
});

it("releases claims on each sign-off, persists consensus and wakes the coordinator once", async () => {
  service.board.claim(...service.peer(one), { paths: ["src"] });
  await service.done(one, "verified");
  expect(service.isPeer(one)).toBe(false);
  expect(service.status(runId, "origin")).toMatchObject({
    status: "active",
    signedOffCount: 1,
    claims: [],
  });
  expect(send).not.toHaveBeenCalled();
  await service.done(two);
  expect(host.removeBackgroundWork).toHaveBeenCalledWith({
    agentId: "origin",
    namespace: "swarm",
    id: runId,
  });
  expect(send).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ messageId: "swarm:" + runId + ":terminal" }),
  );
  await service.dispose();
  service = open();
  expect(service.summary(runId, "origin")).toMatchObject({
    status: "finished",
    signedOffCount: 2,
    peers: [{ summary: "verified" }, { status: "signed_off" }],
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
});

it("auto-archives peer threads when a swarm finishes or stops", async () => {
  await service.done(one, "done one");
  expect(archive).not.toHaveBeenCalled();
  await service.done(two, "done two");
  await vi.waitFor(() => expect(archive).toHaveBeenCalledTimes(2));

  archive.mockClear();
  const second = await service.start("origin", goal);
  await service.stop(second.id);
  expect(archive).toHaveBeenCalledTimes(2);
});

it("filters bookkeeping events from swarm_wait, coalesces bursts and clamps timeoutSec", async () => {
  vi.useFakeTimers();
  await service.dispose();
  service = open({ waitCoalesceMs: 250 });
  const run = await service.start("origin", goal);
  const p1 = run.peers.at(0)!.agentId;
  const p2 = run.peers.at(1)!.agentId;

  const waiting = wait(p1);
  service.board.claim(...service.peer(p2), { paths: ["src/a.ts"] });
  service.board.relinquish(...service.peer(p2), ["src/a.ts"]);
  await writeFile(join(cwd, "src/a.ts"), "updated");
  await commit(p2, "src/a.ts");

  let settled = false;
  void waiting.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(settled).toBe(false);
  expect(service.status(run.id, "origin").peers[0]).toMatchObject({
    activity: "waiting",
    unreadCount: 3,
  });

  await service.board.post(...service.peer(p2), { body: "first" });
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).toBe(false);
  await service.board.post(...service.peer(p2), { body: "second" });
  await vi.advanceTimersByTimeAsync(150);

  await expect(waiting).resolves.toMatchObject({
    closed: false,
    timedOut: false,
    unread: 0,
    messages: [
      { kind: "claim" },
      { kind: "release" },
      { kind: "commit" },
      { kind: "chat", body: "first" },
      { kind: "chat", body: "second" },
    ],
  });

  service.board.claim(...service.peer(p2), { paths: ["src/a.ts"] });
  const defaultTimeout = wait(p1);
  let defaultTimedOut = false;
  void defaultTimeout.then(() => {
    defaultTimedOut = true;
  });
  await vi.advanceTimersByTimeAsync(89_000);
  expect(defaultTimedOut).toBe(false);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(defaultTimeout).resolves.toMatchObject({
    messages: [],
    unread: 1,
    closed: false,
    timedOut: true,
  });

  const clampedTimeout = wait(p1, new AbortController().signal, 600);
  let clampedSettled = false;
  void clampedTimeout.then(() => {
    clampedSettled = true;
  });
  await vi.advanceTimersByTimeAsync(149_000);
  expect(clampedSettled).toBe(false);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(clampedTimeout).resolves.toMatchObject({
    closed: false,
    timedOut: true,
  });
});

it("auto-nudges unsigned-off idle peers once and escalates on repeat idle", async () => {
  vi.useFakeTimers();
  await service.dispose();
  const activities = new Map<string, "working" | "idle">();
  const peerActivitySpy = vi
    .spyOn(host, "peerActivity")
    .mockImplementation((id) => activities.get(id) ?? "working");
  try {
    service = open({ idleGraceMs: 500 });
    const run = await service.start("origin", goal);
    const p1 = run.peers.at(0)!.agentId;
    send.mockClear();
    vi.mocked(host.setBackgroundWork).mockClear();

    activities.set(p1, "idle");
    for (const listener of stateListeners) listener(p1);
    expect(service.status(run.id, "origin").peers[0]?.activity).toBe("idle");
    expect(send).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.stringContaining("swarm_done"),
      expect.objectContaining({ messageId: `swarm:${run.id}:idle-nudge:${p1}` }),
    );
    expect(host.setBackgroundWork).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: run.id, attentionReason: "error" }),
    );

    activities.set(p1, "working");
    for (const listener of stateListeners) listener(p1);
    activities.set(p1, "idle");
    for (const listener of stateListeners) listener(p1);
    await vi.advanceTimersByTimeAsync(500);

    expect(send).toHaveBeenCalledTimes(1);
    expect(host.setBackgroundWork).toHaveBeenCalledWith(
      expect.objectContaining({ id: run.id, attentionReason: "error" }),
    );

    const controller = new AbortController();
    const pendingWait = wait(p1, controller.signal);
    expect(service.status(run.id, "origin").peers[0]?.activity).toBe("waiting");
    expect(vi.mocked(host.setBackgroundWork).mock.calls.at(-1)?.[0]).toMatchObject({
      id: run.id,
      attentionReason: undefined,
    });
    controller.abort();
    await expect(pendingWait).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    peerActivitySpy.mockRestore();
  }
});

it("detects stalled working peers with unread messages or sign-offs and clears on activity", async () => {
  vi.useFakeTimers();
  await service.dispose();
  const lastActivity = new Map<string, string>();
  const lastActivitySpy = vi
    .spyOn(host, "peerLastActivityAt")
    .mockImplementation((id) => lastActivity.get(id));
  try {
    service = open({
      staleCheckIntervalMs: 1_000,
      stallWithSignalMs: 5_000,
      stallSilentMs: 10_000,
    });
    const run = await service.start("origin", goal);
    const p1 = run.peers.at(0)!.agentId;
    const p2 = run.peers.at(1)!.agentId;
    const startTs = new Date().toISOString();
    lastActivity.set(p1, startTs);
    lastActivity.set(p2, startTs);
    vi.mocked(host.setBackgroundWork).mockClear();

    await service.board.post(...service.peer(p2), { body: "ping" });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(service.status(run.id, "origin").peers[0]?.stalledSince).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(service.status(run.id, "origin").peers[0]?.stalledSince).toBeTruthy();
    expect(vi.mocked(host.setBackgroundWork).mock.calls.at(-1)?.[0]).toMatchObject({
      id: run.id,
      attentionReason: "error",
    });

    lastActivity.set(p1, new Date().toISOString());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(service.status(run.id, "origin").peers[0]?.stalledSince).toBeUndefined();
    expect(vi.mocked(host.setBackgroundWork).mock.calls.at(-1)?.[0]).toMatchObject({
      id: run.id,
      attentionReason: undefined,
    });

    read(p1);
    const waitController = new AbortController();
    const pending = wait(p1, waitController.signal);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(service.status(run.id, "origin").peers[0]?.activity).toBe("waiting");
    expect(service.status(run.id, "origin").peers[0]?.stalledSince).toBeUndefined();
    waitController.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    lastActivity.set(p1, new Date().toISOString());
    await service.done(p2, "done");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(service.status(run.id, "origin").peers[0]?.stalledSince).toBeTruthy();
    expect(vi.mocked(host.setBackgroundWork).mock.calls.at(-1)?.[0]).toMatchObject({
      id: run.id,
      attentionReason: "error",
    });
  } finally {
    lastActivitySpy.mockRestore();
  }
});

it("spawns peers in parallel with REN_SWARM_SCRATCH and rolls back on spawn failure or stop", async () => {
  const started: string[] = [];
  const resolvers: Array<() => void> = [];
  create.mockImplementationOnce(
    (opts: { title?: string; env?: Record<string, string>; prompt?: string }) => {
      started.push(opts.title ?? "");
      return new Promise((resolve) => {
        resolvers.push(() => resolve({ cancel, archive }));
      });
    },
  );
  create.mockImplementationOnce(
    (opts: { title?: string; env?: Record<string, string>; prompt?: string }) => {
      started.push(opts.title ?? "");
      return new Promise((resolve) => {
        resolvers.push(() => resolve({ cancel, archive }));
      });
    },
  );
  create.mockClear();
  const launching = service.start("origin", goal);
  await vi.waitFor(() => expect(started).toEqual(["one", "two"]));
  for (const resolve of resolvers) resolve();
  const parallelRun = await launching;
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      env: { REN_SWARM_SCRATCH: parallelRun.scratch },
      prompt: expect.stringContaining("$REN_SWARM_SCRATCH"),
    }),
  );
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: expect.stringContaining("swarm_claim({ paths, note })"),
    }),
  );

  cancel.mockClear();
  archive.mockClear();
  create.mockImplementationOnce(async () => ({ cancel, archive }));
  create.mockImplementationOnce(async () => {
    throw new Error("spawn failed");
  });
  await expect(service.start("origin", goal)).rejects.toThrow("spawn failed");
  expect(cancel).toHaveBeenCalled();
  expect(archive).toHaveBeenCalled();

  cancel.mockClear();
  archive.mockClear();
  const midStopResolvers: Array<() => void> = [];
  create.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        midStopResolvers.push(() => resolve({ cancel, archive }));
      }),
  );
  create.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        midStopResolvers.push(() => resolve({ cancel, archive }));
      }),
  );
  const midStopStart = service.start("origin", goal);
  await vi.waitFor(() => expect(midStopResolvers).toHaveLength(2));
  const midRun = service
    .list("origin")
    .find((r) => r.status === "active" && r.id !== runId && r.id !== parallelRun.id)!;
  await service.stop(midRun.id);
  for (const resolve of midStopResolvers) resolve();
  await expect(midStopStart).rejects.toThrow("Inactive swarm");
  expect(cancel).toHaveBeenCalled();
  expect(archive).toHaveBeenCalled();
});

it("marks wake delivered when the coordinator thread is no longer active", async () => {
  const activeSpy = vi.spyOn(host, "isThreadActive").mockResolvedValue(false);
  try {
    send.mockClear();
    await service.stop(runId);
    await vi.waitFor(() => expect(activeSpy).toHaveBeenCalledWith("origin"));
    expect(send).not.toHaveBeenCalled();

    activeSpy.mockResolvedValue(true);
    await service.dispose();
    service = open();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(send).not.toHaveBeenCalled();
  } finally {
    activeSpy.mockRestore();
  }
});

it("unstages staged paths when git commit fails without disturbing unrelated staged files", async () => {
  const hooksDir = join(root, "hooks");
  await mkdir(hooksDir, { recursive: true });
  const hook = join(hooksDir, "commit-msg");
  await writeFile(hook, "#!/bin/sh\necho 'bad commit message' >&2\nexit 1\n");
  await chmod(hook, 0o755);
  git("config", "core.hooksPath", hooksDir);

  await writeFile(join(cwd, "staged.ts"), "keep");
  git("add", "staged.ts");
  await writeFile(join(cwd, "src/a.ts"), "modified");
  await writeFile(join(cwd, "new.ts"), "brand new");

  await expect(
    service.commit(one, { paths: ["src/a.ts", "new.ts"], message: "nope" }),
  ).rejects.toThrow(/bad commit message|commit/);

  expect(git("diff", "--cached", "--name-only")).toBe("staged.ts");
  expect(await readFile(join(cwd, "src/a.ts"), "utf8")).toBe("modified");
  expect(await readFile(join(cwd, "new.ts"), "utf8")).toBe("brand new");
});

it("gates swarm_done on unread user notes while allowing unread peer chat", async () => {
  service.board.claim(...service.peer(one), { paths: ["src/a.ts"] });
  await service.board.post(...service.peer(two), { body: "heads up" });
  service.note(runId, "Please double-check edge case");

  await expect(service.done(one, "ready")).resolves.toMatchObject({
    ok: false,
    blocked: true,
    unreadMessages: [{ kind: "user", body: "Please double-check edge case" }],
    signedOffCount: 0,
  });
  expect(service.isPeer(one)).toBe(true);
  expect(service.status(runId, "origin").claims).toHaveLength(1);

  read(one);
  await service.board.post(...service.peer(two), { body: "non-blocking peer chat" });
  await expect(service.done(one, "checked")).resolves.toMatchObject({
    ok: true,
    blocked: false,
    signedOffCount: 1,
  });
  expect(service.isPeer(one)).toBe(false);
});

it("persists idle nudge across restart and escalates even if a nudge does not wake the peer", async () => {
  vi.useFakeTimers();
  await service.dispose();
  const activities = new Map<string, "working" | "idle">();
  const peerActivitySpy = vi
    .spyOn(host, "peerActivity")
    .mockImplementation((id) => activities.get(id) ?? "working");
  try {
    service = open({ idleGraceMs: 500 });
    const run = await service.start("origin", goal);
    const p1 = run.peers.at(0)!.agentId;
    send.mockClear();
    vi.mocked(host.setBackgroundWork).mockClear();

    activities.set(p1, "idle");
    for (const listener of stateListeners) listener(p1);
    await vi.advanceTimersByTimeAsync(500);
    expect(send).toHaveBeenCalledTimes(1);
    expect(service.status(run.id, "origin").peers[0]?.idleNudgedAt).toBeTruthy();

    await vi.advanceTimersByTimeAsync(500);
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.mocked(host.setBackgroundWork).mock.calls.at(-1)?.[0]).toMatchObject({
      id: run.id,
      attentionReason: "error",
    });

    await service.dispose();
    send.mockClear();
    vi.mocked(host.setBackgroundWork).mockClear();
    service = open({ idleGraceMs: 500 });
    expect(host.setBackgroundWork).toHaveBeenCalledWith(
      expect.objectContaining({
        id: run.id,
        attentionReason: "error",
      }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(send).not.toHaveBeenCalled();
  } finally {
    peerActivitySpy.mockRestore();
  }
});

it("does not auto-nudge an explicitly cancelled peer and keeps coordinator attention until resumed", async () => {
  vi.useFakeTimers();
  await service.dispose();
  const activities = new Map<string, "working" | "idle">();
  const peerActivitySpy = vi
    .spyOn(host, "peerActivity")
    .mockImplementation((id) => activities.get(id) ?? "working");
  try {
    service = open({ idleGraceMs: 500 });
    const run = await service.start("origin", goal);
    const p1 = run.peers.at(0)!.agentId;
    send.mockClear();
    vi.mocked(host.setBackgroundWork).mockClear();

    for (const listener of stopListeners) listener(p1);
    for (const listener of stateListeners) listener(p1);
    activities.set(p1, "idle");
    for (const listener of stateListeners) listener(p1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(send).not.toHaveBeenCalled();
    expect(service.status(run.id, "origin").peers[0]).toMatchObject({
      activity: "idle",
      cancelledAt: expect.any(String),
    });
    expect(vi.mocked(host.setBackgroundWork).mock.calls.at(-1)?.[0]).toMatchObject({
      id: run.id,
      attentionReason: "error",
    });

    await service.dispose();
    send.mockClear();
    vi.mocked(host.setBackgroundWork).mockClear();
    service = open({ idleGraceMs: 500 });
    expect(host.setBackgroundWork).toHaveBeenCalledWith(
      expect.objectContaining({
        id: run.id,
        attentionReason: "error",
      }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(send).not.toHaveBeenCalled();

    activities.set(p1, "working");
    for (const listener of stateListeners) listener(p1);
    expect(service.status(run.id, "origin").peers[0]?.cancelledAt).toBeUndefined();
    expect(vi.mocked(host.setBackgroundWork).mock.calls.at(-1)?.[0]).toMatchObject({
      id: run.id,
      attentionReason: undefined,
    });
  } finally {
    peerActivitySpy.mockRestore();
  }
});

it("returns all unread messages beyond 50 on substantive swarm_wait wake while keeping swarm_read paged", async () => {
  for (let index = 0; index < 55; index += 1) {
    service.board.claim(...service.peer(two), { paths: [`src/f-${index}.ts`] });
  }
  const pending = wait(one);
  service.note(runId, "final user note");
  const result = await pending;
  expect(result).toMatchObject({
    closed: false,
    timedOut: false,
    unread: 0,
  });
  expect(result.messages).toHaveLength(56);
  expect(result.messages.at(-1)).toMatchObject({ kind: "user", body: "final user note" });

  read(two);
  for (let index = 0; index < 55; index += 1) {
    service.board.claim(...service.peer(one), { paths: [`src/g-${index}.ts`] });
  }
  const page = read(two);
  expect(page.messages).toHaveLength(50);
  expect(page.unread).toBe(5);
});

it("projects live host lastActivityAt into status, summary and list without board writes", async () => {
  const advanced = new Date(Date.now() + 120_000).toISOString();
  const lastActivitySpy = vi
    .spyOn(host, "peerLastActivityAt")
    .mockImplementation((id) => (id === one ? advanced : undefined));
  try {
    expect(service.status(runId, "origin").peers[0]?.lastActivityAt).toBe(advanced);
    expect(service.summary(runId, "origin").peers[0]?.lastActivityAt).toBe(advanced);
    expect(service.list("origin")[0]?.peers[0]?.lastActivityAt).toBe(advanced);
    expect(() => service.status(runId, "wrong-origin")).toThrow("Unknown swarm");
    expect(() => service.summary(runId, "wrong-origin")).toThrow("Unknown swarm");
  } finally {
    lastActivitySpy.mockRestore();
  }
});

it("resolves a peer profile against the workspace provider and inherits the other peer's model", async () => {
  const profiles = vi
    .spyOn(host, "profiles")
    .mockReturnValue([{ id: "fast", name: "Fast", provider: "codex", modeId: "auto" }]);
  const provider = vi.spyOn(host, "runProvider").mockImplementation(async (name) => ({
    provider: name,
    enabled: true,
    status: "ready",
    models: [{ provider: name, id: "default", label: "Default", isDefault: true }],
  }));
  try {
    const run = await service.start("origin", {
      ...goal,
      peers: [{ name: "a", profileId: "fast" }, { name: "b" }],
    });
    expect(provider).toHaveBeenCalledWith("codex", cwd);
    expect(run.peers).toMatchObject([
      { provider: "codex", model: "default" },
      { provider: "claude", model: "test" },
    ]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ provider: "codex/default", modeId: "auto" }),
      }),
    );
  } finally {
    profiles.mockRestore();
    provider.mockRestore();
  }
});

it("pins the live branch when the workspace still reports the previous branch", async () => {
  git("switch", "-c", "swarm/fix");
  const run = await service.start("origin", { ...goal, expectedBranch: "swarm/fix" });
  expect(run.branch).toBe("swarm/fix");
  git("switch", "peers");
  await expect(commit(run.peers.at(0)!.agentId, "src/a.ts")).rejects.toThrow(
    "Expected branch swarm/fix, found peers",
  );
});

it("guards new and active runs against protected branches, detached HEAD and drift", async () => {
  for (const name of ["main", "master", "other", "--detach"]) {
    if (name === "--detach") git("switch", "--detach");
    else git("switch", "-c", name);
    const error =
      name === "other" ? /Expected branch/ : name === "--detach" ? /detached/ : /Protected/;
    await expect(service.start("origin", { ...goal, expectedBranch: "peers" })).rejects.toThrow(
      error,
    );
    await expect(commit(one, "src/a.ts")).rejects.toThrow(error);
  }
});

it("rejects escapes, directories and deleted subtrees in HEAD or the index", async () => {
  await symlink(root, join(cwd, "escape"));
  for (const name of ["..", "escape/a", ".", "src"])
    await expect(commit(one, name)).rejects.toThrow(/worktree|director/);
  await rm(join(cwd, "src"), { recursive: true });
  await expect(commit(one, "src")).rejects.toThrow(/director/);
  git("rm", "src/a.ts");
  await expect(commit(one, "src")).rejects.toThrow(/director/);
  await mkdir(join(cwd, "index"));
  await writeFile(join(cwd, "index/file"), "new");
  git("add", "index/file");
  await rm(join(cwd, "index"), { recursive: true });
  await expect(commit(one, "index")).rejects.toThrow(/director/);
});

it("pauses on unread user notes, filename mentions and stale peer messages without staging", async () => {
  const file = "src/a.ts";
  await writeFile(join(cwd, file), "new");
  service.note(runId, "hold");
  await expect(commit(one, file)).resolves.toMatchObject({
    blocked: true,
    unreadMessages: [{ kind: "user" }],
  });
  expect(git("diff", "--cached", "--name-only")).toBe("");
  expect(read(one).messages).toHaveLength(1);
  await service.board.post(...service.peer(two), { body: "Check A.TS." });
  await expect(commit(one, file)).resolves.toMatchObject({ blocked: true });
  read(one);
  await service.board.post(...service.peer(two), { body: "unrelated a.tsx" });
  vi.setSystemTime(Date.now() + 91000);
  await expect(commit(one, file)).resolves.toMatchObject({ blocked: true });
  await expect(commit(one, file, true)).resolves.toMatchObject({ ok: true, unread: 1 });
  read(one);
  await writeFile(join(cwd, file), "again");
  await service.board.post(...service.peer(two), { body: "unrelated a.tsx" });
  service.board.claim(...service.peer(one), { paths: [file] });
  await expect(
    service.commit(one, { paths: [file], message: "Again", keepClaims: true }),
  ).resolves.toMatchObject({ ok: true, released: [] });
  expect(service.status(runId, "origin").claims).toMatchObject([{ path: file, peer: "one" }]);
});

it("serializes commits by worktree and preserves unrelated staged files and literal pathspecs", async () => {
  const other = await service.start("origin", goal);
  for (const file of ["*.ts", "b.ts", "staged.ts"]) await writeFile(join(cwd, file), file);
  git("add", "staged.ts");
  service.board.claim(...service.peer(one), { paths: ["*.ts", "src"] });
  const results = await Promise.all([
    commit(one, "*.ts"),
    service.commit(other.peers.at(0)!.agentId, { message: "Second", paths: ["b.ts"] }),
  ]);
  expect(results).toMatchObject([{ files: ["*.ts"], released: ["*.ts"] }, { files: ["b.ts"] }]);
  expect(git("diff", "--cached", "--name-only")).toBe("staged.ts");
  expect(git("rev-list", "--count", "base..HEAD")).toBe("2");
  expect(service.status(runId, "origin").claims).toMatchObject([{ path: "src" }]);
  expect(service.messages({ runId }).messages.at(-1)).toMatchObject({
    kind: "commit",
    files: ["*.ts"],
    sha: git("rev-parse", "HEAD~1"),
    subject: "Update *.ts",
  });
});

it("decouples immutable goal from hot snapshots and migrates legacy SQLite rows", async () => {
  const bigGoal = "Goal detail ".repeat(1000).trim();
  const started = await service.start("origin", { ...goal, goal: bigGoal });
  expect("goal" in started).toBe(false);
  expect("goal" in service.status(started.id, "origin")).toBe(false);
  expect("goal" in service.summary(started.id, "origin")).toBe(false);
  expect(service.list("origin").every((entry) => !("goal" in entry))).toBe(true);
  expect(service.goal(started.id)).toEqual({ goal: bigGoal, worktreeAvailable: true });
  const stopped = await service.stop(started.id);
  expect("goal" in stopped).toBe(false);

  const dbPath = join(root, "swarms", "runs.sqlite");
  await service.dispose();
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare("SELECT snapshot FROM runs WHERE id=?").get(started.id) as {
      snapshot: string;
    };
    expect(JSON.parse(row.snapshot)).not.toHaveProperty("goal");

    const legacySnapshot = {
      ...JSON.parse(row.snapshot),
      id: "legacy-run",
      goal: "Legacy embedded goal text",
    };
    db.prepare("INSERT INTO runs (id,origin,snapshot) VALUES (?,?,?)").run(
      "legacy-run",
      "origin",
      JSON.stringify(legacySnapshot),
    );
  } finally {
    db.close();
  }

  const migrated = new SwarmStore(join(root, "swarms"));
  try {
    expect(migrated.getGoal("legacy-run")).toBe("Legacy embedded goal text");
    expect("goal" in migrated.get("legacy-run")).toBe(false);
    expect(migrated.list("origin").every((entry) => !("goal" in entry))).toBe(true);
  } finally {
    migrated.close();
  }

  const verifyDb = new DatabaseSync(dbPath);
  try {
    const row = verifyDb.prepare("SELECT snapshot FROM runs WHERE id=?").get("legacy-run") as {
      snapshot: string;
    };
    expect(JSON.parse(row.snapshot)).not.toHaveProperty("goal");
  } finally {
    verifyDb.close();
  }

  service = open();
});

it("skips SQLite writes and change notifications on no-op swarm_read within 30s and persists when stale or unstalling", async () => {
  vi.useFakeTimers();
  await service.stop(runId);
  await service.dispose();
  service = open({
    readPersistMs: 30_000,
    staleCheckIntervalMs: 1_000,
    stallWithSignalMs: 60_000,
    stallSilentMs: 60_000,
  });
  const run = await service.start("origin", goal);
  const p1 = run.peers.at(0)!.agentId;
  const events: SwarmChangeEvent[] = [];
  const off = service.subscribe((event) => events.push(event));
  const dbPath = join(root, "swarms", "runs.sqlite");
  const persistedLastReadAt = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare("SELECT snapshot FROM runs WHERE id=?").get(run.id) as {
        snapshot: string;
      };
      const parsed = JSON.parse(row.snapshot) as {
        peers: Array<{ agentId: string; lastReadAt: string }>;
      };
      return parsed.peers.find((peer) => peer.agentId === p1)?.lastReadAt;
    } finally {
      db.close();
    }
  };
  try {
    const initialPersisted = persistedLastReadAt();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(read(p1)).toEqual({ messages: [], unread: 0 });
    expect(events).toEqual([]);
    expect(persistedLastReadAt()).toBe(initialPersisted);
    expect(service.status(run.id, "origin").peers[0]?.lastReadAt).not.toBe(initialPersisted);

    await vi.advanceTimersByTimeAsync(29_000);
    expect(read(p1)).toEqual({ messages: [], unread: 0 });
    expect(events).toEqual([]);
    expect(persistedLastReadAt()).not.toBe(initialPersisted);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.status(run.id, "origin").peers[0]?.stalledSince).toBeTruthy();
    events.length = 0;

    expect(read(p1)).toEqual({ messages: [], unread: 0 });
    expect(events).toHaveLength(1);
    const unstalled = events[0];
    if (unstalled?.type !== "upsert") throw new Error("Expected upsert");
    expect(unstalled.run.id).toBe(run.id);
    expect(unstalled.run.peers[0]?.agentId).toBe(p1);
    expect(unstalled.run.peers[0]?.stalledSince).toBeUndefined();
  } finally {
    off();
  }
});

it("emits scoped upsert/delete events and tracks worktree removal and restoration", async () => {
  const events: SwarmChangeEvent[] = [];
  const off = service.subscribe((event) => events.push(event));
  try {
    await service.stop(runId);
    expect(events.at(-1)).toMatchObject({
      type: "upsert",
      run: { id: runId, status: "stopped", worktreeAvailable: true },
    });

    events.length = 0;
    for (const listener of workspaceListeners) listener("local");
    expect(events).toEqual([]);

    await rm(cwd, { recursive: true, force: true });
    for (const listener of workspaceListeners) listener("local");
    expect(events).toEqual([
      expect.objectContaining({
        type: "upsert",
        run: expect.objectContaining({ id: runId, worktreeAvailable: false }),
      }),
    ]);
    expect(service.goal(runId)).toEqual({ goal: goal.goal, worktreeAvailable: false });
    expect(service.status(runId, "origin").worktreeAvailable).toBe(false);

    events.length = 0;
    await mkdir(join(cwd, ".git"), { recursive: true });
    for (const listener of workspaceListeners) listener("local");
    expect(events).toEqual([
      expect.objectContaining({
        type: "upsert",
        run: expect.objectContaining({ id: runId, worktreeAvailable: true }),
      }),
    ]);

    events.length = 0;
    await service.delete("origin");
    expect(events).toEqual([{ type: "delete", runIds: [runId] }]);
  } finally {
    off();
  }
});

it("keeps subscriber worktree availability reconciliation independent of projection reads and new subscriptions", async () => {
  await service.stop(runId);
  await service.dispose();
  service = open();

  const firstEvents: SwarmChangeEvent[] = [];
  const secondEvents: SwarmChangeEvent[] = [];
  const firstInitial = service.list("origin");
  expect(firstInitial).toMatchObject([{ id: runId, worktreeAvailable: true }]);
  const offFirst = service.subscribe((event) => firstEvents.push(event), firstInitial);
  let offSecond: (() => void) | undefined;
  try {
    await rm(cwd, { recursive: true, force: true });

    expect(service.summary(runId, "origin").worktreeAvailable).toBe(false);
    expect(service.status(runId, "origin").worktreeAvailable).toBe(false);
    const secondInitial = service.list("origin");
    expect(secondInitial).toMatchObject([{ id: runId, worktreeAvailable: false }]);
    offSecond = service.subscribe((event) => secondEvents.push(event), secondInitial);
    expect(firstEvents).toEqual([]);

    for (const listener of workspaceListeners) listener("local");
    expect(firstEvents).toEqual([
      expect.objectContaining({
        type: "upsert",
        run: expect.objectContaining({ id: runId, worktreeAvailable: false }),
      }),
    ]);

    firstEvents.length = 0;
    for (const listener of workspaceListeners) listener("local");
    expect(firstEvents).toEqual([]);
  } finally {
    offSecond?.();
    offFirst();
  }
});

it("emits rate-limited activity upserts without SQLite writes for working peers with unread messages", async () => {
  vi.useFakeTimers();
  await service.stop(runId);
  await service.dispose();
  const lastActivity = new Map<string, string>();
  const lastActivitySpy = vi
    .spyOn(host, "peerLastActivityAt")
    .mockImplementation((id) => lastActivity.get(id));
  try {
    service = open({
      staleCheckIntervalMs: 30_000,
      activityBroadcastIntervalMs: 60_000,
      stallWithSignalMs: 10 * 60_000,
      stallSilentMs: 15 * 60_000,
    });
    const run = await service.start("origin", goal);
    const p1 = run.peers.at(0)!.agentId;
    const p2 = run.peers.at(1)!.agentId;
    await service.board.post(...service.peer(p2), { body: "heads up" });

    const dbPath = join(root, "swarms", "runs.sqlite");
    const persistedLastActivityAt = () => {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = db.prepare("SELECT snapshot FROM runs WHERE id=?").get(run.id) as {
          snapshot: string;
        };
        const parsed = JSON.parse(row.snapshot) as {
          peers: Array<{ agentId: string; lastActivityAt?: string }>;
        };
        return parsed.peers.find((peer) => peer.agentId === p1)?.lastActivityAt;
      } finally {
        db.close();
      }
    };
    const initialPersisted = persistedLastActivityAt();
    const events: SwarmChangeEvent[] = [];
    const off = service.subscribe((event) => events.push(event));
    try {
      await vi.advanceTimersByTimeAsync(20_000);
      lastActivity.set(p1, new Date().toISOString());
      for (const listener of stateListeners) listener(p1);
      expect(events).toEqual([]);

      await vi.advanceTimersByTimeAsync(45_000);
      const firstStreamTs = new Date().toISOString();
      lastActivity.set(p1, firstStreamTs);
      for (const listener of stateListeners) listener(p1);
      expect(events).toHaveLength(1);
      const firstUpsert = events[0];
      if (firstUpsert?.type !== "upsert") throw new Error("Expected upsert");
      expect(firstUpsert.run.peers[0]?.lastActivityAt).toBe(firstStreamTs);
      expect(persistedLastActivityAt()).toBe(initialPersisted);

      events.length = 0;
      await vi.advanceTimersByTimeAsync(30_000);
      const watchdogEarlyTs = new Date().toISOString();
      lastActivity.set(p1, watchdogEarlyTs);
      await vi.advanceTimersByTimeAsync(30_000);
      const watchdogDueTs = new Date().toISOString();
      lastActivity.set(p1, watchdogDueTs);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(events).toHaveLength(1);
      const secondUpsert = events[0];
      if (secondUpsert?.type !== "upsert") throw new Error("Expected upsert");
      expect(secondUpsert.run.peers[0]?.lastActivityAt).toBe(watchdogDueTs);
      expect(persistedLastActivityAt()).toBe(initialPersisted);

      read(p1);
      events.length = 0;
      await vi.advanceTimersByTimeAsync(90_000);
      lastActivity.set(p1, new Date().toISOString());
      for (const listener of stateListeners) listener(p1);
      expect(events).toEqual([]);
    } finally {
      off();
    }
  } finally {
    lastActivitySpy.mockRestore();
  }
});
