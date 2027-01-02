import { flush, createRenderEffect, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildThreadUrl,
  createThreadRouter,
  parseThreadIdFromSearch,
  planHistorySync,
  readThreadRoute,
} from "./router";
import { must } from "../../test/assert";
import { FULLSCREEN_DISPLAY_QUERY, PHONE_MEDIA_QUERY } from "../platform/media";

const DRAFT = { renView: "draft" };
const at = (search: string, hash = "") => ({ pathname: "/", search, hash });

function fakeWindow(
  entries: Array<{ url: string; state?: unknown }>,
  options?: {
    media?: Record<string, boolean>;
    navigator?: { standalone?: boolean };
    maxHistoryEntries?: number;
  },
) {
  const stack = entries.map((e) => ({ url: e.url, state: e.state ?? null }));
  const maxHistoryEntries = options?.maxHistoryEntries;
  let index = stack.length - 1;
  const listeners = new Set<() => void>();
  const writes: string[] = [];
  const goDeltas: number[] = [];
  const media = options?.media ? new Map(Object.entries(options.media)) : null;
  const mediaListeners = new Map<string, Set<() => void>>();
  const stepTo = (delta: number) => {
    const next = index + delta;
    if (next < 0 || next >= stack.length) return;
    index = next;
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
      get length() {
        return stack.length;
      },
      get state() {
        return must(stack[index]).state;
      },
      pushState(state: unknown, _t: string, url: string) {
        stack.splice(++index, stack.length, { url, state: state ?? null });
        if (maxHistoryEntries !== undefined && stack.length > maxHistoryEntries) {
          const overflow = stack.length - maxHistoryEntries;
          stack.splice(0, overflow);
          index -= overflow;
        }
        writes.push(`push ${url}`);
      },
      replaceState(state: unknown, _t: string, url: string) {
        stack[index] = { url, state: state ?? null };
        writes.push(`replace ${url}`);
      },
      go(delta: number) {
        goDeltas.push(delta);
        stepTo(delta);
      },
    },
    ...(media
      ? {
          matchMedia: (query: string) => ({
            get matches() {
              return media.get(query) ?? false;
            },
            addEventListener: (_t: string, fn: () => void) => {
              const set = mediaListeners.get(query) ?? new Set<() => void>();
              set.add(fn);
              mediaListeners.set(query, set);
            },
            removeEventListener: (_t: string, fn: () => void) => {
              mediaListeners.get(query)?.delete(fn);
            },
          }),
        }
      : {}),
    ...(options?.navigator ? { navigator: options.navigator } : {}),
    addEventListener: (_t: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_t: string, fn: () => void) => listeners.delete(fn),
    setMedia(query: string, matches: boolean, notify = true) {
      media?.set(query, matches);
      if (notify) {
        for (const fn of mediaListeners.get(query) ?? []) fn();
      }
    },
    go: stepTo,
    goDeltas: () => goDeltas.splice(0),
    entries: () => stack,
    listeners,
    writes: () => writes.splice(0),
  };
}

describe("router contract", () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(
    entries: Array<{ url: string; state?: unknown }>,
    savedId: string | null = "a2",
    winOptions?: {
      media?: Record<string, boolean>;
      navigator?: { standalone?: boolean };
      maxHistoryEntries?: number;
    },
  ) {
    const win = fakeWindow(entries, winOptions);
    vi.stubGlobal("window", win);
    return createRoot((dispose) => {
      const [agents, setAgents] = createSignal(["a1", "a2", "a3"]);
      const [loaded, setLoaded] = createSignal(false);
      const [settled, setSettled] = createSignal(false);
      const [selectedId, setSelectedId] = createSignal(savedId);
      const [newThreadOpen, setDraftOpen] = createSignal(false);
      const showThread = vi.fn((id: string) => {
        setDraftOpen(false);
        setSelectedId(id);
      });
      const showDraft = vi.fn((opts?: { clearSelection?: boolean }) => {
        if (opts?.clearSelection) setSelectedId(null);
        setDraftOpen(true);
      });
      const ready = () => loaded() && settled();
      const router = createThreadRouter({
        ready,
        currentThreadId: () => (newThreadOpen() ? null : selectedId()),
        isSelectable: (id) => agents().includes(id),
        fallbackId: () => (selectedId() && agents().includes(selectedId()!) ? selectedId() : null),
        showThread,
        showDraft,
      });
      return {
        win,
        ready,
        router,
        selectedId,
        newThreadOpen,
        setAgents,
        setLoaded,
        setSettled,
        showThread,
        showDraft,
        boot: () => {
          setLoaded(true);
          setSettled(true);
        },
        open: (id: string) => {
          router.push(id);
          showThread(id);
        },
        openDraft: () => {
          router.push(null);
          setDraftOpen(true);
        },
        dispose,
      };
    });
  }

  it("parses, encodes, reads routes, and plans history sync modes", () => {
    expect(parseThreadIdFromSearch("?debug=1&thread=%20a1%20")).toBe("a1");
    expect(parseThreadIdFromSearch("?thread=%20")).toBeNull();
    expect(buildThreadUrl(at("?debug=1", "#top"), "a1")).toBe("/?debug=1&thread=a1#top");
    const encoded = buildThreadUrl(at(""), "a&b=c #1");
    expect(parseThreadIdFromSearch(encoded.slice(1))).toBe("a&b=c #1");
    expect(readThreadRoute("", DRAFT)).toEqual({ threadId: null, isDraft: true });
    expect(readThreadRoute("?thread=a1", DRAFT)).toEqual({ threadId: "a1", isDraft: false });
    expect(planHistorySync(at("?thread=a1"), null, "a2", "push")).toEqual({
      mode: "push",
      url: "/?thread=a2",
      state: null,
    });
    expect(planHistorySync(at("?thread=a1"), null, "a2", "replace")).toEqual({
      mode: "replace",
      url: "/?thread=a2",
      state: null,
    });
    expect(planHistorySync(at("?thread=a1"), null, null, "replace")).toEqual({
      mode: "replace",
      url: "/",
      state: DRAFT,
    });
    expect(planHistorySync(at("?thread=a1"), DRAFT, "a1", "push")).toEqual({
      mode: "replace",
      url: "/?thread=a1",
      state: null,
    });
    expect(planHistorySync(at(""), DRAFT, null, "push")).toBeNull();
  });

  it("settles a restored selection with readiness and waits for a different deep link", () => {
    for (const id of ["a2", "a3"]) {
      const ctx = setup([{ url: "/?thread=" + id }], "a2");
      const frames: unknown[] = [];
      const stop = createRoot((dispose) => {
        createRenderEffect(
          () => [ctx.ready(), ctx.selectedId(), ctx.router.settled()],
          (frame) => {
            frames.push(frame);
          },
        );
        return dispose;
      });
      flush();
      ctx.boot();
      flush();
      expect(frames).toEqual([
        [false, "a2", false],
        ...(id === "a3" ? [[true, "a2", false]] : []),
        [true, id, true],
      ]);
      expect(ctx.showThread).toHaveBeenCalledOnce();
      stop();
      ctx.dispose();
    }
  });

  it("holds deep links until ready, falls back to draft for dead links, restores saved thread on /, and resolves last Back/Forward entry during startup", () => {
    for (const id of ["gone", "constructor", "__proto__"]) {
      const ctx = setup([{ url: `/?thread=${id}&debug=1` }]);
      ctx.boot();
      flush();
      expect(ctx.showThread).not.toHaveBeenCalled();
      expect(ctx.showDraft).toHaveBeenCalledWith({ clearSelection: true });
      expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([true, null]);
      expect(ctx.win.writes()).toEqual(["replace /?debug=1", "push /?debug=1"]);
      ctx.dispose();
      expect(ctx.win.listeners.size).toBe(0);
    }

    const rootRestore = setup([{ url: "/" }], "a2");
    rootRestore.boot();
    flush();
    expect(rootRestore.showThread.mock.calls).toEqual([["a2"]]);
    expect(rootRestore.win.writes()).toEqual(["replace /?thread=a2", "push /?thread=a2"]);
    rootRestore.dispose();

    const rootEmpty = setup([{ url: "/" }], null);
    rootEmpty.boot();
    flush();
    expect([rootEmpty.newThreadOpen(), rootEmpty.selectedId()]).toEqual([true, null]);
    expect(rootEmpty.showDraft).toHaveBeenCalledWith({ clearSelection: false });
    rootEmpty.dispose();

    const reloadDraft = setup([{ url: "/", state: DRAFT }], "a2");
    reloadDraft.boot();
    flush();
    expect([reloadDraft.newThreadOpen(), reloadDraft.showThread.mock.calls.length]).toEqual([
      true,
      0,
    ]);
    reloadDraft.dispose();

    const nav = setup([{ url: "/?thread=a1" }, { url: "/", state: DRAFT }, { url: "/?thread=a3" }]);
    nav.win.go(-1);
    flush();
    nav.setLoaded(true);
    flush();
    expect(nav.selectedId()).toBe("a2");
    nav.win.go(-1);
    flush();
    nav.setSettled(true);
    flush();
    expect(nav.showThread.mock.calls).toEqual([["a1"]]);
    expect(nav.win.writes()).toEqual(["replace /?thread=a1", "push /?thread=a1"]);
    nav.dispose();
  });

  it("keeps user switches over initial links, restores drafts, and lands on draft on Back onto archived entries", () => {
    const ctx = setup([{ url: "/?thread=a1" }]);
    ctx.setLoaded(true);
    flush();
    ctx.open("a3");
    flush();
    ctx.setSettled(true);
    flush();
    expect(ctx.selectedId()).toBe("a3");
    ctx.open("a1");
    flush();
    ctx.openDraft();
    flush();
    ctx.win.go(-1);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "a1"]);
    ctx.setAgents(["a2"]);
    flush();
    ctx.win.writes();
    ctx.win.go(-1);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([true, null]);
    expect(ctx.win.writes()).toEqual(["replace /"]);
    ctx.dispose();
  });

  it("uses replaceState on phone viewports while keeping URL sync, deep links, reloads, and popstate intact", () => {
    const phone = { media: { [PHONE_MEDIA_QUERY]: true } };
    const ctx = setup([{ url: "/?thread=a1" }], "a2", phone);
    ctx.boot();
    flush();
    expect(ctx.selectedId()).toBe("a1");
    ctx.win.writes();

    ctx.open("a3");
    flush();
    ctx.openDraft();
    flush();
    ctx.open("a2");
    flush();
    expect(ctx.win.writes()).toEqual(["replace /?thread=a3", "replace /", "replace /?thread=a2"]);
    expect(ctx.win.entries()).toEqual([{ url: "/?thread=a2", state: null }]);

    ctx.openDraft();
    flush();
    expect(ctx.win.entries()).toEqual([{ url: "/", state: DRAFT }]);
    ctx.dispose();

    const dead = setup([{ url: "/?thread=gone" }], "a2", phone);
    dead.boot();
    flush();
    expect([dead.newThreadOpen(), dead.selectedId()]).toEqual([true, null]);
    expect(dead.win.entries()).toEqual([{ url: "/", state: DRAFT }]);
    dead.dispose();

    const reload = setup([{ url: "/" }], "a2", phone);
    reload.boot();
    flush();
    expect(reload.selectedId()).toBe("a2");
    expect(reload.win.entries()).toEqual([{ url: "/?thread=a2", state: null }]);
    reload.dispose();

    const preExisting = setup([{ url: "/?thread=a1" }, { url: "/?thread=a2" }], "a2", phone);
    preExisting.boot();
    flush();
    preExisting.open("a3");
    flush();
    expect(preExisting.win.entries()).toEqual([
      { url: "/?thread=a1", state: null },
      { url: "/?thread=a3", state: null },
    ]);
    preExisting.win.go(-1);
    flush();
    expect(preExisting.selectedId()).toBe("a1");
    preExisting.dispose();
  });

  it("uses replaceState in standalone and fullscreen PWAs even at desktop width", () => {
    const modes: Array<{ media?: Record<string, boolean>; navigator?: { standalone?: boolean } }> =
      [
        { media: { [PHONE_MEDIA_QUERY]: false, "(display-mode: standalone)": true } },
        { media: { [PHONE_MEDIA_QUERY]: false, "(display-mode: fullscreen)": true } },
        { media: { [PHONE_MEDIA_QUERY]: false }, navigator: { standalone: true } },
      ];
    for (const mode of modes) {
      const ctx = setup([{ url: "/?thread=a1" }], "a2", mode);
      ctx.boot();
      flush();
      ctx.win.writes();
      ctx.open("a3");
      flush();
      ctx.openDraft();
      flush();
      expect(ctx.win.writes()).toEqual(["replace /?thread=a3", "replace /"]);
      expect(ctx.win.entries()).toEqual([{ url: "/", state: DRAFT }]);
      ctx.dispose();
    }
  });

  it("keeps pushState on desktop non-standalone viewports and switches mode dynamically across resizes", () => {
    const ctx = setup([{ url: "/?thread=a1" }], "a2", {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
    });
    flush();
    ctx.boot();
    flush();
    ctx.win.writes();

    ctx.open("a2");
    flush();
    expect(ctx.win.writes()).toEqual(["push /?thread=a2"]);
    expect(ctx.win.entries()).toHaveLength(3);

    ctx.win.setMedia(PHONE_MEDIA_QUERY, true);
    flush();
    ctx.open("a3");
    flush();
    ctx.openDraft();
    flush();
    expect(ctx.win.writes()).toEqual(["replace /?thread=a3", "replace /"]);
    expect(ctx.win.entries().map((entry) => entry.url)).toEqual([
      "/?thread=a1",
      "/?thread=a1",
      "/",
    ]);
    expect(ctx.win.entries()[2]?.state).toMatchObject(DRAFT);

    ctx.win.setMedia(PHONE_MEDIA_QUERY, false);
    flush();
    ctx.open("a2");
    flush();
    expect(ctx.win.writes()).toEqual(["push /?thread=a2"]);
    expect(ctx.win.entries()).toHaveLength(4);

    ctx.win.go(-1);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([true, "a2"]);
    expect(ctx.showDraft).toHaveBeenLastCalledWith({ clearSelection: false });
    ctx.win.go(-1);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "a1"]);
    ctx.win.go(2);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "a2"]);
    ctx.dispose();
  });

  it("preserves browser slot identity across desktop -> phone replaceState -> desktop resizes during Back/Forward", () => {
    const ctx = setup([{ url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
    });
    ctx.setAgents(["a1", "a2", "a3", "a4"]);
    ctx.boot();
    flush();

    ctx.open("a2");
    flush();

    ctx.win.setMedia(PHONE_MEDIA_QUERY, true);
    flush();
    ctx.open("a3");
    flush();

    ctx.win.setMedia(PHONE_MEDIA_QUERY, false);
    flush();
    ctx.open("a4");
    flush();

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a3");
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a2" });
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a4" });

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.router.canGoBack()).toBe(false);
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });

    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a3");
    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a4");
    expect(ctx.router.canGoForward()).toBe(false);
    ctx.dispose();
  });

  it("rebinds reloaded desktop entries and reconciles cross-session browser Back and header Forward cleanly", () => {
    const win = fakeWindow([{ url: "/?thread=a1" }], {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
    });
    vi.stubGlobal("window", win);

    const mountSession = (savedId: string | null) =>
      createRoot((dispose) => {
        const [selectedId, setSelectedId] = createSignal(savedId);
        const [newThreadOpen, setDraftOpen] = createSignal(false);
        const showThread = vi.fn((id: string) => {
          setDraftOpen(false);
          setSelectedId(id);
        });
        const showDraft = vi.fn((opts?: { clearSelection?: boolean }) => {
          if (opts?.clearSelection) setSelectedId(null);
          setDraftOpen(true);
        });
        const router = createThreadRouter({
          ready: () => true,
          currentThreadId: () => (newThreadOpen() ? null : selectedId()),
          isSelectable: (id) => ["a1", "a2", "a3"].includes(id),
          fallbackId: () => selectedId(),
          showThread,
          showDraft,
        });
        return {
          router,
          selectedId,
          open: (id: string) => {
            router.push(id);
            showThread(id);
          },
          dispose,
        };
      });

    const first = mountSession("a1");
    flush();
    first.open("a2");
    flush();
    first.dispose();

    const reloaded = mountSession("a2");
    flush();
    expect(reloaded.selectedId()).toBe("a2");
    expect(reloaded.router.canGoBack()).toBe(false);
    expect(reloaded.router.canGoForward()).toBe(false);

    win.go(-1);
    flush();
    expect(reloaded.selectedId()).toBe("a1");
    expect(reloaded.router.canGoBack()).toBe(false);
    expect(reloaded.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });

    expect(reloaded.router.goForward()).toBe(true);
    flush();
    expect(reloaded.selectedId()).toBe("a2");
    expect(win.location.search).toBe("?thread=a2");
    expect(reloaded.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(reloaded.router.canGoForward()).toBe(false);

    win.go(-1);
    flush();
    expect(reloaded.selectedId()).toBe("a1");
    win.go(-1);
    flush();
    expect(reloaded.selectedId()).toBe("a1");
    expect(reloaded.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });
    reloaded.dispose();
  });

  it("blocks native browser Back from exiting past entry 0 on desktop without losing Forward", () => {
    const ctx = setup([{ url: "/external-origin" }, { url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
    });
    ctx.boot();
    flush();
    ctx.open("a2");
    flush();

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.router.canGoBack()).toBe(false);
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });

    ctx.win.goDeltas();
    ctx.win.go(-1);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.win.location.search).toBe("?thread=a1");
    expect(ctx.win.goDeltas()).toEqual([1]);
    expect(ctx.router.canGoBack()).toBe(false);
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });

    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    ctx.dispose();
  });

  it("rebinds existing desktop slot on reload at phone width without reversing history or growing browser stack", () => {
    const win = fakeWindow([{ url: "/?thread=a1" }], {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
    });
    vi.stubGlobal("window", win);

    const mountSession = (savedId: string | null) =>
      createRoot((dispose) => {
        const [selectedId, setSelectedId] = createSignal(savedId);
        const [newThreadOpen, setDraftOpen] = createSignal(false);
        const showThread = vi.fn((id: string) => {
          setDraftOpen(false);
          setSelectedId(id);
        });
        const showDraft = vi.fn((opts?: { clearSelection?: boolean }) => {
          if (opts?.clearSelection) setSelectedId(null);
          setDraftOpen(true);
        });
        const router = createThreadRouter({
          ready: () => true,
          currentThreadId: () => (newThreadOpen() ? null : selectedId()),
          isSelectable: (id) => ["a1", "a2", "a3"].includes(id),
          fallbackId: () => selectedId(),
          showThread,
          showDraft,
        });
        return {
          router,
          selectedId,
          open: (id: string) => {
            router.push(id);
            showThread(id);
          },
          dispose,
        };
      });

    const first = mountSession("a1");
    flush();
    first.open("a2");
    flush();
    first.dispose();

    win.setMedia(PHONE_MEDIA_QUERY, true);
    const entriesBeforeReload = win.entries().length;
    const reloaded = mountSession("a2");
    flush();
    expect(win.entries()).toHaveLength(entriesBeforeReload);

    reloaded.open("a3");
    flush();
    expect(win.entries()).toHaveLength(entriesBeforeReload);

    win.setMedia(PHONE_MEDIA_QUERY, false);
    flush();
    win.go(-1);
    flush();
    expect(reloaded.selectedId()).toBe("a1");
    expect(reloaded.router.canGoBack()).toBe(false);
    expect(reloaded.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });

    expect(reloaded.router.goForward()).toBe(true);
    flush();
    expect(reloaded.selectedId()).toBe("a2");
    expect(reloaded.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(reloaded.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });
    reloaded.dispose();
  });

  it("establishes the desktop entry-0 boundary when a narrow tab widens to desktop while retaining narrow entries", () => {
    const ctx = setup([{ url: "/external-origin" }, { url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: true },
      navigator: { standalone: false },
    });
    ctx.boot();
    flush();
    expect(ctx.win.entries()).toHaveLength(2);

    ctx.open("a3");
    flush();
    expect(ctx.win.entries()).toHaveLength(2);

    ctx.win.setMedia(PHONE_MEDIA_QUERY, false);
    flush();
    ctx.open("a2");
    flush();

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a3");
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.router.canGoBack()).toBe(false);
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });

    ctx.win.goDeltas();
    ctx.win.go(-1);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.win.location.search).toBe("?thread=a1");
    expect(ctx.win.goDeltas()).toEqual([1]);
    expect(ctx.router.canGoBack()).toBe(false);
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });
    ctx.dispose();
  });

  it("tracks in-app history bounds, never backs out at entry 0, skips dead entries, and keeps browser history in sync", () => {
    const ctx = setup([{ url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
    });
    ctx.boot();
    flush();
    expect([
      ctx.router.canGoBack(),
      ctx.router.canGoForward(),
      ctx.router.backTarget(),
      ctx.router.forwardTarget(),
    ]).toEqual([false, false, null, null]);
    expect(ctx.router.goBack()).toBe(false);
    expect(ctx.win.goDeltas()).toEqual([]);

    ctx.open("a2");
    flush();
    ctx.open("a3");
    flush();
    ctx.open("a3");
    flush();
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a2" });
    expect(ctx.router.canGoForward()).toBe(false);

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    expect(ctx.win.goDeltas()).toEqual([-1]);
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.win.goDeltas()).toEqual([-1]);
    expect(ctx.router.canGoBack()).toBe(false);
    expect(ctx.router.goBack()).toBe(false);
    expect(ctx.win.goDeltas()).toEqual([]);

    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    expect(ctx.win.goDeltas()).toEqual([1]);

    ctx.openDraft();
    flush();
    expect(ctx.newThreadOpen()).toBe(true);
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a2" });
    expect(ctx.router.canGoForward()).toBe(false);

    ctx.win.go(-1);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "a2"]);
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(ctx.router.forwardTarget()).toEqual({ kind: "draft" });

    ctx.open("a3");
    flush();
    ctx.setAgents(["a1", "a3"]);
    flush();
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.win.goDeltas()).toEqual([-2]);
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });
    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a3");
    expect(ctx.win.goDeltas()).toEqual([2]);
    ctx.dispose();
  });

  it("navigates the in-memory history stack in standalone PWAs using replaceState without growing browser history", () => {
    const ctx = setup([{ url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: false, "(display-mode: standalone)": true },
    });
    ctx.boot();
    flush();
    ctx.win.writes();

    ctx.open("a2");
    flush();
    ctx.openDraft();
    flush();
    expect(ctx.win.entries()).toHaveLength(1);
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a2" });

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "a2"]);
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(ctx.router.forwardTarget()).toEqual({ kind: "draft" });
    expect(ctx.win.goDeltas()).toEqual([]);
    expect(ctx.win.entries()).toEqual([{ url: "/?thread=a2", state: null }]);

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.router.canGoBack()).toBe(false);

    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.newThreadOpen()).toBe(true);
    expect(ctx.win.entries()).toEqual([{ url: "/", state: DRAFT }]);
    ctx.dispose();
  });

  it("replaces a draft entry when a new thread is sent and avoids self-loops after closing an empty draft", () => {
    const ctx = setup([{ url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
    });
    ctx.boot();
    flush();

    ctx.openDraft();
    flush();
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });

    ctx.showThread("a3");
    flush();
    expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });

    ctx.openDraft();
    flush();
    ctx.showThread("a1");
    flush();
    expect(ctx.router.canGoBack()).toBe(false);
    expect(ctx.router.backTarget()).toBeNull();
    ctx.dispose();
  });

  it("keeps view and URL aligned across Back/Forward round trips after exiting fullscreen", () => {
    for (const notifyMedia of [false, true]) {
      const ctx = setup([{ url: "/external-origin" }, { url: "/?thread=a1" }], "a1", {
        media: { [PHONE_MEDIA_QUERY]: false, [FULLSCREEN_DISPLAY_QUERY]: true },
        navigator: { standalone: false },
      });
      ctx.boot();
      flush();

      ctx.open("a2");
      flush();
      expect(ctx.win.location.search).toBe("?thread=a2");
      expect(ctx.win.entries()).toHaveLength(2);

      ctx.win.setMedia(FULLSCREEN_DISPLAY_QUERY, false, notifyMedia);
      ctx.open("a3");
      flush();
      expect(ctx.selectedId()).toBe("a3");
      expect(ctx.win.location.search).toBe("?thread=a3");
      expect(ctx.win.entries()).toHaveLength(4);

      ctx.win.goDeltas();
      expect(ctx.router.goBack()).toBe(true);
      flush();
      expect(ctx.selectedId()).toBe("a2");
      expect(ctx.win.location.search).toBe("?thread=a2");
      expect(ctx.win.goDeltas()).toEqual([-1]);

      expect(ctx.router.goBack()).toBe(true);
      flush();
      expect(ctx.selectedId()).toBe("a1");
      expect(ctx.win.location.search).toBe("?thread=a1");
      expect(ctx.win.goDeltas()).toEqual([]);
      expect(ctx.router.canGoBack()).toBe(false);

      ctx.win.go(-1);
      flush();
      expect(ctx.selectedId()).toBe("a1");
      expect(ctx.win.location.search).toBe("?thread=a1");
      expect(ctx.win.goDeltas()).toEqual([1]);

      expect(ctx.router.goForward()).toBe(true);
      flush();
      expect(ctx.selectedId()).toBe("a2");
      expect(ctx.win.location.search).toBe("?thread=a2");
      expect(ctx.win.goDeltas()).toEqual([]);

      expect(ctx.router.goForward()).toBe(true);
      flush();
      expect(ctx.selectedId()).toBe("a3");
      expect(ctx.win.location.search).toBe("?thread=a3");
      expect(ctx.win.goDeltas()).toEqual([1]);
      expect(ctx.router.canGoForward()).toBe(false);
      ctx.dispose();
    }
  });

  it("preserves rebased slots when a narrow-to-desktop widen and push happen in the same tick", () => {
    const ctx = setup([{ url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: true },
      navigator: { standalone: false },
    });
    ctx.boot();
    flush();

    ctx.open("a2");
    flush();

    ctx.win.setMedia(PHONE_MEDIA_QUERY, false);
    ctx.open("a3");
    flush();
    expect(ctx.selectedId()).toBe("a3");
    expect(ctx.win.location.search).toBe("?thread=a3");

    ctx.win.goDeltas();
    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    expect(ctx.win.location.search).toBe("?thread=a2");
    expect(ctx.win.goDeltas()).toEqual([-1]);

    expect(ctx.router.goBack()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a1");
    expect(ctx.win.location.search).toBe("?thread=a1");

    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a2");
    expect(ctx.win.location.search).toBe("?thread=a2");

    expect(ctx.router.goForward()).toBe(true);
    flush();
    expect(ctx.selectedId()).toBe("a3");
    expect(ctx.win.location.search).toBe("?thread=a3");
    expect(ctx.win.goDeltas()).toEqual([1]);
    ctx.dispose();
  });

  it("folds evicted desktop browser slots at the 50-entry cap so Back/Forward stays aligned with and without archived threads", () => {
    const archived = setup([{ url: "/?thread=a1" }], "a1", {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
      maxHistoryEntries: 50,
    });
    archived.setAgents(["a1", "a2", "a3", "a4"]);
    archived.boot();
    flush();

    for (let i = 0; i < 49; i += 1) {
      archived.open(i % 2 === 0 ? "a2" : "a3");
      flush();
    }
    archived.open("a4");
    flush();
    expect(archived.win.entries()).toHaveLength(50);

    archived.setAgents(["a1", "a4"]);
    flush();
    expect(archived.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });

    archived.win.goDeltas();
    expect(archived.router.goBack()).toBe(true);
    flush();
    expect(archived.selectedId()).toBe("a1");
    expect(archived.win.location.search).toBe("?thread=a1");
    expect(archived.win.goDeltas()).toEqual([-49]);
    expect(archived.router.canGoBack()).toBe(false);
    expect(archived.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a4" });

    expect(archived.router.goForward()).toBe(true);
    flush();
    expect(archived.selectedId()).toBe("a4");
    expect(archived.win.location.search).toBe("?thread=a4");
    expect(archived.win.goDeltas()).toEqual([49]);
    expect(archived.router.canGoForward()).toBe(false);
    archived.dispose();

    const ids = Array.from({ length: 56 }, (_, i) => `t${i}`);
    const full = setup([{ url: "/?thread=t0" }], "t0", {
      media: { [PHONE_MEDIA_QUERY]: false },
      navigator: { standalone: false },
      maxHistoryEntries: 50,
    });
    full.setAgents(ids);
    full.boot();
    flush();

    for (let i = 1; i < ids.length; i += 1) {
      full.open(must(ids[i]));
      flush();
    }
    expect(full.win.entries()).toHaveLength(50);

    for (let i = ids.length - 2; i >= 0; i -= 1) {
      const expected = must(ids[i]);
      expect(full.router.backTarget()).toEqual({ kind: "thread", threadId: expected });
      expect(full.router.goBack()).toBe(true);
      flush();
      expect(full.selectedId()).toBe(expected);
      expect(full.win.location.search).toBe(`?thread=${expected}`);
    }
    expect(full.router.canGoBack()).toBe(false);

    for (let i = 1; i < ids.length; i += 1) {
      const expected = must(ids[i]);
      expect(full.router.forwardTarget()).toEqual({ kind: "thread", threadId: expected });
      expect(full.router.goForward()).toBe(true);
      flush();
      expect(full.selectedId()).toBe(expected);
      expect(full.win.location.search).toBe(`?thread=${expected}`);
    }
    expect(full.router.canGoForward()).toBe(false);
    full.dispose();

    const standaloneIds = Array.from({ length: 61 }, (_, i) => `s${i}`);
    const standalone = setup([{ url: "/?thread=s0" }], "s0", {
      media: { [PHONE_MEDIA_QUERY]: false, "(display-mode: standalone)": true },
      maxHistoryEntries: 50,
    });
    standalone.setAgents(standaloneIds);
    standalone.boot();
    flush();

    for (let i = 1; i < standaloneIds.length; i += 1) {
      standalone.open(must(standaloneIds[i]));
      flush();
    }
    expect(standalone.win.entries()).toHaveLength(1);

    for (let i = standaloneIds.length - 2; i >= 0; i -= 1) {
      const expected = must(standaloneIds[i]);
      expect(standalone.router.goBack()).toBe(true);
      flush();
      expect(standalone.selectedId()).toBe(expected);
      expect(standalone.win.location.search).toBe(`?thread=${expected}`);
    }
    expect(standalone.router.canGoBack()).toBe(false);
    expect(standalone.win.goDeltas()).toEqual([]);

    for (let i = 1; i < standaloneIds.length; i += 1) {
      const expected = must(standaloneIds[i]);
      expect(standalone.router.goForward()).toBe(true);
      flush();
      expect(standalone.selectedId()).toBe(expected);
      expect(standalone.win.location.search).toBe(`?thread=${expected}`);
    }
    expect(standalone.router.canGoForward()).toBe(false);
    standalone.dispose();
  });

  it("retains native slots up to WebKit's 100-entry capacity after 52 pushes, native Back to A, and branching to X", () => {
    for (const singleJump of [true, false]) {
      const ids = new Set(["a0", ...Array.from({ length: 52 }, (_, i) => `t${i + 1}`), "x"]);
      const win = fakeWindow([{ url: "/?thread=a0" }], {
        media: { [PHONE_MEDIA_QUERY]: false },
        navigator: { standalone: false },
        maxHistoryEntries: 100,
      });
      vi.stubGlobal("window", win);

      const mountSession = (savedId: string | null) =>
        createRoot((dispose) => {
          const [selectedId, setSelectedId] = createSignal(savedId);
          const [newThreadOpen, setDraftOpen] = createSignal(false);
          const showThread = vi.fn((id: string) => {
            setDraftOpen(false);
            setSelectedId(id);
          });
          const showDraft = vi.fn((opts?: { clearSelection?: boolean }) => {
            if (opts?.clearSelection) setSelectedId(null);
            setDraftOpen(true);
          });
          const router = createThreadRouter({
            ready: () => true,
            currentThreadId: () => (newThreadOpen() ? null : selectedId()),
            isSelectable: (id) => ids.has(id),
            fallbackId: () => selectedId(),
            showThread,
            showDraft,
          });
          return {
            router,
            selectedId,
            open: (id: string) => {
              router.push(id);
              showThread(id);
            },
            dispose,
          };
        });

      const session = mountSession("a0");
      flush();

      for (let i = 1; i <= 52; i += 1) {
        session.open(`t${i}`);
        flush();
      }
      expect(win.entries()).toHaveLength(54);

      if (singleJump) {
        win.go(-52);
        flush();
      } else {
        for (let i = 0; i < 52; i += 1) {
          win.go(-1);
          flush();
        }
      }
      expect(session.selectedId()).toBe("a0");
      expect(win.location.search).toBe("?thread=a0");

      session.open("x");
      flush();
      expect(session.selectedId()).toBe("x");
      expect(win.location.search).toBe("?thread=x");

      win.goDeltas();
      expect(session.router.goBack()).toBe(true);
      flush();
      expect(session.selectedId()).toBe("a0");
      expect(win.location.search).toBe("?thread=a0");
      expect(win.goDeltas()).toEqual([-1]);
      expect(session.router.canGoBack()).toBe(false);
      expect(session.router.forwardTarget()).toEqual({ kind: "thread", threadId: "x" });

      expect(session.router.goForward()).toBe(true);
      flush();
      expect(session.selectedId()).toBe("x");
      expect(win.location.search).toBe("?thread=x");
      expect(win.goDeltas()).toEqual([1]);
      expect(session.router.canGoForward()).toBe(false);
      session.dispose();

      const reloaded = mountSession("x");
      flush();
      expect(reloaded.selectedId()).toBe("x");
      expect(win.location.search).toBe("?thread=x");

      win.go(-1);
      flush();
      expect(reloaded.selectedId()).toBe("a0");
      expect(win.location.search).toBe("?thread=a0");

      expect(reloaded.router.goForward()).toBe(true);
      flush();
      expect(reloaded.selectedId()).toBe("x");
      expect(win.location.search).toBe("?thread=x");
      reloaded.dispose();
    }
  });

  it("clears discarded native forward branches when returning to desktop from phone width or fullscreen", () => {
    for (const query of [PHONE_MEDIA_QUERY, FULLSCREEN_DISPLAY_QUERY]) {
      for (const notifyMedia of [true, false]) {
        const ctx = setup([{ url: "/external-origin" }, { url: "/?thread=a1" }], "a1", {
          media: { [PHONE_MEDIA_QUERY]: false, [FULLSCREEN_DISPLAY_QUERY]: false },
          navigator: { standalone: false },
        });
        ctx.boot();
        flush();

        ctx.open("a2");
        flush();
        expect(ctx.router.goBack()).toBe(true);
        flush();
        expect(ctx.selectedId()).toBe("a1");
        expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a2" });

        ctx.win.setMedia(query, true);
        flush();
        ctx.open("a3");
        flush();
        expect(ctx.selectedId()).toBe("a3");
        expect(ctx.router.backTarget()).toEqual({ kind: "thread", threadId: "a1" });
        expect(ctx.router.canGoForward()).toBe(false);

        ctx.win.go(1);
        flush();
        expect(ctx.selectedId()).toBe("a3");
        expect(ctx.win.location.search).toBe("?thread=a3");
        expect(ctx.router.canGoForward()).toBe(false);

        ctx.win.setMedia(query, false, notifyMedia);
        flush();
        expect(ctx.router.canGoForward()).toBe(false);

        ctx.win.go(1);
        flush();
        expect(ctx.selectedId()).toBe("a3");
        expect(ctx.win.location.search).toBe("?thread=a3");
        expect(ctx.router.canGoForward()).toBe(false);

        ctx.win.go(-1);
        flush();
        expect(ctx.selectedId()).toBe("a1");
        expect(ctx.win.location.search).toBe("?thread=a1");
        expect(ctx.router.canGoBack()).toBe(false);
        expect(ctx.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });

        ctx.win.go(-1);
        flush();
        expect(ctx.selectedId()).toBe("a1");
        expect(ctx.win.location.search).toBe("?thread=a1");

        ctx.win.go(1);
        flush();
        expect(ctx.selectedId()).toBe("a3");
        expect(ctx.win.location.search).toBe("?thread=a3");
        expect(ctx.router.canGoForward()).toBe(false);

        ctx.win.go(1);
        flush();
        expect(ctx.selectedId()).toBe("a3");
        expect(ctx.win.location.search).toBe("?thread=a3");
        ctx.dispose();
      }

      const backBeforeReturn = setup([{ url: "/?thread=a1" }], "a1", {
        media: { [PHONE_MEDIA_QUERY]: false, [FULLSCREEN_DISPLAY_QUERY]: false },
        navigator: { standalone: false },
      });
      backBeforeReturn.boot();
      flush();

      backBeforeReturn.open("a2");
      flush();
      expect(backBeforeReturn.router.goBack()).toBe(true);
      flush();

      backBeforeReturn.win.setMedia(query, true);
      flush();
      backBeforeReturn.open("a3");
      flush();
      expect(backBeforeReturn.router.goBack()).toBe(true);
      flush();
      expect(backBeforeReturn.selectedId()).toBe("a1");
      expect(backBeforeReturn.router.forwardTarget()).toEqual({ kind: "thread", threadId: "a3" });

      backBeforeReturn.win.setMedia(query, false);
      flush();
      expect(backBeforeReturn.selectedId()).toBe("a1");
      expect(backBeforeReturn.win.location.search).toBe("?thread=a1");

      backBeforeReturn.win.go(1);
      flush();
      expect(backBeforeReturn.selectedId()).toBe("a3");
      expect(backBeforeReturn.win.location.search).toBe("?thread=a3");
      expect(backBeforeReturn.router.canGoForward()).toBe(false);

      backBeforeReturn.win.go(1);
      flush();
      expect(backBeforeReturn.selectedId()).toBe("a3");
      backBeforeReturn.dispose();
    }
  });
});
