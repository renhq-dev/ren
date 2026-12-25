import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildVisualBridge, stripVisualBridge } from "../src/lib/visuals/visualBridge.ts";
import { createLocalRoutes } from "./localRoutes.ts";

const bridgeScript = (token: string): string => {
  const match = /<script id="ren-visual-bridge">([\s\S]*)<\/script>/.exec(buildVisualBridge(token));
  if (match?.[1] === undefined) throw new Error("bridge script missing");
  return match[1];
};

function runBridge(
  options: {
    height?: number;
    manualRaf?: boolean;
  } = {},
) {
  const attributes = new Set<string>();
  const toggleAttribute = vi.fn((name: string, force: boolean) => {
    if (force) attributes.add(name);
    else attributes.delete(name);
  });
  const html = {
    toggleAttribute,
    hasAttribute: (name: string) => attributes.has(name),
  };
  const page = { height: options.height ?? 480 };
  const getBoundingClientRect = vi.fn(() => ({ height: page.height }));
  const body = { getBoundingClientRect };
  const posted: Record<string, unknown>[] = [];
  const listeners = new Map<string, { fn: (e: unknown) => void; options: unknown }>();
  const rafQueue = new Map<number, () => void>();
  const timerQueue = new Map<number, () => void>();
  let nextRafId = 1;
  let nextTimerId = 1;
  let resolveFonts!: () => void;
  const fontsReady = new Promise<void>((resolve) => {
    resolveFonts = resolve;
  });
  let resized: (entries?: unknown[]) => void = () => {};
  const requestAnimationFrame = vi.fn((cb: () => void) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  });
  const cancelAnimationFrame = vi.fn((id: number) => {
    rafQueue.delete(id);
  });
  const setTimeoutMock = vi.fn((cb: () => void) => {
    const id = nextTimerId++;
    timerQueue.set(id, cb);
    return id;
  });
  const clearTimeoutMock = vi.fn((id: number) => {
    timerQueue.delete(id);
  });
  const flushRaf = () => {
    while (rafQueue.size > 0) {
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of batch) cb();
    }
  };
  const flushTimers = () => {
    while (timerQueue.size > 0) {
      const batch = [...timerQueue.entries()];
      timerQueue.clear();
      for (const [, cb] of batch) cb();
    }
  };
  const window = {
    parent: { postMessage: (data: Record<string, unknown>) => posted.push(data) },
    addEventListener: (type: string, fn: (e: unknown) => void, opts?: unknown) =>
      listeners.set(type, { fn, options: opts }),
    requestAnimationFrame,
    cancelAnimationFrame,
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
  };
  class ResizeObserver {
    constructor(onResize: (entries?: unknown[]) => void) {
      resized = onResize;
    }
    observe() {}
  }
  vm.runInNewContext(bridgeScript("tok123"), {
    window,
    document: {
      body,
      documentElement: html,
      fonts: { ready: fontsReady },
    },
    ResizeObserver,
  });
  if (!options.manualRaf) flushRaf();
  const grow = (height: number, entries?: unknown[]) => {
    page.height = height;
    resized(entries);
    if (!options.manualRaf) flushRaf();
  };
  const load = () => {
    listeners.get("load")?.fn({});
    if (!options.manualRaf) flushRaf();
  };
  const keydown = (event: {
    key: string;
    defaultPrevented?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  }) => {
    listeners.get("keydown")?.fn({
      defaultPrevented: false,
      isComposing: false,
      keyCode: 0,
      ...event,
    });
  };
  return {
    html,
    body,
    posted,
    listeners,
    grow,
    load,
    keydown,
    flushRaf,
    flushTimers,
    resolveFonts,
    requestAnimationFrame,
    cancelAnimationFrame,
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    getBoundingClientRect,
    toggleAttribute,
    scrolls: () => attributes.has("data-ren-scroll"),
  };
}

describe("buildVisualBridge", () => {
  it("builds a bridge with no backslashes", () => {
    expect(buildVisualBridge("tok123")).not.toContain("\\");
  });

  it("leaves the client exactly the stored document once it strips this fetch's bridge", () => {
    const stored =
      '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{}</style></head><body><p>x</p></body></html>';
    const served = stored.replace("</body>", `${buildVisualBridge("tok123")}</body>`);
    expect(stripVisualBridge(served, "tok123")).toBe(stored);
    expect(stripVisualBridge(`${stored}${buildVisualBridge("tok123")}`, "tok123")).toBe(stored);
    expect(stripVisualBridge(served, "tok999")).toBeNull();
  });

  it("reports its height and attaches no wheel listener", () => {
    const bridge = runBridge();
    expect(bridge.posted).toEqual([
      { type: "ren-visual:ready", token: "tok123" },
      { type: "ren-visual:resize", token: "tok123", height: 480 },
    ]);
    expect(bridge.listeners.has("wheel")).toBe(false);
  });

  it("forwards unhandled Escape keydowns to the parent so engaged iframes disarm cleanly", () => {
    const bridge = runBridge();
    bridge.keydown({ key: "Enter" });
    bridge.keydown({ key: "Escape", defaultPrevented: true });
    bridge.keydown({ key: "Escape", isComposing: true });
    bridge.keydown({ key: "Escape", keyCode: 229 });
    expect(bridge.posted.filter((m) => m.type === "ren-visual:escape")).toEqual([]);

    bridge.keydown({ key: "Escape" });
    expect(bridge.posted.filter((m) => m.type === "ren-visual:escape")).toEqual([
      { type: "ren-visual:escape", token: "tok123" },
    ]);
  });

  it("defers the initial height read to requestAnimationFrame and coalesces parse, load, fonts, and resize", async () => {
    const bridge = runBridge({ height: 480, manualRaf: true });
    expect(bridge.posted).toEqual([{ type: "ren-visual:ready", token: "tok123" }]);
    expect(bridge.getBoundingClientRect).not.toHaveBeenCalled();
    expect(bridge.requestAnimationFrame).toHaveBeenCalledTimes(1);

    bridge.load();
    bridge.resolveFonts();
    await Promise.resolve();
    bridge.grow(480, [{ borderBoxSize: [{ blockSize: 480 }], contentRect: { height: 440 } }]);
    expect(bridge.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(bridge.getBoundingClientRect).not.toHaveBeenCalled();

    bridge.flushRaf();
    expect(bridge.getBoundingClientRect).not.toHaveBeenCalled();
    expect(bridge.toggleAttribute).not.toHaveBeenCalled();
    expect(bridge.posted).toEqual([
      { type: "ren-visual:ready", token: "tok123" },
      { type: "ren-visual:resize", token: "tok123", height: 480 },
    ]);
  });

  it("reads borderBoxSize or contentRect from ResizeObserver and deduplicates identical heights and scroll toggles", () => {
    const bridge = runBridge({ height: 480, manualRaf: true });
    bridge.flushRaf();
    expect(bridge.getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(bridge.toggleAttribute).not.toHaveBeenCalled();

    bridge.grow(480, [{ borderBoxSize: [{ blockSize: 480 }] }]);
    expect(bridge.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(bridge.posted.filter((m) => m.type === "ren-visual:resize")).toHaveLength(1);

    bridge.grow(640, [{ borderBoxSize: [{ blockSize: 639.2 }], contentRect: { height: 600 } }]);
    bridge.flushRaf();
    expect(bridge.getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(bridge.toggleAttribute).not.toHaveBeenCalled();
    expect(bridge.posted.at(-1)).toEqual({
      type: "ren-visual:resize",
      token: "tok123",
      height: 640,
    });

    bridge.grow(720, [{ contentRect: { height: 719.1 } }]);
    bridge.flushRaf();
    expect(bridge.getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(bridge.posted.at(-1)).toEqual({
      type: "ren-visual:resize",
      token: "tok123",
      height: 720,
    });

    bridge.load();
    bridge.flushRaf();
    expect(bridge.getBoundingClientRect).toHaveBeenCalledTimes(2);
    expect(bridge.posted.filter((m) => m.type === "ren-visual:resize")).toHaveLength(3);

    bridge.grow(4500, [{ borderBoxSize: [{ blockSize: 4500 }] }]);
    bridge.flushRaf();
    expect(bridge.toggleAttribute).toHaveBeenCalledTimes(1);
    expect(bridge.toggleAttribute).toHaveBeenLastCalledWith("data-ren-scroll", true);
    expect(bridge.scrolls()).toBe(true);

    bridge.grow(4600, [{ borderBoxSize: [{ blockSize: 4600 }] }]);
    bridge.flushRaf();
    expect(bridge.toggleAttribute).toHaveBeenCalledTimes(1);
    expect(bridge.posted.at(-1)).toEqual({
      type: "ren-visual:resize",
      token: "tok123",
      height: 4600,
    });

    bridge.grow(24, [{ borderBoxSize: [{ blockSize: 24 }] }]);
    bridge.flushRaf();
    expect(bridge.toggleAttribute).toHaveBeenCalledTimes(2);
    expect(bridge.toggleAttribute).toHaveBeenLastCalledWith("data-ren-scroll", false);
    expect(bridge.posted.filter((m) => m.type === "ren-visual:resize").at(-1)).toEqual({
      type: "ren-visual:resize",
      token: "tok123",
      height: 4600,
    });
  });

  it("flushes via the timeout fallback when requestAnimationFrame is throttled offscreen and cancels the other handle", () => {
    const offscreen = runBridge({ height: 400, manualRaf: true });
    expect(offscreen.posted).toEqual([{ type: "ren-visual:ready", token: "tok123" }]);
    expect(offscreen.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(offscreen.setTimeout).toHaveBeenCalledTimes(1);

    offscreen.flushTimers();
    expect(offscreen.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(offscreen.posted).toEqual([
      { type: "ren-visual:ready", token: "tok123" },
      { type: "ren-visual:resize", token: "tok123", height: 400 },
    ]);

    const onscreen = runBridge({ height: 320, manualRaf: true });
    onscreen.flushRaf();
    expect(onscreen.clearTimeout).toHaveBeenCalledTimes(1);
    expect(onscreen.posted).toEqual([
      { type: "ren-visual:ready", token: "tok123" },
      { type: "ren-visual:resize", token: "tok123", height: 320 },
    ]);
  });
});

describe("release check route", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  async function start(
    env: Record<string, string | undefined> = {},
    opts: { releaseCheckEnabled?: boolean; serverMode?: "dev" | "terminal" | "service" } = {
      releaseCheckEnabled: true,
    },
  ) {
    const stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-release-route-"));
    const npm = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ version: "0.2.0" })));
    const routes = createLocalRoutes({ stateDir, env, releaseFetch: npm, ...opts });
    const server = http.createServer((req, res) =>
      routes.middleware(req, res, () => res.writeHead(404).end()),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    cleanups.push(async () => {
      routes.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fsp.rm(stateDir, { recursive: true, force: true });
    });
    return {
      npm,
      stateDir,
      ask: (query = "", init?: RequestInit) => fetch(`${origin}/api/release-check${query}`, init),
    };
  }

  it("caches npm's answer in the state directory, and asks again only when forced", async () => {
    const { npm, stateDir, ask } = await start();
    const first = await ask();
    expect([first.status, first.headers.get("cache-control")]).toEqual([200, "no-store"]);
    const body = (await first.json()) as Record<string, unknown>;
    expect(body).toEqual({ latestVersion: "0.2.0", checkedAt: expect.any(Number) });
    expect(
      JSON.parse(await fsp.readFile(path.join(stateDir, "release-check.json"), "utf8")),
    ).toEqual(body);
    await ask();
    await ask("?force=0");
    expect(npm).toHaveBeenCalledTimes(1);
    npm.mockRejectedValueOnce(new Error("offline"));
    const failed = await ask("?force=1");
    expect([failed.status, await failed.json()]).toEqual([200, { ...body, error: "offline" }]);
    expect(npm).toHaveBeenCalledTimes(2);
  });

  it("rejects foreign origins and other methods, and stays off the network when turned off", async () => {
    const { npm, ask } = await start({ REN_NO_UPDATE_CHECK: "True" });
    expect((await ask("", { headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect((await ask("", { method: "POST" })).status).toBe(405);
    expect((await ask("", { method: "HEAD" })).status).toBe(405);
    const off = await ask("?force=1");
    expect([off.status, await off.json()]).toEqual([
      200,
      { latestVersion: null, checkedAt: null, disabled: true },
    ]);
    expect(npm).not.toHaveBeenCalled();

    const checkout = await start({}, {});
    expect([await (await checkout.ask("?force=1")).json()]).toEqual([
      { latestVersion: null, checkedAt: null, disabled: true },
    ]);
    expect(checkout.npm).not.toHaveBeenCalled();

    const dev = await start({}, { releaseCheckEnabled: true, serverMode: "dev" });
    expect([await (await dev.ask("?force=1")).json()]).toEqual([
      { latestVersion: null, checkedAt: null, disabled: true },
    ]);
    expect(dev.npm).not.toHaveBeenCalled();
  });
});

describe("local restart route", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  async function start(
    opts: {
      serverMode?: "dev" | "terminal" | "service" | undefined;
      platform?: NodeJS.Platform;
      restartService?: () => void | Promise<void>;
      onFinish?: () => void;
    } = {},
  ) {
    const stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-restart-route-"));
    const restartService = vi.fn(opts.restartService ?? (() => {}));
    const routes = createLocalRoutes({
      stateDir,
      ...(opts.serverMode !== undefined ? { serverMode: opts.serverMode } : {}),
      platform: opts.platform ?? "darwin",
      restartService,
    });
    const server = http.createServer((req, res) => {
      if (opts.onFinish) res.once("finish", opts.onFinish);
      routes.middleware(req, res, () => res.writeHead(404).end());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    cleanups.push(async () => {
      routes.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fsp.rm(stateDir, { recursive: true, force: true });
    });
    return {
      origin,
      port,
      restartService,
      send: (init?: RequestInit) => fetch(`${origin}/api/restart`, init),
    };
  }

  it("enforces POST, strict origin, loopback host without proxy headers, and macOS service mode", async () => {
    const { origin, port, restartService, send } = await start({
      serverMode: "service",
      platform: "darwin",
    });

    expect((await send({ method: "GET", headers: { Origin: origin } })).status).toBe(405);
    expect((await send({ method: "PUT", headers: { Origin: origin } })).status).toBe(405);
    expect((await send({ method: "POST" })).status).toBe(403);
    expect(
      (await send({ method: "POST", headers: { Origin: "https://evil.example" } })).status,
    ).toBe(403);
    expect(
      (
        await send({
          method: "POST",
          headers: { Origin: origin, "X-Forwarded-For": "100.64.0.1" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await send({
          method: "POST",
          headers: { Origin: origin, Forwarded: "for=100.64.0.1" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await send({
          method: "POST",
          headers: { Origin: origin, "Tailscale-User-Login": "user@example.com" },
        })
      ).status,
    ).toBe(403);

    const nonLoopbackHostStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/restart",
          method: "POST",
          headers: {
            Host: `mac.tail1234.ts.net:${port}`,
            Origin: `http://mac.tail1234.ts.net:${port}`,
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(nonLoopbackHostStatus).toBe(403);
    expect(restartService).not.toHaveBeenCalled();

    for (const bad of [
      { serverMode: "terminal" as const, platform: "darwin" as const },
      { serverMode: "dev" as const, platform: "darwin" as const },
      { serverMode: undefined, platform: "darwin" as const },
      { serverMode: "service" as const, platform: "linux" as const },
    ]) {
      const target = await start(bad);
      const res = await target.send({
        method: "POST",
        headers: { Origin: target.origin },
      });
      expect(res.status).toBe(501);
      expect(await res.json()).toEqual({ error: expect.any(String) });
      expect(target.restartService).not.toHaveBeenCalled();
    }
  });

  it("flushes 202 JSON before triggering the detached restart callback", async () => {
    const events: string[] = [];
    const { origin, restartService, send } = await start({
      serverMode: "service",
      platform: "darwin",
      onFinish: () => {
        events.push("finish");
      },
      restartService: () => {
        events.push("restart");
      },
    });
    const res = await send({
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
    });
    const body = await res.json();
    expect(res.status).toBe(202);
    expect(body).toEqual({ ok: true, mode: "service" });
    await vi.waitFor(() => expect(restartService).toHaveBeenCalledTimes(1));
    expect(events).toEqual(["finish", "restart"]);
  });
});
