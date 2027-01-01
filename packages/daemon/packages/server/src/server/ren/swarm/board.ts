import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { copyFile, stat, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type {
  SwarmAttachment,
  SwarmClaim,
  SwarmCommitInput,
  SwarmMessage,
  SwarmPeer,
  SwarmPost,
  SwarmRun,
} from "@ren/protocol/ren/swarm";
import { mentionsPath, normalizePaths, prepareCommit } from "./git.js";
import type { SwarmStore } from "./store.js";

type Entry<T> = T extends SwarmMessage ? Omit<T, "id" | "createdAt"> : never;
export const now = () => new Date().toISOString();

function conflicts(run: SwarmRun, peer: SwarmPeer, paths: string[]) {
  return run.claims.filter(
    (c) =>
      c.peer !== peer.name &&
      paths.some((p) => p === c.path || p.startsWith(c.path + "/") || c.path.startsWith(p + "/")),
  );
}

function release(run: SwarmRun, peer: SwarmPeer, paths?: string[]) {
  const released: string[] = [];
  run.claims = run.claims.filter((c) => {
    if (c.peer !== peer.name || (paths && !paths.includes(c.path))) return true;
    released.push(c.path);
    return false;
  });
  return released;
}

export function createBoard(
  store: SwarmStore,
  changed: (run: SwarmRun) => void,
  refreshActivity: (id: string) => void,
) {
  const waiting = new Set<string>();
  const events = new EventEmitter();
  const expiry = new Map<string, ReturnType<typeof setTimeout>>();

  function prune(run: SwarmRun) {
    clearTimeout(expiry.get(run.id));
    expiry.delete(run.id);
    const timestamp = now();
    const claims = run.claims.filter((c) => c.expiresAt > timestamp);
    if (claims.length !== run.claims.length) {
      run.claims = claims;
      store.save(run);
      changed(run);
    }
    if (claims.length) {
      const next = Math.min(...claims.map((c) => Date.parse(c.expiresAt)));
      expiry.set(
        run.id,
        setTimeout(() => prune(run), Math.max(1, next - Date.now())),
      );
    }
  }

  function append(run: SwarmRun, entry: Entry<SwarmMessage>) {
    const message: SwarmMessage = { ...entry, createdAt: now(), id: ++run.messageCount };
    for (const peer of run.peers)
      if (peer.name !== entry.sender && peer.status === "active") peer.unreadCount++;
    store.save(run, message);
    changed(run);
    events.emit(run.id);
    return message;
  }

  function read(run: SwarmRun, peer: SwarmPeer) {
    const { messages, nextCursor } = store.messages(run.id, peer.lastReadId, 50, peer.name);
    peer.lastReadId = nextCursor ?? run.messageCount;
    peer.lastReadAt = now();
    peer.unreadCount -= messages.length;
    store.save(run);
    changed(run);
    return { messages, unread: peer.unreadCount };
  }

  function wait(run: SwarmRun, peer: SwarmPeer, signal: AbortSignal, timeoutSec = 180) {
    signal.throwIfAborted();
    return new Promise<ReturnType<typeof read> & { closed: boolean; timedOut: boolean }>(
      (resolve, reject) => {
        function cleanup() {
          clearTimeout(timer);
          waiting.delete(peer.agentId);
          refreshActivity(peer.agentId);
          events.off(run.id, check);
          signal.removeEventListener("abort", abort);
        }
        function abort() {
          cleanup();
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException("Aborted", "AbortError"),
          );
        }
        function check(timedOut = false) {
          const closed = run.status !== "active" || peer.status !== "active" || shuttingDown;
          if (!closed && !peer.unreadCount && !timedOut) return;
          cleanup();
          try {
            const result =
              closed || timedOut ? { messages: [], unread: peer.unreadCount } : read(run, peer);
            resolve({ ...result, closed, timedOut });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
        const timer = setTimeout(() => check(true), timeoutSec * 1000);
        events.on(run.id, check);
        signal.addEventListener("abort", abort, { once: true });
        if (!peer.unreadCount) {
          waiting.add(peer.agentId);
          refreshActivity(peer.agentId);
        }
        check();
      },
    );
  }

  async function post(run: SwarmRun, peer: SwarmPeer, input: SwarmPost) {
    if (!input.body && !input.attachments?.length) throw new Error("Expected text or attachments");
    const attachments: SwarmAttachment[] = [];
    try {
      for (const raw of input.attachments ?? []) {
        const src = resolve(run.worktree, raw);
        const info = await stat(src);
        if (!info.isFile() || info.size > 16 * 1024 * 1024)
          throw new Error("Expected a file up to 16 MiB");
        const name =
          basename(src)
            .replace(/[^A-Za-z0-9._-]+/g, "_")
            .replace(/^[._]+/, "")
            .slice(-160) || "attachment";
        const path = join(store.directory, run.id, "attachments", randomUUID() + "-" + name);
        await copyFile(src, path);
        attachments.push({ name, path, size: info.size });
      }
      if (shuttingDown || run.status !== "active" || peer.status !== "active")
        throw new Error("Inactive peer");
      const message = append(run, {
        kind: "chat",
        sender: peer.name,
        body: input.body ?? "",
        attachments,
      });
      return { message, unread: peer.unreadCount };
    } catch (error) {
      await Promise.allSettled(attachments.map((a) => unlink(a.path)));
      throw error;
    }
  }

  function claim(run: SwarmRun, peer: SwarmPeer, input: SwarmClaim) {
    const paths = normalizePaths(run.worktree, input.paths);
    prune(run);
    const warnings = conflicts(run, peer, paths);
    release(run, peer, paths);
    const expiresAt = new Date(Date.now() + (input.ttlSec ?? 600) * 1000).toISOString();
    run.claims.push(
      ...paths.map((path) => ({ peer: peer.name, path, note: input.note, expiresAt })),
    );
    append(run, { kind: "claim", sender: peer.name, paths, body: input.note ?? "" });
    prune(run);
    return { paths, expiresAt, conflicts: warnings, unread: peer.unreadCount };
  }

  function relinquish(run: SwarmRun, peer: SwarmPeer, paths?: string[]) {
    const released = release(run, peer, paths && normalizePaths(run.worktree, paths));
    if (released.length)
      append(run, { kind: "release", sender: peer.name, paths: released, body: "" });
    return { released, unread: peer.unreadCount };
  }

  function gate(run: SwarmRun, peer: SwarmPeer, paths: string[]) {
    const mentions = mentionsPath(paths);
    const stale = Date.now() - Date.parse(peer.lastReadAt) > 90000;
    let cursor: number | null = peer.lastReadId;
    while (cursor !== null) {
      const page = store.messages(run.id, cursor, 50, peer.name);
      if (stale || page.messages.some((m) => m.kind === "user" || mentions(m)))
        return page.messages;
      cursor = page.nextCursor;
    }
    return null;
  }

  async function commit(run: SwarmRun, peer: SwarmPeer, input: SwarmCommitInput) {
    const paths = normalizePaths(run.worktree, input.paths);
    const write = await prepareCommit(run.worktree, run.branch, paths);
    prune(run);
    const claimWarnings = conflicts(run, peer, paths);
    const unreadMessages = !input.allowUnread && peer.unreadCount && gate(run, peer, paths);
    if (unreadMessages) return { ok: false, blocked: true, unreadMessages, claimWarnings };
    const result = await write(input.message);
    const released = input.keepClaims ? [] : release(run, peer, result.files);
    run.commitCount++;
    peer.commitCount++;
    run.recentCommits = [...run.recentCommits.slice(-2), result];
    append(run, { kind: "commit", sender: peer.name, body: result.subject, ...result });
    return {
      ok: true,
      blocked: false,
      ...result,
      released,
      claimWarnings,
      unread: peer.unreadCount,
    };
  }

  function done(run: SwarmRun, peer: SwarmPeer, summary?: string) {
    peer.status = "signed_off";
    delete peer.activity;
    peer.summary = summary;
    release(run, peer);
    if (++run.signedOffCount === run.peers.length) {
      run.status = "finished";
      run.finishedAt = now();
      run.claims = [];
    }
    append(run, { kind: "done", sender: peer.name, body: summary ?? "" });
    prune(run);
    return { status: run.status, signedOffCount: run.signedOffCount, peerCount: run.peers.length };
  }

  let shuttingDown = false;
  return {
    prune,
    read,
    wait,
    isWaiting: (id: string) => waiting.has(id),
    post,
    claim,
    relinquish,
    commit,
    done,
    note(run: SwarmRun, body: string) {
      return append(run, { kind: "user", sender: "user", body });
    },
    close(run: SwarmRun) {
      clearTimeout(expiry.get(run.id));
      expiry.delete(run.id);
      events.emit(run.id);
    },
    dispose() {
      shuttingDown = true;
      for (const id of events.eventNames()) events.emit(id);
      for (const timer of expiry.values()) clearTimeout(timer);
    },
  };
}
