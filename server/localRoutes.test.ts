import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildVisualBridge, stripVisualBridge } from "../src/lib/visuals/visualBridge.ts";
import {
  createRouteDispatcher,
  loopbackOnlyAction,
  sameOriginRead,
  sendJson,
  strictJsonMutation,
} from "./httpUtils.ts";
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
  const docListeners = new Map<string, { fn: (e: unknown) => void; options: unknown }>();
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
      getElementById: () => null,
      addEventListener: (type: string, fn: (e: unknown) => void, opts?: unknown) =>
        docListeners.set(type, { fn, options: opts }),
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
  const docClick = (event: Record<string, unknown>) => {
    const preventDefault = vi.fn();
    docListeners.get("click")?.fn({
      isTrusted: true,
      button: 0,
      preventDefault,
      ...event,
    });
    return { preventDefault };
  };
  return {
    html,
    body,
    posted,
    listeners,
    docListeners,
    grow,
    load,
    keydown,
    docClick,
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

  it("posts ren-visual:add-draft only on trusted primary clicks of enabled [data-ren-draft] controls", () => {
    const bridge = runBridge();
    const makeBtn = (
      attrs: Record<string, string | null>,
      opts: { disabled?: boolean; matchesDisabled?: boolean } = {},
    ) => {
      const btn = {
        nodeType: 1,
        disabled: Boolean(opts.disabled),
        closest: (selector: string) => (selector === "[data-ren-draft]" ? btn : null),
        getAttribute: (name: string) => attrs[name] ?? null,
        matches: (selector: string) => selector === ":disabled" && Boolean(opts.matchesDisabled),
      };
      return btn;
    };

    const enabled = makeBtn({ "data-ren-draft": "Use Balanced" });
    const textChild = { nodeType: 3, parentNode: enabled };
    const r1 = bridge.docClick({ target: textChild });
    expect(r1.preventDefault).toHaveBeenCalledTimes(1);

    const untrusted = bridge.docClick({ isTrusted: false, target: enabled });
    const rightClick = bridge.docClick({ button: 2, target: enabled });
    const nativeDisabled = bridge.docClick({
      target: makeBtn({ "data-ren-draft": "No" }, { disabled: true }),
    });
    const ariaDisabled = bridge.docClick({
      target: makeBtn({ "data-ren-draft": "No", "aria-disabled": "true" }),
    });
    const fieldsetDisabled = bridge.docClick({
      target: makeBtn({ "data-ren-draft": "No" }, { matchesDisabled: true }),
    });
    const blank = bridge.docClick({ target: makeBtn({ "data-ren-draft": "   " }) });

    expect(
      [untrusted, rightClick, nativeDisabled, ariaDisabled, fieldsetDisabled, blank].every(
        (res) => res.preventDefault.mock.calls.length === 0,
      ),
    ).toBe(true);
    expect(bridge.posted.filter((m) => m.type === "ren-visual:add-draft")).toEqual([
      { type: "ren-visual:add-draft", token: "tok123", text: "Use Balanced" },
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
      expect(await res.json()).toEqual({
        error: expect.any(String),
        code: "edge.restart_unavailable",
      });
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

describe("edge route policy constructors", () => {
  it("enforces mandatory origin, locality, method, body cap, and parser policies at compile time", () => {
    const verifyCompileTimeConstraints = () => {
      strictJsonMutation(
        // @ts-expect-error maxBytes is mandatory on JSON mutations
        {
          path: "/api/missing-max-bytes",
          method: "POST",
          origin: "strict",
          locality: "any",
          parse: (raw: unknown) => raw,
          invalidMessage: "Invalid",
          handle: ({ res }) => sendJson(res, 200, { ok: true }),
        },
      );

      strictJsonMutation(
        // @ts-expect-error parse is mandatory on JSON mutations
        {
          path: "/api/missing-parse",
          method: "POST",
          origin: "strict",
          locality: "any",
          maxBytes: 1024,
          invalidMessage: "Invalid",
          handle: ({ res }) => sendJson(res, 200, { ok: true }),
        },
      );

      strictJsonMutation(
        // @ts-expect-error invalidMessage is mandatory on JSON mutations
        {
          path: "/api/missing-invalid-message",
          method: "POST",
          origin: "strict",
          locality: "any",
          maxBytes: 1024,
          parse: (raw: unknown) => raw,
          handle: ({ res }) => sendJson(res, 200, { ok: true }),
        },
      );

      strictJsonMutation(
        // @ts-expect-error origin is mandatory on JSON mutations
        {
          path: "/api/missing-origin",
          method: "POST",
          locality: "any",
          maxBytes: 1024,
          parse: (raw: unknown) => raw,
          invalidMessage: "Invalid",
          handle: ({ res }) => sendJson(res, 200, { ok: true }),
        },
      );

      strictJsonMutation({
        path: "/api/weak-origin",
        method: "POST",
        // @ts-expect-error JSON mutations cannot weaken origin to "allowed"
        origin: "allowed",
        locality: "any",
        maxBytes: 1024,
        parse: (raw: unknown) => raw,
        invalidMessage: "Invalid",
        handle: ({ res }) => sendJson(res, 200, { ok: true }),
      });

      strictJsonMutation(
        // @ts-expect-error locality is mandatory on JSON mutations
        {
          path: "/api/missing-locality",
          method: "POST",
          origin: "strict",
          maxBytes: 1024,
          parse: (raw: unknown) => raw,
          invalidMessage: "Invalid",
          handle: ({ res }) => sendJson(res, 200, { ok: true }),
        },
      );

      strictJsonMutation({
        path: "/api/get-mutation",
        // @ts-expect-error GET is not allowed on JSON mutations
        method: "GET",
        origin: "strict",
        locality: "any",
        maxBytes: 1024,
        parse: (raw: unknown) => raw,
        invalidMessage: "Invalid",
        handle: ({ res }) => sendJson(res, 200, { ok: true }),
      });

      sameOriginRead({
        path: "/api/post-read",
        // @ts-expect-error sameOriginRead rejects mutation methods
        methods: ["POST"],
        handle: ({ res }) => sendJson(res, 200, { ok: true }),
      });

      sameOriginRead({
        path: "/local-empty",
        // @ts-expect-error sameOriginRead requires at least one read method when methods is set
        methods: [],
        handle: () => {},
      });

      loopbackOnlyAction({
        path: "/api/get-action",
        // @ts-expect-error loopbackOnlyAction requires a mutation HTTP method
        method: "GET",
        handle: ({ res }) => sendJson(res, 200, { ok: true }),
      });

      createRouteDispatcher([
        // @ts-expect-error raw unbranded route objects cannot bypass policy constructors
        {
          path: "/api/unbranded",
          methods: ["POST"],
          policy: { origin: "strict", locality: "loopback" },
          dispatch: () => {},
        },
      ]);

      const readRoute = sameOriginRead({
        path: "/api/read-only",
        handle: () => {},
      });
      createRouteDispatcher([
        // @ts-expect-error spreading a read route cannot swap in a mutation method
        { ...readRoute, methods: ["POST"] },
      ]);

      const mutationRoute = strictJsonMutation({
        path: "/api/strict-mutation",
        method: "POST",
        origin: "strict",
        locality: "loopback",
        maxBytes: 1024,
        parse: (raw: unknown) => raw,
        invalidMessage: "Invalid",
        handle: () => {},
      });
      createRouteDispatcher([
        // @ts-expect-error spreading a JSON mutation cannot weaken its origin policy
        { ...mutationRoute, policy: { ...mutationRoute.policy, origin: "allowed" } },
      ]);
    };

    expect(typeof verifyCompileTimeConstraints).toBe("function");
    for (const invalidCap of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        strictJsonMutation({
          path: "/api/bad-cap",
          method: "POST",
          origin: "strict",
          locality: "any",
          maxBytes: invalidCap,
          parse: (raw: unknown) => raw,
          invalidMessage: "Invalid",
          handle: () => {},
        }),
      ).toThrow(/Invalid maxBytes/);
    }

    const dupRoute = sameOriginRead({ path: "/api/dup", handle: () => {} });
    expect(() => createRouteDispatcher([dupRoute, dupRoute])).toThrow(
      /Duplicate route registration: GET \/api\/dup/,
    );
  });
});

describe("registered edge route security matrix", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  async function startMatrixServer(options: { openLocal?: (() => Promise<void>) | null } = {}) {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-route-matrix-"));
    const stateDir = path.join(tmpRoot, "state");
    const visualsDir = path.join(stateDir, "visuals");
    await fsp.mkdir(visualsDir, { recursive: true });
    const imageFile = path.join(tmpRoot, "sample.png");
    const videoFile = path.join(tmpRoot, "sample.mp4");
    const visualFile = path.join(visualsDir, "sample.html");
    await Promise.all([
      fsp.writeFile(imageFile, Buffer.from("png")),
      fsp.writeFile(videoFile, Buffer.alloc(64, 1)),
      fsp.writeFile(visualFile, "<!doctype html><html><body><p>ok</p></body></html>"),
    ]);
    const mediaRequestPaths: Readonly<Record<string, string>> = {
      "/local-image": `/local-image?path=${encodeURIComponent(imageFile)}`,
      "/local-video": `/local-video?path=${encodeURIComponent(videoFile)}`,
      "/local-visual": `/local-visual?path=${encodeURIComponent(visualFile)}&token=abcdef1234`,
    };
    const routes = createLocalRoutes({
      stateDir,
      allowedImageRoots: [tmpRoot],
      openLocal: options.openLocal !== undefined ? options.openLocal : async () => {},
      serverMode: "service",
      platform: "darwin",
      restartService: () => {},
      releaseCheckEnabled: false,
      bundleManifest: {
        bundleId: "matrix-1",
        builtAt: "2026-01-01T00:00:00.000Z",
        minNativeApi: 1,
        appVersion: "0.0.1",
      },
    });
    const server = http.createServer((req, res) =>
      routes.middleware(req, res, () => {
        res.statusCode = 404;
        res.end("next");
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    cleanups.push(async () => {
      routes.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    });

    const rawRequest = (
      method: string,
      reqPath: string,
      headers: Record<string, string> = {},
      body?: string,
    ): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, path: reqPath, method, headers },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
      });

    return { port, origin, routes: routes.routes, mediaRequestPaths, rawRequest };
  }

  it("enforces origin, locality, method, content-type, and body-cap policies across every registered route", async () => {
    const { port, origin, routes, mediaRequestPaths, rawRequest } = await startMatrixServer();
    const requestTarget = (routePath: string) => mediaRequestPaths[routePath] ?? routePath;
    const registeredPaths = [...new Set(routes.map((route) => route.path))].sort();
    expect(registeredPaths).toEqual([
      "/api/bundle-manifest",
      "/api/daemon",
      "/api/open-local",
      "/api/release-check",
      "/api/remote-access",
      "/api/restart",
      "/api/voice-config",
      "/api/voice-config/test",
      "/local-image",
      "/local-video",
      "/local-visual",
    ]);

    const mediaRoutes = routes.filter((route) => route.path.startsWith("/local-"));
    expect(mediaRoutes).toHaveLength(3);
    for (const route of mediaRoutes) {
      const target = requestTarget(route.path);
      for (const method of route.methods) {
        const allowed = await rawRequest(method, target, { Origin: origin });
        expect(allowed.status, `same-origin ${method} ${route.path} should succeed`).toBe(200);
      }
    }

    const allMethods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
    const allowedMethodsByPath = new Map<string, Set<string>>();
    for (const route of routes) {
      const methods = allowedMethodsByPath.get(route.path) ?? new Set<string>();
      for (const method of route.methods) methods.add(method);
      allowedMethodsByPath.set(route.path, methods);
    }

    for (const [routePath, allowedMethods] of allowedMethodsByPath) {
      const disallowed = allMethods.filter((method) => !allowedMethods.has(method));
      expect(disallowed.length).toBeGreaterThan(0);
      for (const method of disallowed) {
        const res = await rawRequest(method, requestTarget(routePath), { Origin: origin });
        expect(res.status, `${method} ${routePath} should return 405`).toBe(405);
      }
    }

    for (const route of routes) {
      const target = requestTarget(route.path);
      const isJson = "maxBytes" in route;
      const jsonHeaders = isJson ? { "Content-Type": "application/json" } : {};
      const jsonBody = isJson ? "{}" : undefined;
      for (const method of route.methods) {
        const foreign = await rawRequest(
          method,
          target,
          { ...jsonHeaders, Origin: "https://evil.example" },
          jsonBody,
        );
        expect(foreign.status, `foreign Origin on ${method} ${route.path}`).toBe(403);
      }
    }

    const strictRoutes = routes.filter((route) => route.policy.origin === "strict");
    expect(strictRoutes.length).toBeGreaterThan(0);
    for (const route of strictRoutes) {
      const isJson = "maxBytes" in route;
      const jsonHeaders = isJson ? { "Content-Type": "application/json" } : {};
      const jsonBody = isJson ? "{}" : undefined;
      for (const method of route.methods) {
        const missingOrigin = await rawRequest(method, route.path, jsonHeaders, jsonBody);
        expect(missingOrigin.status, `missing Origin on ${method} ${route.path}`).toBe(403);

        const wrongScheme = await rawRequest(
          method,
          route.path,
          { ...jsonHeaders, Origin: `https://127.0.0.1:${port}` },
          jsonBody,
        );
        expect(wrongScheme.status, `scheme mismatch on ${method} ${route.path}`).toBe(403);
      }
    }

    const loopbackRoutes = routes.filter((route) => route.policy.locality === "loopback");
    expect(loopbackRoutes.length).toBeGreaterThan(0);
    for (const route of loopbackRoutes) {
      const isJson = "maxBytes" in route;
      const jsonHeaders = isJson ? { "Content-Type": "application/json" } : {};
      const jsonBody = isJson ? "{}" : undefined;
      for (const method of route.methods) {
        for (const [label, extraHeaders] of [
          ["X-Forwarded-For", { Origin: origin, "X-Forwarded-For": "100.64.0.1" }],
          ["Forwarded", { Origin: origin, Forwarded: "for=100.64.0.1" }],
          ["Tailscale-User-Login", { Origin: origin, "Tailscale-User-Login": "qa@example.com" }],
          [
            "non-loopback Host",
            {
              Host: `mac.tail1234.ts.net:${port}`,
              Origin: `http://mac.tail1234.ts.net:${port}`,
            },
          ],
        ] as const) {
          const blocked = await rawRequest(
            method,
            route.path,
            { ...jsonHeaders, ...extraHeaders },
            jsonBody,
          );
          expect(blocked.status, `${label} on ${method} ${route.path}`).toBe(403);
        }
      }
    }

    const jsonRoutes = routes.filter((route) => "maxBytes" in route);
    expect(jsonRoutes.length).toBeGreaterThan(0);
    for (const route of jsonRoutes) {
      for (const method of route.methods) {
        const plain = await rawRequest(
          method,
          route.path,
          { Origin: origin, "Content-Type": "text/plain" },
          "{}",
        );
        expect(plain.status, `text/plain on ${method} ${route.path}`).toBe(415);

        const missingType = await rawRequest(method, route.path, { Origin: origin }, "{}");
        expect(missingType.status, `missing Content-Type on ${method} ${route.path}`).toBe(415);

        const malformed = await rawRequest(
          method,
          route.path,
          { Origin: origin, "Content-Type": "application/json" },
          "{",
        );
        expect(malformed.status, `malformed JSON on ${method} ${route.path}`).toBe(400);

        const oversized = await rawRequest(
          method,
          route.path,
          { Origin: origin, "Content-Type": "application/json" },
          "x".repeat(route.maxBytes + 1),
        );
        expect(oversized.status, `oversized body on ${method} ${route.path}`).toBe(413);
      }
    }

    const unmatched = await rawRequest("GET", "/unregistered-route");
    expect(unmatched).toEqual({ status: 404, body: "next" });
  });

  it("returns 501 on /api/open-local when no local opener is configured and attaches X-Ren-Error-Code headers", async () => {
    const { origin, rawRequest } = await startMatrixServer({ openLocal: null });
    const res = await rawRequest(
      "POST",
      "/api/open-local",
      { Origin: origin, "Content-Type": "application/json" },
      JSON.stringify({ path: "/tmp/example.txt" }),
    );
    expect(res).toEqual({ status: 501, body: "Opening files is only available on macOS" });

    const macosRes = await fetch(`${origin}/api/open-local`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/tmp/example.txt" }),
    });
    expect(macosRes.status).toBe(501);
    expect(macosRes.headers.get("x-ren-error-code")).toBe("edge.open_local.macos_only");
    expect(await macosRes.text()).toBe("Opening files is only available on macOS");

    const badJson = await fetch(`${origin}/api/voice-config`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ engine: "invalid" }),
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({
      error: "Invalid voice settings",
      code: "edge.voice_config_invalid",
    });

    const badToken = await fetch(`${origin}/local-visual?path=/tmp/a.html&token=bad`, {
      headers: { Origin: origin },
    });
    expect(badToken.status).toBe(400);
    expect(badToken.headers.get("x-ren-error-code")).toBe("edge.invalid_token");
  });
});
