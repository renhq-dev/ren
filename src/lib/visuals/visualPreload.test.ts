import { describe, expect, it, vi } from "vitest";
import type { TimelineItem } from "../timeline/timeline";
import type { VisualDoc } from "./visualStore";
import { createVisualDocs } from "./visualDocs";
import {
  areVisualsCached,
  preloadVisuals,
  registerVisualDocs,
  registerVisualFramePreloader,
  visualPaths,
} from "./visualPreload";

const assistant = (key: string, ...paths: string[]) => ({
  key,
  type: "assistant_message" as const,
  text: ["Intro", ...paths.map((p) => `[Figure](file://${p} "visual")`), "Outro"].join("\n\n"),
});

const doc: VisualDoc = { mode: "interactive", visual: null, template: null };

const hit = { kind: "hit", doc } as const;
const miss = { kind: "miss", doc: undefined } as const;

describe("visual preload", () => {
  it("lists each rendered visual once and ignores ones that only appear as text", () => {
    const items: TimelineItem[] = [
      { ...assistant("u", "/v/quoted.html"), type: "user_message" },
      assistant("a", "/v/one.html", "/v/two.html"),
      assistant("b", "/v/two.html"),
      { key: "c", type: "assistant_message", text: '```\n[F](file:///v/code.html "visual")\n```' },
    ];
    expect(visualPaths(items)).toEqual(["/v/one.html", "/v/two.html"]);
  });

  it("fetches only uncached visuals and waits for them so rows mount at their real height", async () => {
    const fetched: string[] = [];
    const docs = {
      peek: (path: string) => (path === "/v/cached.html" ? hit : miss),
      fetchDoc: vi.fn(async (path: string) => {
        fetched.push(path);
        return doc;
      }),
    };
    await preloadVisuals([assistant("a", "/v/cached.html", "/v/new.html")], "local-1", { docs });
    expect(fetched).toEqual(["/v/new.html"]);
  });

  it("never preloads a remote thread's visuals through this host's server", async () => {
    const docs = { peek: () => miss, fetchDoc: vi.fn(async () => doc) };
    await preloadVisuals([assistant("a", "/home/peer/v.html")], "srv_gpu:remote-1", { docs });
    expect(docs.fetchDoc).not.toHaveBeenCalled();
  });

  it("shares a slow peer read with mount and keeps failures scoped to that peer", async () => {
    vi.useFakeTimers();
    try {
      const pending = Promise.withResolvers<never>();
      const readFile = vi.fn(() => pending.promise);
      const local = vi.fn();
      const docs = createVisualDocs(4, local, () => doc);
      const path = "/peer/chart.html";
      const remote = { hostId: "srv_gpu", readFile };
      const preload = () =>
        preloadVisuals([assistant("a", path)], "srv_gpu:thread", { docs, readFile });
      const waiting = preload();
      await vi.advanceTimersByTimeAsync(500);
      await waiting;
      expect(readFile).toHaveBeenCalledWith(
        "/peer",
        "chart.html",
        undefined,
        expect.any(Number),
        expect.any(Number),
      );
      const mounted = docs.fetchDoc(path, undefined, remote);
      pending.reject(new Error("peer unavailable"));
      expect(await mounted).toBeNull();
      await preload();
      expect(docs.peek(path, remote.hostId).kind).toBe("failed");
      expect(docs.peek(path).kind).toBe("miss");
      expect(readFile).toHaveBeenCalledTimes(1);
      expect(local).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting at its deadline and leaves the fetch running for the frame to join", async () => {
    vi.useFakeTimers();
    let resolve: (value: VisualDoc | null) => void = () => {};
    const docs = {
      peek: () => miss,
      fetchDoc: vi.fn(() => new Promise<VisualDoc | null>((done) => (resolve = done))),
    };
    let settled = false;
    const waiting = preloadVisuals([assistant("a", "/v/slow.html")], "local-1", {
      docs,
      waitMs: 500,
    }).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(settled).toBe(true);
    expect(docs.fetchDoc).toHaveBeenCalledWith("/v/slow.html", undefined, null);
    resolve(doc);
    vi.useRealTimers();
  });

  it("reports visual warmth synchronously and turns cold after LRU eviction", async () => {
    const docs = createVisualDocs(
      1,
      async () => new Response(null, { status: 404 }),
      () => doc,
      200,
    );
    const items = [assistant("a", "/v/evict.html")];
    expect(areVisualsCached([assistant("plain")], "local")).toBe(true);
    expect(areVisualsCached(items, "local", docs)).toBe(false);
    await docs.fetchDoc("/v/evict.html");
    expect([docs.size(), areVisualsCached(items, "local", docs)]).toEqual([1, true]);
    await docs.fetchDoc("/v/other.html");
    expect([docs.size(), areVisualsCached(items, "local", docs)]).toEqual([1, false]);
  });

  it("preloads the registered VisualFrame chunk alongside visual documents only when visuals exist", async ({
    onTestFinished,
  }) => {
    const loadFrame = vi.fn(async () => {});
    const docs = {
      peek: vi.fn(() => hit),
      fetchDoc: vi.fn(async () => doc),
    };
    const restoreDocs = registerVisualDocs(docs);
    const restoreFrame = registerVisualFramePreloader(loadFrame);
    onTestFinished(() => {
      restoreFrame();
      restoreDocs();
    });
    const items = [assistant("a", "/v/chart.html")];
    expect(areVisualsCached([assistant("plain")], "local")).toBe(true);
    expect(areVisualsCached(items, "local")).toBe(false);
    await preloadVisuals([assistant("plain")], "local");
    expect(loadFrame).not.toHaveBeenCalled();
    await preloadVisuals(items, "local");
    expect(loadFrame).toHaveBeenCalledTimes(1);
    expect(areVisualsCached(items, "local")).toBe(true);
  });

  it("awaits VisualFrame past the document deadline and still preloads it for remote threads without readFile", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    const docs = {
      peek: vi.fn(() => hit),
      fetchDoc: vi.fn(async () => doc),
    };
    const restoreDocs = registerVisualDocs(docs);
    let restoreFrame = () => {};
    onTestFinished(() => {
      restoreFrame();
      restoreDocs();
      vi.useRealTimers();
    });

    const slowFrame = Promise.withResolvers<void>();
    const loadSlow = vi.fn(() => slowFrame.promise);
    restoreFrame = registerVisualFramePreloader(loadSlow);

    const items = [assistant("a", "/v/chart.html")];
    let done = false;
    const waiting = preloadVisuals(items, "local", { waitMs: 50 }).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(false);
    expect(areVisualsCached(items, "local")).toBe(false);

    slowFrame.resolve();
    await waiting;
    expect(done).toBe(true);
    expect(areVisualsCached(items, "local")).toBe(true);

    restoreFrame();
    const remoteFrame = Promise.withResolvers<void>();
    const loadRemote = vi.fn(() => remoteFrame.promise);
    restoreFrame = registerVisualFramePreloader(loadRemote);

    const remoteWaiting = preloadVisuals(items, "srv_gpu:remote-1");
    expect(loadRemote).toHaveBeenCalledTimes(1);
    expect(docs.fetchDoc).not.toHaveBeenCalled();
    remoteFrame.resolve();
    await remoteWaiting;
    expect(areVisualsCached(items, "srv_gpu:remote-1")).toBe(true);
  });
});
