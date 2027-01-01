import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RenApi } from "@ren/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSwarmService, type SwarmHost } from "./service.js";

const goal = { name: "changes", goal: "Work together", peers: [{ name: "one" }, { name: "two" }] };
const send = vi.fn(async () => {});
const cancel = vi.fn(async () => {});
const create = vi.fn(async () => ({ cancel }));
const ren = {
  workspaces: { ref: () => ({ agents: { create } }) },
  agents: { ref: () => ({ send, cancel }) },
} as unknown as RenApi;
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
  onThreadStateChanged: () => () => undefined,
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
const open = () => createSwarmService(host, ren, join(root, "swarms"), ["swarm_done"]);
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const wait = (agentId: string, signal = new AbortController().signal) =>
  service.board.wait(...service.peer(agentId), signal);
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
