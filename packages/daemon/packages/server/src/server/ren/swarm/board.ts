import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { copyFile, stat, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  SWARM_WAIT_DEFAULT_TIMEOUT_SEC,
  SWARM_WAIT_MAX_TIMEOUT_SEC,
  type SwarmAttachment,
  type SwarmClaim,
  type SwarmCommitInput,
  type SwarmMessage,
  type SwarmPeer,
  type SwarmPost,
  type SwarmRun,
} from "@ren/protocol/ren/swarm";
import { mentionsPath, normalizePaths, prepareCommit } from "./git.js";
import type { SwarmStore } from "./store.js";

type Entry<T> = T extends SwarmMessage ? Omit<T, "id" | "createdAt"> : never;
export const now = () => new Date().toISOString();

const SUBSTANTIVE_KINDS: readonly SwarmMessage["kind"][] = ["chat", "user", "done"];
const DEFAULT_WAIT_COALESCE_MS = 250;
const DEFAULT_READ_PERSIST_MS = 30_000;

export interface BoardOptions {
  waitCoalesceMs?: number;
  readPersistMs?: number;
}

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
  options?: BoardOptions,
) {
  const coalesceMs = options?.waitCoalesceMs ?? DEFAULT_WAIT_COALESCE_MS;
  const readPersistMs = options?.readPersistMs ?? DEFAULT_READ_PERSIST_MS;
  const waiting = new Set<string>();
  const events = new EventEmitter();
  const expiry = new Map<string, ReturnType<typeof setTimeout>>();
  const persistedReadAt = new Map<string, number>();

  function touchPeer(run: SwarmRun, peer: SwarmPeer, persistIfUnstalled = false) {
    const wasStalled = Boolean(peer.stalledSince);
    peer.lastActivityAt = now();
    delete peer.stalledSince;
    if (persistIfUnstalled && wasStalled) {
      store.save(run);
      changed(run);
    }
  }

  function hasSubstantiveUnread(run: SwarmRun, peer: SwarmPeer) {
    return (
      peer.unreadCount > 0 &&
      store.hasUnreadKind(run.id, peer.lastReadId, peer.name, SUBSTANTIVE_KINDS)
    );
  }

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
    const timestamp = now();
    const nowMs = Date.parse(timestamp);
    const wasStalled = Boolean(peer.stalledSince);
    const prevUnread = peer.unreadCount;
    let prevPersistedMs = persistedReadAt.get(peer.agentId);
    if (prevPersistedMs === undefined) {
      prevPersistedMs = Date.parse(peer.lastReadAt);
      if (Number.isFinite(prevPersistedMs)) persistedReadAt.set(peer.agentId, prevPersistedMs);
    }
    peer.lastReadId = nextCursor ?? run.messageCount;
    peer.lastReadAt = timestamp;
    peer.lastActivityAt = timestamp;
    delete peer.stalledSince;
    peer.unreadCount = Math.max(0, peer.unreadCount - messages.length);
    const readChanged = messages.length > 0 || peer.unreadCount !== prevUnread || wasStalled;
    const stalePersist =
      !Number.isFinite(prevPersistedMs) || nowMs - prevPersistedMs >= readPersistMs;
    if (readChanged) {
      persistedReadAt.set(peer.agentId, nowMs);
      store.save(run);
      changed(run);
    } else if (stalePersist) {
      persistedReadAt.set(peer.agentId, nowMs);
      store.save(run);
    }
    return { messages, unread: peer.unreadCount };
  }

  function readAll(run: SwarmRun, peer: SwarmPeer) {
    const messages: SwarmMessage[] = [];
    let cursor: number | null = peer.lastReadId;
    while (cursor !== null) {
      const page = store.messages(run.id, cursor, 50, peer.name);
      messages.push(...page.messages);
      cursor = page.nextCursor;
    }
    const timestamp = now();
    peer.lastReadId = run.messageCount;
    peer.lastReadAt = timestamp;
    peer.lastActivityAt = timestamp;
    delete peer.stalledSince;
    peer.unreadCount = 0;
    persistedReadAt.set(peer.agentId, Date.parse(timestamp));
    store.save(run);
    changed(run);
    return { messages, unread: peer.unreadCount };
  }

  function wait(
    run: SwarmRun,
    peer: SwarmPeer,
    signal: AbortSignal,
    timeoutSec = SWARM_WAIT_DEFAULT_TIMEOUT_SEC,
  ) {
    signal.throwIfAborted();
    const boundedTimeoutSec = Math.min(
      Math.max(1, Math.trunc(timeoutSec)),
      SWARM_WAIT_MAX_TIMEOUT_SEC,
    );
    touchPeer(run, peer);
    return new Promise<ReturnType<typeof read> & { closed: boolean; timedOut: boolean }>(
      (resolve, reject) => {
        let coalesceTimer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        function cleanup() {
          clearTimeout(timer);
          clearTimeout(coalesceTimer);
          coalesceTimer = undefined;
          waiting.delete(peer.agentId);
          refreshActivity(peer.agentId);
          events.off(run.id, onEvent);
          signal.removeEventListener("abort", abort);
        }
        function finish(closed: boolean, timedOut: boolean) {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            const result =
              closed || timedOut ? { messages: [], unread: peer.unreadCount } : readAll(run, peer);
            resolve({ ...result, closed, timedOut });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
        function abort() {
          if (settled) return;
          settled = true;
          cleanup();
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException("Aborted", "AbortError"),
          );
        }
        function isClosed() {
          return run.status !== "active" || peer.status !== "active" || shuttingDown;
        }
        function onEvent() {
          if (isClosed()) {
            finish(true, false);
            return;
          }
          if (!hasSubstantiveUnread(run, peer)) return;
          if (coalesceMs <= 0) {
            finish(false, false);
            return;
          }
          if (!coalesceTimer) {
            coalesceTimer = setTimeout(() => {
              coalesceTimer = undefined;
              if (isClosed()) finish(true, false);
              else if (hasSubstantiveUnread(run, peer)) finish(false, false);
            }, coalesceMs);
          }
        }
        const timer = setTimeout(() => {
          if (isClosed()) finish(true, false);
          else if (hasSubstantiveUnread(run, peer)) finish(false, false);
          else finish(false, true);
        }, boundedTimeoutSec * 1000);
        events.on(run.id, onEvent);
        signal.addEventListener("abort", abort, { once: true });
        if (isClosed()) {
          finish(true, false);
          return;
        }
        if (hasSubstantiveUnread(run, peer)) {
          finish(false, false);
          return;
        }
        waiting.add(peer.agentId);
        refreshActivity(peer.agentId);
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
      touchPeer(run, peer);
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
    touchPeer(run, peer);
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
    touchPeer(run, peer);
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

  function unreadUserNotes(run: SwarmRun, peer: SwarmPeer) {
    if (!peer.unreadCount) return null;
    const notes: SwarmMessage[] = [];
    let cursor: number | null = peer.lastReadId;
    while (cursor !== null) {
      const page = store.messages(run.id, cursor, 50, peer.name);
      for (const message of page.messages) {
        if (message.kind === "user") notes.push(message);
      }
      cursor = page.nextCursor;
    }
    return notes.length ? notes : null;
  }

  async function commit(run: SwarmRun, peer: SwarmPeer, input: SwarmCommitInput) {
    const paths = normalizePaths(run.worktree, input.paths);
    const write = await prepareCommit(run.worktree, run.branch, paths);
    prune(run);
    const claimWarnings = conflicts(run, peer, paths);
    const unreadMessages = !input.allowUnread && peer.unreadCount && gate(run, peer, paths);
    if (unreadMessages) {
      touchPeer(run, peer, true);
      return { ok: false, blocked: true, unreadMessages, claimWarnings };
    }
    const result = await write(input.message);
    const released = input.keepClaims ? [] : release(run, peer, result.files);
    touchPeer(run, peer);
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
    const unreadMessages = unreadUserNotes(run, peer);
    if (unreadMessages) {
      touchPeer(run, peer, true);
      return {
        ok: false,
        blocked: true,
        unreadMessages,
        status: run.status,
        signedOffCount: run.signedOffCount,
        peerCount: run.peers.length,
      };
    }
    touchPeer(run, peer);
    peer.status = "signed_off";
    delete peer.activity;
    delete peer.stalledSince;
    delete peer.cancelledAt;
    persistedReadAt.delete(peer.agentId);
    peer.summary = summary;
    release(run, peer);
    if (++run.signedOffCount === run.peers.length) {
      run.status = "finished";
      run.finishedAt = now();
      run.claims = [];
    }
    append(run, { kind: "done", sender: peer.name, body: summary ?? "" });
    prune(run);
    return {
      ok: true,
      blocked: false,
      status: run.status,
      signedOffCount: run.signedOffCount,
      peerCount: run.peers.length,
    };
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
      for (const peer of run.peers) persistedReadAt.delete(peer.agentId);
      events.emit(run.id);
    },
    dispose() {
      shuttingDown = true;
      persistedReadAt.clear();
      for (const id of events.eventNames()) events.emit(id);
      for (const timer of expiry.values()) clearTimeout(timer);
    },
  };
}
