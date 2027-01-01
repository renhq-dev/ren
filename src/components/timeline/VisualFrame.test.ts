import { flush as flushSync, createRenderEffect, createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createVisualFrameState, type VisualDocsReader } from "../../lib/visuals/visualArrival";

interface FakeDoc {
  visual: { title: string } | null;
}

describe("VisualFrame arrival", () => {
  it("materializes resolved static and interactive visuals once on live arrival and renders 0ms on hydration or cache hits", async () => {
    const staticDoc: FakeDoc = { visual: { title: "Chart" } };
    const interactiveDoc: FakeDoc = { visual: null };

    let resolveStatic!: (doc: FakeDoc | null) => void;
    let resolveInteractive!: (doc: FakeDoc | null) => void;
    let resolveHydrated!: (doc: FakeDoc | null) => void;

    const docs: VisualDocsReader<FakeDoc> = {
      peek(path) {
        if (path === "/cached-static.html") return { status: "hit", doc: staticDoc };
        if (path === "/cached-interactive.html") return { status: "hit", doc: interactiveDoc };
        return { status: "miss", doc: undefined };
      },
      fetchDoc(path) {
        if (path === "/live-static.html") {
          return new Promise((resolve) => {
            resolveStatic = resolve;
          });
        }
        if (path === "/live-interactive.html") {
          return new Promise((resolve) => {
            resolveInteractive = resolve;
          });
        }
        if (path === "/hydrated-interactive.html") {
          return new Promise((resolve) => {
            resolveHydrated = resolve;
          });
        }
        return Promise.resolve(null);
      },
    };

    const cachedLive = createRoot((dispose) => ({
      state: createVisualFrameState({ path: () => "/cached-static.html", arrive: true, docs }),
      dispose,
    }));
    expect(cachedLive.state.doc()).toBe(staticDoc);
    expect(cachedLive.state.arriving()).toBe(false);
    cachedLive.dispose();

    const cachedSwitch = createRoot((dispose) => ({
      state: createVisualFrameState({
        path: () => "/cached-interactive.html",
        arrive: false,
        docs,
      }),
      dispose,
    }));
    expect(cachedSwitch.state.doc()).toBe(interactiveDoc);
    expect(cachedSwitch.state.arriving()).toBe(false);
    cachedSwitch.dispose();

    const hydratedAsync = createRoot((dispose) => ({
      state: createVisualFrameState({
        path: () => "/hydrated-interactive.html",
        arrive: false,
        docs,
      }),
      dispose,
    }));
    expect(hydratedAsync.state.doc()).toBeUndefined();
    expect(hydratedAsync.state.arriving()).toBe(false);
    flushSync();
    resolveHydrated(interactiveDoc);
    await Promise.resolve();
    flushSync();
    expect(hydratedAsync.state.doc()).toBe(interactiveDoc);
    expect(hydratedAsync.state.arriving()).toBe(false);
    hydratedAsync.dispose();

    const liveStatic = createRoot((dispose) => ({
      state: createVisualFrameState({ path: () => "/live-static.html", arrive: true, docs }),
      dispose,
    }));
    expect(liveStatic.state.doc()).toBeUndefined();
    expect(liveStatic.state.arriving()).toBe(true);
    flushSync();
    resolveStatic(staticDoc);
    await Promise.resolve();
    flushSync();
    expect(liveStatic.state.doc()).toBe(staticDoc);
    expect(liveStatic.state.arriving()).toBe(true);
    const el = {} as EventTarget;
    const child = {} as EventTarget;
    liveStatic.state.settle({ target: child, currentTarget: el });
    flushSync();
    expect(liveStatic.state.arriving()).toBe(true);
    liveStatic.state.settle({ target: el, currentTarget: el });
    flushSync();
    expect(liveStatic.state.arriving()).toBe(false);
    liveStatic.dispose();

    const liveInteractive = createRoot((dispose) => {
      const [path, setPath] = createSignal("/live-interactive.html");
      const state = createVisualFrameState({ path, arrive: true, docs });
      const frames: unknown[] = [];
      createRenderEffect(
        () => [path(), state.doc(), state.arriving()],
        (frame) => {
          frames.push(frame);
        },
      );
      return { state, setPath, dispose, frames };
    });
    expect(liveInteractive.state.doc()).toBeUndefined();
    expect(liveInteractive.state.arriving()).toBe(true);
    flushSync();
    resolveInteractive(interactiveDoc);
    await Promise.resolve();
    flushSync();
    expect(liveInteractive.state.doc()).toBe(interactiveDoc);
    expect(liveInteractive.state.arriving()).toBe(true);
    liveInteractive.frames.length = 0;
    liveInteractive.setPath("/cached-static.html");
    flushSync();
    expect(liveInteractive.frames).toEqual([["/cached-static.html", staticDoc, false]]);
    expect(liveInteractive.state.arriving()).toBe(false);
    liveInteractive.dispose();
  });

  it("announces only docs that resolve after mount, once they are set", async () => {
    const lateDoc: FakeDoc = { visual: { title: "Late" } };
    const pending = new Map<string, (doc: FakeDoc | null) => void>();
    const docs: VisualDocsReader<FakeDoc> = {
      peek: (path) =>
        path === "/cached.html"
          ? { status: "hit", doc: lateDoc }
          : { status: "miss", doc: undefined },
      fetchDoc: (path) => new Promise((resolve) => pending.set(path, resolve)),
    };
    const announced: (FakeDoc | null | undefined)[] = [];
    const frame = createRoot((dispose) => {
      const [path, setPath] = createSignal("/abandoned.html");
      const state = createVisualFrameState({
        path,
        arrive: false,
        docs,
        onLateDoc: () => {
          announced.push(state.doc());
        },
      });
      return { setPath, dispose };
    });
    flushSync();
    frame.setPath("/cached.html");
    flushSync();
    pending.get("/abandoned.html")!(lateDoc);
    await Promise.resolve();
    flushSync();
    frame.setPath("/late.html");
    flushSync();
    pending.get("/late.html")!(lateDoc);
    await Promise.resolve();
    flushSync();
    await Promise.resolve();
    expect(announced).toEqual([lateDoc]);
    frame.dispose();
  });

  it("mounts a cached failure immediately and bypasses it only on retry or reconnect", async () => {
    const fetchDoc = vi.fn(async () => null);
    const frame = createRoot((dispose) => {
      const [connected, setConnected] = createSignal(true);
      const state = createVisualFrameState({
        path: () => "/broken.html",
        hostId: () => "srv_mini",
        reader: () => "peer",
        connected,
        arrive: true,
        docs: { peek: () => ({ status: "failed", doc: null }), fetchDoc },
      });
      return { state, setConnected, dispose };
    });
    flushSync();
    expect(frame.state.doc()).toBeNull();
    expect(frame.state.arriving()).toBe(false);
    expect(fetchDoc).not.toHaveBeenCalled();
    frame.state.retry();
    flushSync();
    await Promise.resolve();
    flushSync();
    frame.setConnected(false);
    flushSync();
    frame.setConnected(true);
    flushSync();
    expect(fetchDoc).toHaveBeenCalledTimes(2);
    for (const args of fetchDoc.mock.calls) {
      expect(args).toEqual(["/broken.html", expect.any(AbortSignal), "srv_mini", "peer", true]);
    }
    frame.dispose();
  });

  it("waits for remote readers when connected, recovers automatically on reconnect, and retries manually after failure", async () => {
    const staticDoc: FakeDoc = { visual: { title: "Remote table" } };
    const fetchCalls: { path: string; hostId: string | null | undefined; reader: unknown }[] = [];
    let nextResult: FakeDoc | null = null;
    let resolvePending: ((doc: FakeDoc | null) => void) | null = null;
    const docs: VisualDocsReader<FakeDoc, string> = {
      peek: () => ({ status: "miss", doc: undefined }),
      fetchDoc(path, _signal, hostId, reader) {
        fetchCalls.push({ path, hostId, reader });
        if (nextResult === null && fetchCalls.length === 1) {
          return Promise.resolve(null);
        }
        return new Promise((resolve) => {
          resolvePending = resolve;
        });
      },
    };

    const [reader, setReader] = createSignal<string | null>(null);
    const [connected, setConnected] = createSignal<boolean>(true);

    const frame = createRoot((dispose) => ({
      state: createVisualFrameState({
        path: () => "/remote/table.html",
        hostId: () => "srv_mini",
        reader,
        connected,
        arrive: false,
        docs,
      }),
      dispose,
    }));

    flushSync();
    expect(frame.state.doc()).toBeUndefined();
    expect(fetchCalls).toEqual([]);

    setConnected(false);
    flushSync();
    expect(frame.state.doc()).toBeNull();
    expect(frame.state.canRetry()).toBe(false);

    setReader("reader-1");
    setConnected(true);
    flushSync();
    expect(fetchCalls).toHaveLength(1);
    await Promise.resolve();
    flushSync();
    expect(frame.state.doc()).toBeNull();
    expect(frame.state.canRetry()).toBe(true);
    expect(frame.state.retrying()).toBe(false);

    nextResult = staticDoc;
    frame.state.retry();
    flushSync();
    expect(frame.state.retrying()).toBe(true);
    expect(frame.state.doc()).toBeNull();
    expect(fetchCalls).toHaveLength(2);

    resolvePending!(staticDoc);
    await Promise.resolve();
    flushSync();
    expect(frame.state.doc()).toBe(staticDoc);
    expect(frame.state.retrying()).toBe(false);

    setConnected(false);
    setReader(null);
    flushSync();
    expect(frame.state.doc()).toBe(staticDoc);
    expect(fetchCalls).toHaveLength(2);

    frame.dispose();
  });
});
