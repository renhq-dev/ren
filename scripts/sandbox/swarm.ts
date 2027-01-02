import { execFileSync } from "node:child_process";
import { copyFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SwarmMessage, SwarmRun } from "@ren/protocol/ren/swarm";
import type { SeededSwarmSpec } from "./types.ts";

export async function seedSwarms(
  specs: SeededSwarmSpec[],
  stateDir: string,
  workspaceId: string,
  worktree: string,
  ago: (seconds: number) => string,
) {
  const { SwarmStore } =
    await import("../../packages/daemon/packages/server/dist/server/server/ren/swarm/store.js");
  const directory = join(stateDir, "swarms");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim();
  const sha = git("rev-parse", "HEAD");
  const branch = git("branch", "--show-current");
  const commit = {
    sha,
    shortSha: sha.slice(0, 7),
    subject: git("log", "-1", "--format=%s"),
    files: git("ls-files").split("\n"),
  };
  const store = new SwarmStore(directory);
  try {
    for (const spec of specs) {
      const { id, originAgentId, name, goal, finished } = spec;
      const attachment = join(directory, id, "attachments", "ren.png");
      const start = finished ? 2700 : 870;
      const messages: SwarmMessage[] = [];
      type Entry<T> = T extends SwarmMessage ? Omit<T, "id" | "createdAt"> : never;
      const add = (message: Entry<SwarmMessage>) =>
        messages.push({
          ...message,
          id: messages.length + 1,
          createdAt: ago(start - 60 * (messages.length + 1)),
        });
      const lastPeer = spec.peers.at(-1);
      if (!lastPeer) throw new Error(`Seeded swarm "${spec.id}" requires at least one peer`);
      const author = lastPeer.title;
      const claims = finished
        ? []
        : [
            { peer: "astra-1", path: "src/cache/lru.ts", expiresAt: ago(-3600) },
            { peer: "neon-1", path: "src/stream/coalescer.ts", expiresAt: ago(-3600) },
          ];
      if (!finished) {
        add({
          kind: "chat",
          sender: "astra-1",
          body: "The cache invalidates on write. I’m checking the eviction order next.",
          attachments: [],
        });
        for (const c of claims) add({ kind: "claim", sender: c.peer, paths: [c.path], body: "" });
        add({
          kind: "chat",
          sender: "neon-1",
          body: "Waiting for permission to run the WebKit checks.",
          attachments: [],
        });
      }
      add({ kind: "commit", sender: author, ...commit, body: commit.subject });
      if (!finished) {
        add({
          kind: "chat",
          sender: "astra-2",
          body: "Checked the icon on Slate and Black.",
          attachments: [
            { path: attachment, name: "ren.png", size: (await stat("public/icon-192.png")).size },
          ],
        });
        add({ kind: "user", sender: "user", body: "Include the narrow phone in the final pass." });
      }
      for (const peer of spec.peers)
        if (finished || peer.title === author)
          add({ kind: "done", sender: peer.title, body: "Cache checks passed." });
      const run: SwarmRun = {
        id,
        originAgentId,
        name,
        goal,
        worktree,
        workspaceId,
        branch,
        baseCommit: sha,
        startedAt: ago(start),
        status: finished ? "finished" : "active",
        ...(finished ? { finishedAt: ago(1800) } : {}),
        peers: spec.peers.map((peer) => ({
          agentId: peer.id,
          name: peer.title,
          provider: peer.provider,
          model: peer.model,
          status: finished || peer.title === author ? "signed_off" : "active",
          ...(peer.liveScenario
            ? { activity: peer.liveScenario === "swarm-permission" ? "needs_input" : "working" }
            : {}),
          lastReadId: messages.length - Number(peer.title === "astra-1"),
          lastReadAt: ago(90),
          unreadCount: Number(peer.title === "astra-1"),
          commitCount: Number(peer.title === author),
        })),
        claims,
        signedOffCount: finished ? spec.peers.length : 1,
        messageCount: messages.length,
        commitCount: 1,
        recentCommits: [commit],
      };
      store.create(run);
      if (!finished) await copyFile("public/icon-192.png", attachment);
      for (const message of messages) store.save(run, message);
      store.delivered(id);
    }
  } finally {
    store.close();
  }
}
