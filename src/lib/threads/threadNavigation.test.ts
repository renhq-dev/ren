import { flush, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import type { CollapsedSections } from "../sidebar/sidebarStore";
import type { ForkContextAttachment } from "./threadActions";
import { createThreadNavigation } from "./threadNavigation";
import { fakeDaemon, fakeHostPool } from "../../test/fakeDaemon";
import { makeThread } from "../../test/builders";
import { must } from "../../test/assert";
import { PHONE_MEDIA_QUERY } from "../platform/media";

function fakeWindow(
  entries: Array<{ url: string; state?: unknown }>,
  mediaEntries?: Record<string, boolean>,
) {
  const stack = entries.map((e) => ({ url: e.url, state: e.state ?? null }));
  let index = stack.length - 1;
  const listeners = new Set<() => void>();
  const writes: string[] = [];
  const media = mediaEntries ? new Map(Object.entries(mediaEntries)) : null;
  const stepTo = (delta: number) => {
    index += delta;
    for (const fn of listeners) fn();
  };
  return {
    location: {
      pathname: "/",
      hash: "",
      get search() {
        return new URL(must(stack[index]).url, "http://ren").search;
      },
    },
    history: {
      get state() {
        return must(stack[index]).state;
      },
      pushState(state: unknown, _t: string, url: string) {
        stack.splice(++index, stack.length, { url, state: state ?? null });
        writes.push(`push ${url}`);
      },
      replaceState(state: unknown, _t: string, url: string) {
        stack[index] = { url, state: state ?? null };
        writes.push(`replace ${url}`);
      },
      go: stepTo,
    },
    ...(media
      ? {
          matchMedia: (query: string) => ({
            get matches() {
              return media.get(query) ?? false;
            },
            addEventListener: () => {},
            removeEventListener: () => {},
          }),
        }
      : {}),
    addEventListener: (_t: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_t: string, fn: () => void) => listeners.delete(fn),
    go: stepTo,
    current: () => stack[index],
    entries: () => stack,
    writes: () => writes.splice(0),
  };
}

describe("createThreadNavigation contract", () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(
    entries: Array<{ url: string; state?: unknown }>,
    o: {
      ids?: string[];
      savedId?: string | null;
      booted?: boolean;
      offlinePeers?: string[];
      sidebar?: Partial<SidebarState>;
      collapsed?: CollapsedSections;
      media?: Record<string, boolean>;
    } = {},
  ) {
    const win = fakeWindow(entries, o.media);
    vi.stubGlobal("window", win);
    return createRoot((dispose) => {
      const [threads, setThreads] = createSignal(
        (o.ids ?? ["a", "b", "c"]).map((id) => makeThread(id)),
      );
      const [selectedId, setSelectedId] = createSignal<string | null>(o.savedId ?? null);
      const [loaded, setLoaded] = createSignal(false);
      const [settled, setSettled] = createSignal(false);
      const [newThreadOpen, setDraftOpen] = createSignal(false);
      const [offlinePeers, setOfflinePeers] = createSignal(o.offlinePeers ?? []);
      const [booted, setBooted] = createSignal(o.booted ?? false);
      const [sidebarState, setSidebarState] = createSignal<SidebarState>({
        ...DEFAULT_SIDEBAR_STATE,
        ...o.sidebar,
      });
      const [draftFolderId, setDraftFolderId] = createSignal<string | null>(null);
      const [collapsedSections, setCollapsedSections] = createSignal<CollapsedSections>(
        o.collapsed ?? {},
      );
      const opened: string[] = [];
      const expandSection = (section: "pinned" | "folders" | "inbox") => {
        opened.push(section);
        setCollapsedSections((s) => ({ ...s, [section]: false }));
      };
      const expandFolder = (id: string) => {
        opened.push(id);
        setCollapsedSections((s) => ({ ...s, folders: false }));
      };
      const forks: Array<PromiseWithResolvers<ForkContextAttachment>> = [];
      const startForkDraft = vi.fn(() => setDraftOpen(true));
      const openDraft = vi.fn(
        (_text?: string, _folderId?: string | null, _opts?: { focus?: boolean }) =>
          setDraftOpen(true),
      );
      const openInboxDraft = vi.fn((_text?: string, _opts?: { focus?: boolean }) => {
        setDraftFolderId(null);
        setDraftOpen(true);
      });
      const focusComposer = vi.fn();
      const selectLocation = vi.fn();
      const markThreadRead = vi.fn();
      const closeMobileLeftSidebar = vi.fn();
      const nav = createThreadNavigation({
        daemon: fakeDaemon({
          selectedId,
          setSelectedId,
          initialLoaded: loaded,
          threads,
          hostPool: fakeHostPool({
            isPeerOfflineOrPending: (serverId) => offlinePeers().includes(serverId),
          }),
          buildForkContext: () => {
            const f = Promise.withResolvers<ForkContextAttachment>();
            forks.push(f);
            return f.promise;
          },
        }),
        sidebar: {
          initialSettled: settled,
          expandFolder,
          expandSection,
          collapsedFolders: () => ({}),
          collapsedSections,
        },
        newThread: {
          visibleThreads: threads,
          visibleLocations: () => [],
          effectiveSidebarState: sidebarState,
          folderId: draftFolderId,
          sentThreadId: () => null,
          newThreadOpen,
          closeDraft: () => setDraftOpen(false),
          openDraft,
          openInboxDraft,
          focusComposer,
          startForkDraft,
          selectLocation,
        },
        workingThreadIds: () => new Set<string>(),
        hasBooted: booted,
        markThreadRead,
        closeMobileLeftSidebar,
        refreshCatalog: vi.fn(),
      });
      return {
        win,
        nav,
        opened: () => opened.splice(0),
        setBooted,
        setSidebarState,
        setDraftFolderId,
        collapsedSections,
        setCollapsedSections,
        selectedId,
        setSelectedId,
        newThreadOpen,
        forks,
        startForkDraft,
        openDraft,
        openInboxDraft,
        focusComposer,
        selectLocation,
        markThreadRead,
        closeMobileLeftSidebar,
        setThreads,
        setOfflinePeers,
        setLoaded,
        setSettled,
        settle: () => {
          setLoaded(true);
          setSettled(true);
          flush();
        },
        dispose,
      };
    });
  }

  it("holds early deep links until settled, pushes before selecting, and restores popstate without pushing", () => {
    const ctx = setup([{ url: "/?thread=a" }, { url: "/?thread=b" }], { booted: true });
    ctx.setLoaded(true);
    flush();
    expect(ctx.selectedId()).toBeNull();
    ctx.win.go(-1);
    flush();
    ctx.setSettled(true);
    flush();
    expect(ctx.selectedId()).toBe("a");
    expect(ctx.win.writes()).toEqual(["replace /?thread=a", "push /?thread=a"]);

    ctx.nav.selectThread("b", true);
    flush();
    ctx.nav.openNewThread();
    flush();
    expect(ctx.win.writes()).toEqual(["push /?thread=b", "push /"]);
    expect(ctx.markThreadRead).toHaveBeenLastCalledWith("b");
    expect(ctx.closeMobileLeftSidebar).toHaveBeenCalledTimes(2);
    ctx.win.go(-1);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "b"]);
    expect(ctx.win.writes()).toEqual([]);
    ctx.dispose();
  });

  it("drops stale fork context after switching threads and opens a draft once when empty", async () => {
    const ctx = setup([{ url: "/?thread=a" }], { booted: true });
    ctx.settle();
    const att = { type: "text", text: "ctx" } as ForkContextAttachment;
    const stale = ctx.nav.forkThread("a");
    ctx.nav.selectThread("b");
    flush();
    must(ctx.forks[0]).resolve(att);
    await stale;
    expect(ctx.startForkDraft).not.toHaveBeenCalled();

    const fresh = ctx.nav.forkThread("b");
    must(ctx.forks[1]).resolve(att);
    await fresh;
    expect(ctx.startForkDraft).toHaveBeenCalledWith(
      expect.objectContaining({ id: "b" }),
      att,
      undefined,
    );

    const boundary = { boundaryMessageId: "m3" };
    const checkpoint = ctx.nav.forkThread("b", boundary);
    must(ctx.forks[2]).resolve(att);
    await checkpoint;
    expect(ctx.startForkDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "b" }),
      att,
      boundary,
    );
    ctx.dispose();

    const empty = setup([{ url: "/" }], { ids: [] });
    empty.settle();
    expect(empty.openDraft).toHaveBeenCalledWith("", undefined, { focus: false });
    empty.dispose();
  });

  it("keeps offline peer threads selected and falls back to unfocused draft from removed hosts", () => {
    const offline = setup([{ url: "/?thread=srv_gpu:t1" }], {
      ids: ["a"],
      offlinePeers: ["srv_gpu"],
    });
    offline.settle();
    expect(offline.selectedId()).toBe("srv_gpu:t1");
    expect(new URL(must(offline.win.current()).url, "http://ren").searchParams.get("thread")).toBe(
      "srv_gpu:t1",
    );
    offline.dispose();

    const removed = setup([{ url: "/?thread=srv_gone:t1" }], { ids: ["a"] });
    removed.settle();
    expect([removed.selectedId(), removed.newThreadOpen()]).toEqual([null, true]);
    expect(removed.openDraft).toHaveBeenLastCalledWith("", undefined, { focus: false });
    removed.dispose();

    const onlyPeer = setup([{ url: "/?thread=srv_gpu:t1" }], {
      ids: ["srv_gpu:t1"],
      savedId: "srv_gpu:t1",
    });
    onlyPeer.settle();
    onlyPeer.setOfflinePeers(["srv_gpu"]);
    onlyPeer.setThreads([]);
    flush();
    expect(onlyPeer.openDraft).not.toHaveBeenCalled();
    expect(onlyPeer.selectedId()).toBe("srv_gpu:t1");
    onlyPeer.dispose();
  });

  it("falls back to unfocused draft when a top-level thread disappears, and returns to active parent for subagents", () => {
    const top = setup([{ url: "/?thread=a" }], {
      ids: ["a", "b"],
      savedId: "a",
      booted: true,
      collapsed: ALL_COLLAPSED,
    });
    top.settle();
    top.opened();
    top.setThreads([makeThread("b")]);
    flush();
    expect(top.nav.reconcileSelectedId("a")).toBeNull();
    top.setSelectedId(null);
    flush();
    top.nav.closeDraft();
    flush();
    expect([top.selectedId(), top.newThreadOpen(), top.opened()]).toEqual([null, true, []]);
    expect(top.openDraft).toHaveBeenLastCalledWith("", undefined, { focus: false });
    expect(top.closeMobileLeftSidebar).not.toHaveBeenCalled();
    top.dispose();

    const sub = setup([{ url: "/?thread=s1" }], { ids: [], booted: true });
    sub.setThreads([
      makeThread("p1"),
      makeThread("s1", { labels: { "ren.parent-agent-id": "p1" } }),
    ]);
    sub.settle();
    expect(sub.selectedId()).toBe("s1");
    sub.setThreads([makeThread("p1")]);
    flush();
    const nextForSub = sub.nav.reconcileSelectedId("s1");
    expect(nextForSub).toBe("p1");
    sub.setSelectedId(nextForSub);
    flush();
    expect([sub.selectedId(), sub.newThreadOpen()]).toEqual(["p1", false]);
    sub.dispose();

    const orphanSub = setup([{ url: "/?thread=s1" }], { ids: [], booted: true });
    orphanSub.setThreads([
      makeThread("p1"),
      makeThread("s1", { labels: { "ren.parent-agent-id": "p1" } }),
      makeThread("other"),
    ]);
    orphanSub.settle();
    orphanSub.setThreads([makeThread("other")]);
    flush();
    const nextForOrphan = orphanSub.nav.reconcileSelectedId("s1");
    expect(nextForOrphan).toBeNull();
    orphanSub.setSelectedId(nextForOrphan);
    flush();
    expect([orphanSub.selectedId(), orphanSub.newThreadOpen()]).toEqual([null, true]);
    expect(orphanSub.openDraft).toHaveBeenLastCalledWith("", undefined, { focus: false });
    orphanSub.dispose();
  });

  const FOLDERS = {
    folders: [{ id: "f1", name: "Work" }],
    agentFolders: { b: "f1" },
    pinnedIds: ["c"],
  };
  const ALL_COLLAPSED = { pinned: true, folders: true, inbox: true };

  it("opens the section holding a selected thread once, again when it is reselected, and never for a sync", () => {
    const ctx = setup([{ url: "/?thread=a" }], {
      ids: ["a", "b", "c", "d"],
      savedId: "a",
      booted: true,
      sidebar: FOLDERS,
    });
    ctx.settle();
    ctx.opened();
    ctx.setCollapsedSections(ALL_COLLAPSED);
    flush();
    ctx.nav.selectThread("c");
    flush();
    expect(ctx.collapsedSections()).toEqual({ pinned: false, folders: true, inbox: true });
    ctx.nav.selectThread("b");
    flush();
    expect(ctx.collapsedSections()).toEqual({ pinned: false, folders: false, inbox: true });
    ctx.nav.selectThread("d");
    flush();
    expect(ctx.collapsedSections()).toEqual({ pinned: false, folders: false, inbox: false });

    ctx.setCollapsedSections(ALL_COLLAPSED);
    flush();
    ctx.opened();
    ctx.setThreads((threads) =>
      threads.map((t) =>
        makeThread(t.id, { requiresAttention: true, attentionReason: "permission" }),
      ),
    );
    flush();
    ctx.setSidebarState((s) => ({ ...s, agentFolders: { b: "f1", d: "f1" } }));
    flush();
    ctx.setSidebarState((s) => ({ ...s, pinnedIds: ["c", "d"] }));
    flush();
    expect(ctx.opened()).toEqual([]);

    ctx.nav.selectThread("d");
    flush();
    expect(ctx.opened()).toEqual(["pinned"]);
    ctx.dispose();
  });

  it("keeps sections collapsed across a reload but opens them for a link to another thread", () => {
    const reload = setup([{ url: "/?thread=a" }], {
      savedId: "a",
      sidebar: FOLDERS,
      collapsed: ALL_COLLAPSED,
    });
    reload.settle();
    reload.setBooted(true);
    flush();
    expect([reload.selectedId(), reload.opened()]).toEqual(["a", []]);
    reload.dispose();

    const folder = setup([{ url: "/?thread=b" }], {
      savedId: "b",
      sidebar: FOLDERS,
      collapsed: ALL_COLLAPSED,
    });
    folder.settle();
    expect(folder.opened()).toEqual([]);
    folder.dispose();

    const link = setup([{ url: "/?thread=b" }], {
      savedId: "a",
      sidebar: FOLDERS,
      collapsed: ALL_COLLAPSED,
    });
    link.settle();
    expect([link.selectedId(), link.opened()[0]]).toEqual(["b", "f1"]);
    link.dispose();
  });

  it("opens the section for a thread reached by going back before startup finishes", () => {
    const ctx = setup([{ url: "/?thread=c" }, { url: "/?thread=a" }], {
      savedId: "a",
      sidebar: FOLDERS,
      collapsed: ALL_COLLAPSED,
    });
    flush();
    ctx.setLoaded(true);
    flush();
    ctx.win.go(-1);
    flush();
    ctx.setSettled(true);
    flush();
    expect([ctx.selectedId(), ctx.opened()]).toEqual(["c", ["pinned"]]);
    ctx.dispose();
  });

  it("opens an offline peer's section when it returns, unless a draft was opened meanwhile", () => {
    const open = (withDraft: boolean) => {
      const ctx = setup([{ url: "/?thread=a" }], {
        ids: ["a"],
        savedId: "a",
        booted: true,
        offlinePeers: ["srv_gpu"],
        sidebar: { pinnedIds: ["srv_gpu:t1"] },
      });
      ctx.settle();
      ctx.nav.selectThread("srv_gpu:t1");
      flush();
      if (withDraft) ctx.nav.openNewThread();
      ctx.setCollapsedSections(ALL_COLLAPSED);
      flush();
      ctx.opened();
      ctx.setOfflinePeers([]);
      ctx.setThreads([makeThread("a"), makeThread("srv_gpu:t1")]);
      flush();
      const opened = ctx.opened();
      ctx.dispose();
      return opened;
    };
    expect([open(false), open(true)]).toEqual([["pinned"], []]);
  });

  it("leaves the Inbox collapsed when the last thread goes away behind an open draft", () => {
    const ctx = setup([{ url: "/?thread=a" }], { ids: ["a"], savedId: "a", booted: true });
    ctx.settle();
    ctx.nav.openNewThread();
    flush();
    ctx.setCollapsedSections(ALL_COLLAPSED);
    flush();
    ctx.opened();
    ctx.setThreads([]);
    flush();
    expect([ctx.newThreadOpen(), ctx.opened()]).toEqual([true, []]);
    ctx.dispose();
  });

  it("never expands Inbox or folders when entering a draft, and preserves folder context on openLocation", () => {
    const ctx = setup([{ url: "/", state: { renView: "draft" } }], {
      savedId: "a",
      sidebar: FOLDERS,
      collapsed: ALL_COLLAPSED,
    });
    ctx.settle();
    expect([ctx.newThreadOpen(), ctx.opened()]).toEqual([true, []]);
    ctx.setBooted(true);
    flush();
    ctx.nav.openNewThread();
    flush();
    expect(ctx.opened()).toEqual([]);
    ctx.setDraftFolderId("f1");
    flush();
    ctx.nav.openNewThread("", "f1");
    flush();
    expect(ctx.opened()).toEqual([]);
    expect(ctx.openDraft).toHaveBeenLastCalledWith("", "f1");

    ctx.nav.openLocation({ kind: "workspace", workspaceId: "w1" });
    flush();
    expect(ctx.selectLocation).toHaveBeenCalledWith({ kind: "workspace", workspaceId: "w1" });
    expect(ctx.opened()).toEqual([]);
    ctx.dispose();
  });

  it("closes a draft by stepping to its origin so native Back reaches the earlier thread", () => {
    const ctx = setup([{ url: "/?thread=a" }]);
    ctx.settle();
    ctx.nav.selectThread("b");
    flush();
    ctx.nav.openNewThread();
    flush();
    ctx.win.writes();
    ctx.nav.closeDraft();
    flush();
    expect(ctx.nav.routeThreadId()).toBe("b");
    expect(ctx.win.current()?.url).toBe("/?thread=b");
    expect(ctx.win.writes()).toEqual([]);
    expect(ctx.nav.forwardTarget()).toEqual({ kind: "draft" });
    ctx.win.go(-1);
    flush();
    expect(ctx.nav.routeThreadId()).toBe("a");
    ctx.dispose();
  });

  it("keeps the current selection when native Back reopens a draft from a different thread", () => {
    const ctx = setup([{ url: "/?thread=a" }]);
    ctx.settle();
    ctx.nav.openNewThread();
    flush();
    ctx.nav.selectThread("b");
    flush();
    ctx.win.go(-1);
    flush();
    expect(ctx.nav.routeThreadId()).toBeNull();
    ctx.nav.closeDraft();
    flush();
    expect(ctx.nav.routeThreadId()).toBe("b");
    ctx.dispose();
  });

  it("returns to the saved selection in place when reloading a draft without local history", () => {
    const ctx = setup([{ url: "/", state: { renView: "draft" } }], { savedId: "b" });
    ctx.settle();
    ctx.win.writes();
    ctx.nav.closeDraft();
    flush();
    expect(ctx.nav.routeThreadId()).toBe("b");
    expect(ctx.win.writes()).toEqual(["replace /?thread=b"]);
    ctx.dispose();
  });

  it("flattens history with replaceState across thread, draft, location, and fork switches on phone viewports", async () => {
    const ctx = setup([{ url: "/?thread=a" }], {
      booted: true,
      media: { [PHONE_MEDIA_QUERY]: true },
    });
    ctx.settle();
    ctx.win.writes();

    ctx.nav.selectThread("b", true);
    flush();
    ctx.nav.openNewThread();
    flush();
    ctx.nav.selectThread("c", true);
    flush();
    ctx.nav.openLocation({ kind: "workspace", workspaceId: "w1" });
    flush();
    ctx.nav.selectThread("a", true);
    flush();
    const fork = ctx.nav.forkThread("a");
    must(ctx.forks[0]).resolve({ type: "text", text: "ctx" } as ForkContextAttachment);
    await fork;

    expect(ctx.win.writes()).toEqual([
      "replace /?thread=b",
      "replace /",
      "replace /?thread=c",
      "replace /",
      "replace /?thread=a",
      "replace /",
    ]);
    expect(ctx.win.entries()).toHaveLength(1);
    expect(ctx.win.current()).toEqual({ url: "/", state: { renView: "draft" } });
    ctx.dispose();
  });

  it("exposes reactive history targets with thread titles and draft labels, skips archived entries, and steps back/forward", () => {
    const ctx = setup([{ url: "/?thread=a" }], { ids: [], booted: true });
    ctx.setThreads([
      makeThread("a", { title: "Auth refactor" }),
      makeThread("b", { title: "Fix timeout" }),
      makeThread("c", { title: "Ship release" }),
    ]);
    ctx.settle();
    expect([ctx.nav.canGoBack(), ctx.nav.canGoForward()]).toEqual([false, false]);

    ctx.nav.selectThread("b");
    flush();
    ctx.nav.openNewThread();
    flush();
    expect(ctx.nav.backTarget()).toEqual({ kind: "thread", id: "b", title: "Fix timeout" });
    expect(ctx.nav.forwardTarget()).toBeNull();

    expect(ctx.nav.goBack()).toBe(true);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "b"]);
    expect(ctx.nav.backTarget()).toEqual({ kind: "thread", id: "a", title: "Auth refactor" });
    expect(ctx.nav.forwardTarget()).toEqual({ kind: "draft" });

    ctx.nav.selectThread("c");
    flush();
    ctx.setThreads([
      makeThread("a", { title: "Auth refactor" }),
      makeThread("c", { title: "Ship release" }),
    ]);
    flush();
    expect(ctx.nav.backTarget()).toEqual({ kind: "thread", id: "a", title: "Auth refactor" });
    expect(ctx.nav.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a");
    expect(ctx.nav.forwardTarget()).toEqual({ kind: "thread", id: "c", title: "Ship release" });
    ctx.dispose();
  });
});
