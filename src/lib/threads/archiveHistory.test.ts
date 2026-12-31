import type { RenAgent } from "@ren/client";
import type {
  FetchAgentHistoryEntry,
  FetchRecentProviderSessionEntry,
} from "@ren/client/internal/daemon-client";
import { flush as flushSolid, createRoot, createSignal, untrack } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import {
  createArchivedList,
  createHeldRows,
  createHistoryList,
  describeHistoryError,
  describeSessionErrors,
  filterHistory,
  historyPageCache,
  importRecentSession,
  loadArchivedThreads,
  loadArchivedWorktrees,
  loadRecentSessions,
  mergeHistoryItems,
  pruneRestoredWorktree,
  pruneResumedThread,
  restoreArchivedWorktree,
  resumeArchivedThread,
  toArchivedThread,
  toArchivedWorktree,
  toRecentSession,
  type ArchivedThread,
  type ArchivedWorktree,
  type HistoryResumeClient,
  type HistoryRestoreClient,
} from "./archiveHistory";
import { asHostId } from "../daemon/hostRef";
import { pickActiveOption } from "../sidebar/switcherHistory";
import { must } from "../../test/assert";

const ARCHIVED_AT = "2026-12-14T10:00:00.000Z";
const CHILD = { labels: { "ren.parent-agent-id": "parent" } };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const makeEntry = (agent: Partial<RenAgent> = {}, project: Record<string, unknown> = {}) =>
  ({
    agent: {
      id: "thread-1",
      title: "Fix login",
      provider: "claude",
      model: "claude-opus-5-5",
      cwd: "/Users/me/worktrees/login-fix",
      workspaceId: "ws-1",
      updatedAt: "2026-12-13T10:00:00.000Z",
      archivedAt: ARCHIVED_AT,
      persistence: { provider: "claude", sessionId: "s1" },
      ...agent,
    },
    project: {
      projectName: "ren",
      workspaceName: "Login",
      checkout: { currentBranch: "login-fix" },
      ...project,
    },
  }) as unknown as FetchAgentHistoryEntry;

const makeWorktree = (overrides: Partial<Parameters<typeof toArchivedWorktree>[0]> = {}) => ({
  workspaceId: "ws-1",
  projectId: "prj",
  projectName: "ren",
  name: "Login",
  branch: "login-fix",
  archivedAt: ARCHIVED_AT,
  agents: [{ id: "thread-1", title: "Fix login", provider: "claude" }],
  ...overrides,
});

const makeSession = (
  overrides: Partial<FetchRecentProviderSessionEntry> = {},
): FetchRecentProviderSessionEntry => ({
  providerId: "claude",
  providerLabel: "Claude",
  providerHandleId: "handle-1",
  cwd: "/Users/me/ren",
  title: "Session",
  firstPromptPreview: "First prompt",
  lastPromptPreview: "Last prompt",
  lastActivityAt: ARCHIVED_AT,
  ...overrides,
});

describe("history mapping, filtering, and loaders", () => {
  it("maps archived threads, worktrees, and sessions with fallbacks and vocabulary translation", () => {
    expect(toArchivedThread(makeEntry())).toMatchObject({
      id: "thread-1",
      context: "ren / login-fix",
      unavailableReason: null,
    });
    expect(toArchivedThread(makeEntry({}, { checkout: { currentBranch: null } })).context).toBe(
      "ren / Login",
    );
    expect(toArchivedThread({ ...makeEntry(), project: null }).context).toBe(
      "~/worktrees/login-fix",
    );
    expect(toArchivedThread(makeEntry({ persistence: null })).unavailableReason).toContain(
      "No saved history to resume",
    );
    expect(
      toArchivedThread(makeEntry({ providerUnavailable: true, persistence: null }))
        .unavailableReason,
    ).toContain("Claude Code");

    expect(toArchivedWorktree(makeWorktree())).toMatchObject({
      id: "ws-1",
      context: "ren / login-fix",
      isGit: true,
      lastThreadId: "thread-1",
    });
    expect(toArchivedWorktree(makeWorktree({ name: "login-fix" })).context).toBe("ren");
    expect(
      toArchivedWorktree(
        makeWorktree({ projectId: null, projectName: null, name: "", branch: null }),
      ),
    ).toMatchObject({ title: "", context: "", isGit: false });
    expect(
      toArchivedWorktree(makeWorktree({ projectId: null, projectName: null, name: "scratch" })),
    ).toMatchObject({ title: "scratch", context: "login-fix" });

    expect(toRecentSession(makeSession({ title: null, firstPromptPreview: "a\n  b" })).title).toBe(
      "a b",
    );
    expect(
      toRecentSession(
        makeSession({ title: null, firstPromptPreview: null, lastPromptPreview: null }),
      ).title,
    ).toBe("Untitled session");
    expect(toRecentSession(makeSession()).id).not.toBe(
      toRecentSession(makeSession({ providerId: "codex" })).id,
    );
    expect(
      mergeHistoryItems(
        [
          { id: "a", v: 1 },
          { id: "b", v: 1 },
        ],
        [
          { id: "b", v: 2 },
          { id: "c", v: 1 },
        ],
      ),
    ).toEqual([
      { id: "a", v: 1 },
      { id: "b", v: 2 },
      { id: "c", v: 1 },
    ]);
    const thread = toArchivedThread(makeEntry({ cwd: "/home/dev/repo" }));
    expect(filterHistory([thread], "~/repo")).toEqual([thread]);
    expect(filterHistory([thread], "/home/dev/repo")).toEqual([thread]);
    expect(filterHistory([thread], "REN missing")).toEqual([]);
    expect(describeHistoryError(new Error("The archived workspace has 2 agents"))).toBe(
      "The archived worktree has 2 threads",
    );
    expect(describeHistoryError(null)).toBe("Something went wrong");
    expect(describeSessionErrors([])).toBeNull();
  });

  it("loads archived threads, caps worktree limit at 200, and reports partial recent-session errors", async () => {
    const fetchAgentHistory = vi.fn(async () => ({
      requestId: "r",
      entries: [makeEntry(), makeEntry({ id: "live", archivedAt: null })],
      pageInfo: { nextCursor: "c2", prevCursor: null, hasMore: true },
    }));
    const page = await loadArchivedThreads({ fetchAgentHistory }, "login", "c1");
    expect([page.items.map((i) => i.id), page.next]).toEqual([["thread-1"], "c2"]);

    const listArchivedWorkspaces = vi.fn(async () => ({
      workspaces: [makeWorktree()],
      hasMore: true,
    }));
    expect((await loadArchivedWorktrees({ listArchivedWorkspaces }, "", null)).next).toBe(60);
    expect((await loadArchivedWorktrees({ listArchivedWorkspaces }, "", 180)).next).toBe(200);
    const capped = await loadArchivedWorktrees({ listArchivedWorkspaces }, "", 200);
    expect(capped.next).toEqual({ archivedAt: ARCHIVED_AT, workspaceId: "ws-1" });
    const repeated = await loadArchivedWorktrees({ listArchivedWorkspaces }, "", capped.next);
    expect(listArchivedWorkspaces).toHaveBeenLastCalledWith({ limit: 200, before: capped.next });
    expect(repeated.next).toBeNull();
    expect(repeated.replacesPrevious).toBe(false);

    const sessions = await loadRecentSessions(
      {
        fetchRecentProviderSessions: async () => ({
          requestId: "r",
          entries: [makeSession()],
          providerErrors: [
            { provider: "codex", message: "boom" },
            { provider: "opencode", message: "boom" },
          ],
        }),
      },
      "",
    );
    expect(sessions.items).toHaveLength(1);
    expect(sessions.notice).toContain("Codex, OpenCode");
  });
});

describe("archives across hosts", () => {
  const page = (ids: string[], nextCursor: string | null = null, archivedAt = ARCHIVED_AT) => ({
    entries: ids.map((id) => makeEntry({ id, archivedAt })),
    pageInfo: { hasMore: !!nextCursor, nextCursor },
  });
  const host = (label: string, id: string | null) => ({
    hostId: id ? asHostId(id) : null,
    label,
    client: {
      fetchAgentHistory: vi.fn().mockResolvedValue(page(["same"])),
      listArchivedWorkspaces: vi
        .fn()
        .mockResolvedValue({ workspaces: [makeWorktree()], hasMore: false }),
      fetchRecentProviderSessions: vi.fn(),
    },
  });
  const setup = () => {
    const primary = host("Studio", null);
    const peer = host("Mini", "srv");
    const hosts = [primary, peer];
    return {
      primary: primary.client,
      peer: peer.client,
      threads: createArchivedList(hosts, "threads", loadArchivedThreads),
      worktrees: createArchivedList(hosts, "worktrees", loadArchivedWorktrees),
    };
  };

  it("merges by archive time and key and advances just the remaining host cursors", async () => {
    const { primary, peer, threads, worktrees } = setup();
    peer.fetchAgentHistory
      .mockResolvedValueOnce(page(["same"], "more", "2026-12-15T00:00:00Z"))
      .mockResolvedValueOnce(page(["same", "older"], null, "2026-12-11T00:00:00Z"));
    primary.listArchivedWorkspaces
      .mockResolvedValueOnce({ workspaces: [makeWorktree()], hasMore: true })
      .mockResolvedValueOnce({
        workspaces: [
          makeWorktree(),
          makeWorktree({ workspaceId: "new", archivedAt: "2026-12-16T00:00:00Z" }),
        ],
        hasMore: false,
      });
    await Promise.all([threads.search(""), worktrees.search("")]);
    expect(threads.visible("").map((t) => t.id)).toEqual(["srv:same", "same"]);
    expect(threads.visible("mini login")).toMatchObject([
      { id: "srv:same", locationId: "srv:ws-1" },
    ]);
    expect(filterHistory(worktrees.visible(""), "mini")).toMatchObject([
      { id: "srv:ws-1", lastThreadId: "thread-1" },
    ]);
    expect(threads.canLoadMore() && worktrees.canLoadMore()).toBe(true);
    await Promise.all([threads.loadMore(), worktrees.loadMore()]);
    expect(primary.fetchAgentHistory).toHaveBeenCalledTimes(1);
    expect(peer.listArchivedWorkspaces).toHaveBeenCalledTimes(1);
    expect(peer.fetchAgentHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filter: { archivedOnly: true, excludeSubagents: true },
        page: { cursor: "more", limit: 30 },
      }),
    );
    expect(primary.listArchivedWorkspaces).toHaveBeenLastCalledWith({ limit: 60 });
    expect(threads.visible("").map((t) => t.id)).toEqual(["same", "srv:older", "srv:same"]);
    expect(worktrees.visible("").map((w) => w.id)).toEqual(["new", "srv:ws-1", "ws-1"]);
    expect(threads.canLoadMore() || worktrees.canLoadMore()).toBe(false);
    await threads.search("mini login");
    expect(peer.fetchAgentHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "login" }),
    );
    expect(primary.fetchAgentHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "mini login" }),
    );
  });

  it("keeps ordinary search terms intact when they occur inside a host name", async () => {
    const peer = host("Buildbox Mini", "srv");
    const threads = createArchivedList([peer], "threads", loadArchivedThreads);
    await threads.search("");
    expect(threads.visible("ui")).toEqual([]);
    expect(threads.visible("mini login")).toHaveLength(1);
    await threads.search("Mini fix ui");
    expect(peer.client.fetchAgentHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "fix ui" }),
    );
  });

  it("keeps healthy pages during a partial failure and retries only the failed source", async () => {
    const { primary, peer, threads } = setup();
    peer.fetchAgentHistory.mockRejectedValueOnce(new Error("offline"));
    await threads.search("");
    expect(threads.errors()).toEqual([expect.stringContaining("Mini")]);
    expect(threads.allFailed()).toBe(false);
    expect(threads.visible("").map((t) => t.id)).toEqual(["same"]);
    await threads.retry();
    expect(threads.errors()).toEqual([]);
    expect(threads.visible("").map((t) => t.id)).toEqual(["same", "srv:same"]);
    expect(primary.fetchAgentHistory).toHaveBeenCalledTimes(1);
  });

  it.each(["resume", "restore"])(
    "prunes only the owning client's paired cache on %s",
    async (action) => {
      const { primary, peer, threads, worktrees } = setup();
      await Promise.all([threads.search(""), worktrees.search("")]);
      const thread = must(threads.visible("mini")[0]);
      const tree = must(worktrees.visible("mini")[0]);
      if (action === "resume") pruneResumedThread(threads.clientFor(thread.id), thread);
      else pruneRestoredWorktree(worktrees.clientFor(tree.id), tree);
      for (const section of ["threads", "worktrees"]) {
        expect(historyPageCache(peer, section).read()?.items).toEqual([]);
        expect(historyPageCache(primary, section).read()?.items).toHaveLength(1);
      }
    },
  );
});

describe("createHistoryList & cache", () => {
  type Page = { items: ReturnType<typeof item>[]; next: string | null };
  const item = (id: string) => ({ id, title: id, context: "", timestamp: "", searchText: id });
  const setup = () => {
    const calls: {
      query: string;
      cursor: string | null;
      resolve: (p: Page) => void;
      reject: (e: unknown) => void;
    }[] = [];
    const list = createHistoryList<ReturnType<typeof item>, string>(
      (query, cursor) =>
        new Promise((resolve, reject) => calls.push({ query, cursor, resolve, reject })),
    );
    return { calls, list, ids: (q = "") => list.visible(q).map((e) => e.id) };
  };

  it("ignores stale searches, guards invalidated rows from pickActiveOption, paginates without duplicates, and retries failed pages", async () => {
    const { calls, list, ids } = setup();
    void list.search("a");
    void list.search("ab");
    must(calls[1]).resolve({ items: [item("new")], next: null });
    await flush();
    must(calls[0]).resolve({ items: [item("old")], next: "c" });
    await flush();
    expect([ids("ab"), list.canLoadMore(), list.loading()]).toEqual([["new"], false, null]);

    list.invalidate();
    const live = (q: string) =>
      pickActiveOption(
        list.visible(q).map((e) => ({ key: e.id, live: list.isCurrent(q) })),
        "new",
        (o) => o.live,
      )?.key;
    expect(live("n")).toBeUndefined();
    void list.search("");
    must(calls[2]).resolve({ items: [item("a"), item("b")], next: "c1" });
    await flush();
    expect(live("")).toBe("a");

    void list.loadMore();
    void list.loadMore();
    expect(calls).toHaveLength(4);
    must(calls[3]).reject(new Error("Agent store is busy"));
    await flush();
    expect([list.error(), ids()]).toEqual(["Thread store is busy", ["a", "b"]]);
    void list.retry();
    flushSolid();
    expect([list.error(), must(calls[4]).cursor]).toEqual([null, "c1"]);
    must(calls[4]).resolve({ items: [item("b"), item("c")], next: null });
    await flush();
    expect(ids()).toEqual(["a", "b", "c"]);
    void list.loadMore();
    expect(calls).toHaveLength(5);
  });

  it("paints cached page immediately, refreshes in background, and keeps cache on error", async () => {
    const client = {};
    const listArchivedWorkspaces = vi
      .fn()
      .mockResolvedValueOnce({ workspaces: [makeWorktree({ workspaceId: "a" })], hasMore: false })
      .mockResolvedValueOnce({ workspaces: [makeWorktree({ workspaceId: "b" })], hasMore: false })
      .mockRejectedValueOnce(new Error("offline"));
    const open = () =>
      createHistoryList<ArchivedWorktree, Parameters<typeof loadArchivedWorktrees>[2]>(
        (query, cursor) => loadArchivedWorktrees({ listArchivedWorkspaces }, query, cursor),
        historyPageCache(client, "worktrees"),
      );
    const first = open();
    await first.search("");
    expect(first.loading()).toBeNull();
    const second = open();
    expect(second.visible("").map((w) => w.id)).toEqual(["a"]);
    const refresh = second.search("");
    expect([second.loading(), second.isCurrent("", "a")]).toEqual([null, true]);
    await refresh;
    expect(second.visible("").map((w) => w.id)).toEqual(["b"]);
    const third = open();
    await third.search("");
    expect(listArchivedWorkspaces).toHaveBeenCalledTimes(3);
    expect([third.visible("").map((w) => w.id), third.error()]).toEqual([["b"], null]);
  });

  it("prunes co-archived threads by archive timestamp and ignores stale in-flight revalidations", async () => {
    const EARLIER = "2026-12-13T09:00:00.000Z";
    const client = {};
    const threadsCache = historyPageCache<ArchivedThread, string>(client, "threads");
    const worktreesCache = historyPageCache<ArchivedWorktree, number>(client, "worktrees");

    let resolveRevalidate!: (page: { items: ArchivedThread[]; next: null }) => void;
    const seedThreads = [
      toArchivedThread(makeEntry({ id: "t1", workspaceId: "ws-1", archivedAt: ARCHIVED_AT })),
      toArchivedThread(makeEntry({ id: "t2", workspaceId: "ws-1", archivedAt: ARCHIVED_AT })),
      toArchivedThread(makeEntry({ id: "t3", workspaceId: "ws-1", archivedAt: EARLIER })),
    ];
    threadsCache.write({ items: seedThreads, next: null });
    worktreesCache.write({
      items: [toArchivedWorktree(makeWorktree({ workspaceId: "ws-1", archivedAt: ARCHIVED_AT }))],
      next: null,
    });

    const revalidating = createHistoryList<ArchivedThread, string>(
      () =>
        new Promise((resolve) => {
          resolveRevalidate = resolve;
        }),
      threadsCache,
    );
    void revalidating.search("");
    pruneResumedThread(client, { id: "t1", locationId: "ws-1", timestamp: ARCHIVED_AT });
    resolveRevalidate({ items: seedThreads, next: null });
    await flush();
    expect(threadsCache.read()?.items.map((t) => t.id)).toEqual(["t3"]);
    expect(worktreesCache.read()?.items).toEqual([]);

    threadsCache.write({ items: seedThreads, next: null });
    worktreesCache.write({ items: [], next: null });
    pruneResumedThread(client, { id: "t1", locationId: "ws-1", timestamp: ARCHIVED_AT });
    expect(threadsCache.read()?.items.map((t) => t.id)).toEqual(["t3"]);

    threadsCache.write({ items: seedThreads, next: null });
    worktreesCache.write({
      items: [toArchivedWorktree(makeWorktree({ workspaceId: "ws-1", archivedAt: ARCHIVED_AT }))],
      next: null,
    });
    pruneRestoredWorktree(client, { id: "ws-1", timestamp: ARCHIVED_AT });
    expect(threadsCache.read()?.items.map((t) => t.id)).toEqual(["t3"]);
    expect(worktreesCache.read()?.items).toEqual([]);
    pruneResumedThread(null, { id: "t1", locationId: "ws-1", timestamp: ARCHIVED_AT });
  });
});

describe("resume, restore, and import recovery", () => {
  type Recovery = Awaited<ReturnType<HistoryRestoreClient["inspectWorkspaceRecovery"]>>;
  const unavailable = (reason: string, message = ""): Recovery => ({
    kind: "unavailable",
    workspaceId: "ws-1",
    reason,
    message,
  });
  const recoverable: Recovery = {
    kind: "recoverable",
    workspaceId: "ws-1",
    workspaceName: "Login",
    action: "restore",
    branch: "login-fix",
  };

  const setup = (recovery: Recovery) => {
    const log: string[] = [];
    const client = {
      inspectWorkspaceRecovery: async () => recovery,
      restoreWorkspace: async (id: string) => void log.push(`restore ${id}`),
    } as unknown as HistoryRestoreClient;
    return { client, log };
  };

  it("resumes an archived thread under its own ID, leaves a live one alone, and fails without a session", async () => {
    const persistence = { provider: "claude", sessionId: "s1" };
    const resumeAgent = vi.fn(async () => ({ id: "thread-1", archivedAt: null }) as RenAgent);
    const resume = (agent: Partial<RenAgent> | null) =>
      resumeArchivedThread(
        {
          fetchAgent: async () =>
            agent ? { agent: { id: "thread-1", ...agent }, project: null } : null,
          resumeAgent,
        } as unknown as HistoryResumeClient,
        "thread-1",
      );

    expect((await resume({ archivedAt: null, persistence })).id).toBe("thread-1");
    expect(resumeAgent).not.toHaveBeenCalled();

    expect((await resume({ archivedAt: ARCHIVED_AT, persistence })).archivedAt).toBeNull();
    expect(resumeAgent).toHaveBeenCalledExactlyOnceWith(persistence, undefined, {
      agentId: "thread-1",
    });

    resumeAgent.mockRejectedValueOnce(new Error("Branch is checked out elsewhere"));
    await expect(resume({ archivedAt: ARCHIVED_AT, persistence })).rejects.toThrow(
      "checked out elsewhere",
    );
    await expect(resume({ archivedAt: ARCHIVED_AT, persistence: null })).rejects.toThrow(
      "couldn't be resumed",
    );
    await expect(resume(null)).rejects.toThrow("couldn't be resumed");
  });

  it("shares concurrent resumes per daemon and thread, releasing failures for retry", async () => {
    const resumeAgent = vi
      .fn(async () => ({ id: "t1" }))
      .mockRejectedValueOnce(new Error("Offline"));
    const client = {
      fetchAgent: async () => makeEntry(),
      resumeAgent,
    } as unknown as HistoryResumeClient;
    const resume = () => resumeArchivedThread(client, "t1");
    const first = resume();
    expect(resume()).toBe(first);
    await expect(first).rejects.toThrow("Offline");
    await Promise.all([resume(), resume(), resumeArchivedThread({ ...client }, "t1")]);
    expect(resumeAgent).toHaveBeenCalledTimes(3);
  });

  it("recovers the worktree once while each caller selects its own last thread", async () => {
    const { client, log } = setup(recoverable);
    const full = Object.assign(client, {
      fetchAgents: async () => ({
        entries: [{ agent: { id: "a" } }, { agent: { id: "b" } }],
        pageInfo: { hasMore: false },
      }),
    });
    const results = await Promise.all(
      ["a", "b"].map((lastThreadId) => restoreArchivedWorktree(full, { id: "ws-1", lastThreadId })),
    );
    expect(log).toEqual(["restore ws-1"]);
    expect(results.map((thread) => thread?.id)).toEqual(["a", "b"]);
  });

  it("restores a worktree preferring last top-level thread across pages before falling back to child threads", async () => {
    const { client, log } = setup(recoverable);
    const fetchAgents = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [{ agent: { id: "child", ...CHILD } }],
        pageInfo: { hasMore: true, nextCursor: "c2", prevCursor: null },
      })
      .mockResolvedValueOnce({
        entries: [{ agent: { id: "other" } }, { agent: { id: "last" } }],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      });
    const full = Object.assign(client, { fetchAgents }) as unknown as HistoryRestoreClient;
    expect((await restoreArchivedWorktree(full, { id: "ws-1", lastThreadId: "last" }))?.id).toBe(
      "last",
    );
    expect(log).toEqual(["restore ws-1"]);
    expect(fetchAgents).toHaveBeenLastCalledWith({
      filter: { workspaceId: "ws-1" },
      page: { limit: 200, cursor: "c2" },
    });

    const childOnly = setup(unavailable("workspace_not_archived"));
    const fetchChild = vi.fn(async () => ({
      entries: [{ agent: { id: "c", ...CHILD } }],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }));
    expect(
      (
        await restoreArchivedWorktree(
          Object.assign(childOnly.client, {
            fetchAgents: fetchChild,
          }) as unknown as HistoryRestoreClient,
          { id: "ws-1", lastThreadId: "last" },
        )
      )?.id,
    ).toBe("c");
  });

  it("restores nothing when the worktree is live and reports an unavailable one", async () => {
    const fetchAgents = vi.fn(async () => ({
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }));
    const live = setup(unavailable("workspace_not_archived"));
    expect(
      await restoreArchivedWorktree(
        Object.assign(live.client, { fetchAgents }) as unknown as HistoryRestoreClient,
        { id: "ws-1", lastThreadId: null },
      ),
    ).toBeNull();
    expect(live.log).toEqual([]);
    const gone = setup(unavailable("project_not_found", "The project is gone"));
    await expect(
      restoreArchivedWorktree(gone.client, { id: "ws-1", lastThreadId: null }),
    ).rejects.toThrow("The project is gone");
  });

  it("imports a session by its handle and folder", async () => {
    const importAgent = vi.fn(async () => ({ id: "imported" }) as RenAgent);
    const session = toRecentSession({
      providerId: "claude",
      providerLabel: "Claude",
      providerHandleId: "s1",
      cwd: "/gone",
      title: "t",
      firstPromptPreview: null,
      lastPromptPreview: null,
      lastActivityAt: ARCHIVED_AT,
    });
    expect((await importRecentSession({ importAgent }, session)).id).toBe("imported");
    expect(importAgent).toHaveBeenCalledExactlyOnceWith({
      providerId: "claude",
      providerHandleId: "s1",
      cwd: "/gone",
    });
  });
});

describe("createHeldRows", () => {
  it("waits for both groups together, drops held rows on match or failure, and keeps held rows unpickable", async () => {
    type Page = {
      items: Array<{
        id: string;
        title: string;
        context: string;
        timestamp: string;
        searchText: string;
      }>;
      next: null;
    };
    const page = (...ids: string[]): Page => ({
      items: ids.map((id) => ({ id, title: id, context: "", timestamp: "", searchText: id })),
      next: null,
    });
    const calls: { resolve: (p: Page) => void; reject: (e: unknown) => void }[] = [];
    const makeList = () =>
      createHistoryList<Page["items"][number], string>(
        () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
      );
    const threads = makeList();
    const worktrees = makeList();
    const lists = [threads, worktrees];
    const [query, setQuery] = createSignal("");
    const held = createRoot(() =>
      createHeldRows(
        () => ({ threads: threads.visible(query()), worktrees: worktrees.visible(query()) }),
        () => lists.some((l) => l.loading() === "list"),
        lists,
      ),
    );
    const ids = () => ({
      threads: held().threads.map((r) => r.id),
      worktrees: held().worktrees.map((r) => r.id),
    });
    const active = () =>
      pickActiveOption(
        [
          ...held().threads.map((r) => ({ list: threads, key: r.id })),
          ...held().worktrees.map((r) => ({ list: worktrees, key: r.id })),
        ],
        null,
        (o) => o.list.isCurrent(untrack(query), o.key),
      )?.key;

    lists.forEach((l) => void l.search(""));
    must(calls[0]).resolve(page("login"));
    await flush();
    expect(ids()).toEqual({ threads: [], worktrees: [] });
    must(calls[1]).resolve(page("login-tree"));
    await flush();
    expect([ids(), active()]).toEqual([{ threads: ["login"], worktrees: ["login-tree"] }, "login"]);

    setQuery("zz");
    lists.forEach((l) => l.invalidate());

    flushSolid();
    lists.forEach((l) => void l.search("zz"));
    must(calls[3]).resolve(page());
    await flush();
    expect([held().worktrees.map((r) => r.id), active()]).toEqual([["login-tree"], undefined]);
    must(calls[2]).reject(new Error("boom"));
    await flush();
    expect(ids()).toEqual({ threads: [], worktrees: [] });
  });
});
