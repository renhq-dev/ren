import { batch, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildThreadUrl,
  createThreadRouter,
  parseThreadIdFromSearch,
  planHistorySync,
  readThreadRoute,
} from "./router";
import { must } from "../../test/assert";

const DRAFT = { renView: "draft" };
const at = (search: string, hash = "") => ({ pathname: "/", search, hash });

function fakeWindow(entries: Array<{ url: string; state?: unknown }>) {
  const stack = entries.map((e) => ({ url: e.url, state: e.state ?? null }));
  let index = stack.length - 1;
  const listeners = new Set<() => void>();
  const writes: string[] = [];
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
    },
    addEventListener: (_t: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_t: string, fn: () => void) => listeners.delete(fn),
    go(delta: number) {
      index += delta;
      for (const fn of listeners) fn();
    },
    entries: () => stack,
    listeners,
    writes: () => writes.splice(0),
  };
}

describe("router contract", () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(entries: Array<{ url: string; state?: unknown }>, savedId: string | null = "a2") {
    const win = fakeWindow(entries);
    vi.stubGlobal("window", win);
    return createRoot((dispose) => {
      const [agents, setAgents] = createSignal(["a1", "a2", "a3"]);
      const [loaded, setLoaded] = createSignal(false);
      const [settled, setSettled] = createSignal(false);
      const [selectedId, setSelectedId] = createSignal(savedId);
      const [newThreadOpen, setDraftOpen] = createSignal(false);
      const showThread = vi.fn((id: string) =>
        batch(() => {
          setDraftOpen(false);
          setSelectedId(id);
        }),
      );
      const showDraft = vi.fn((opts?: { clearSelection?: boolean }) =>
        batch(() => {
          if (opts?.clearSelection) setSelectedId(null);
          setDraftOpen(true);
        }),
      );
      const router = createThreadRouter({
        ready: () => loaded() && settled(),
        currentThreadId: () => (newThreadOpen() ? null : selectedId()),
        isSelectable: (id) => agents().includes(id),
        fallbackId: () => (selectedId() && agents().includes(selectedId()!) ? selectedId() : null),
        showThread,
        showDraft,
      });
      return {
        win,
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
    expect(planHistorySync(at("?thread=a1"), DRAFT, "a1", "push")).toEqual({
      mode: "replace",
      url: "/?thread=a1",
      state: null,
    });
    expect(planHistorySync(at(""), DRAFT, null, "push")).toBeNull();
  });

  it("holds deep links until ready, falls back to draft for dead links, restores saved thread on /, and resolves last Back/Forward entry during startup", () => {
    for (const id of ["gone", "constructor", "__proto__"]) {
      const ctx = setup([{ url: `/?thread=${id}&debug=1` }]);
      ctx.boot();
      expect(ctx.showThread).not.toHaveBeenCalled();
      expect(ctx.showDraft).toHaveBeenCalledWith({ clearSelection: true });
      expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([true, null]);
      expect(ctx.win.writes()).toEqual(["replace /?debug=1"]);
      ctx.dispose();
      expect(ctx.win.listeners.size).toBe(0);
    }

    const rootRestore = setup([{ url: "/" }], "a2");
    rootRestore.boot();
    expect(rootRestore.showThread.mock.calls).toEqual([["a2"]]);
    expect(rootRestore.win.writes()).toEqual(["replace /?thread=a2"]);
    rootRestore.dispose();

    const rootEmpty = setup([{ url: "/" }], null);
    rootEmpty.boot();
    expect([rootEmpty.newThreadOpen(), rootEmpty.selectedId()]).toEqual([true, null]);
    expect(rootEmpty.showDraft).toHaveBeenCalledWith({ clearSelection: false });
    rootEmpty.dispose();

    const reloadDraft = setup([{ url: "/", state: DRAFT }], "a2");
    reloadDraft.boot();
    expect([reloadDraft.newThreadOpen(), reloadDraft.showThread.mock.calls.length]).toEqual([
      true,
      0,
    ]);
    reloadDraft.dispose();

    const nav = setup([{ url: "/?thread=a1" }, { url: "/", state: DRAFT }, { url: "/?thread=a3" }]);
    nav.win.go(-1);
    nav.setLoaded(true);
    expect(nav.selectedId()).toBe("a2");
    nav.win.go(-1);
    nav.setSettled(true);
    expect(nav.showThread.mock.calls).toEqual([["a1"]]);
    expect(nav.win.writes()).toEqual([]);
    nav.dispose();
  });

  it("keeps user switches over initial links, restores drafts, and lands on draft on Back onto archived entries", () => {
    const ctx = setup([{ url: "/?thread=a1" }]);
    ctx.setLoaded(true);
    ctx.open("a3");
    ctx.setSettled(true);
    expect(ctx.selectedId()).toBe("a3");
    ctx.openDraft();
    ctx.win.go(-1);
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([false, "a3"]);
    ctx.setAgents(["a2"]);
    ctx.win.writes();
    ctx.win.go(-1);
    expect([ctx.newThreadOpen(), ctx.selectedId()]).toEqual([true, null]);
    expect(ctx.win.writes()).toEqual(["replace /"]);
    ctx.dispose();
  });
});
