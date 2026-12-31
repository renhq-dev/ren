import { flush as flushSolid, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EDGE_ROUTES } from "../platform/edgeContract";
import {
  createReachProbe,
  createServerMode,
  describeUnreachable,
  loadServerMode,
  probeServerMode,
  probeUnreachable,
  REACH_PROBE_MS,
  type Unreachable,
} from "./reachability";

const reply =
  (body: string, status = 200) =>
  async () =>
    new Response(body, { status });

describe("probeUnreachable", () => {
  it("blames the daemon only when ren's own server reports the address it proxies to", async () => {
    const fetcher = vi.fn(reply(JSON.stringify({ address: "127.0.0.1:6768" })));
    expect(await probeUnreachable(fetcher)).toEqual({ kind: "daemon", address: "127.0.0.1:6768" });
    expect(fetcher).toHaveBeenCalledWith(EDGE_ROUTES.daemon.path, { cache: "no-store" });
  });

  it("blames ren's server when it can't be reached or something else answers", async () => {
    const offline = async (): Promise<Response> => {
      throw new TypeError("Failed to fetch");
    };
    expect(await probeUnreachable(offline)).toEqual({ kind: "server" });
    expect(await probeUnreachable(reply("<!doctype html><div id='root'></div>"))).toEqual({
      kind: "server",
    });
    expect(await probeUnreachable(reply("Bad gateway", 502))).toEqual({ kind: "server" });
    expect(await probeUnreachable(reply(JSON.stringify({ address: " " })))).toEqual({
      kind: "server",
    });
  });
});

describe("probeServerMode", () => {
  it("reads how ren's web server runs from the same route, and keeps the daemon address beside it", async () => {
    const body = JSON.stringify({ address: "127.0.0.1:6768", serverMode: "service" });
    expect(await probeServerMode(reply(body))).toBe("service");
    expect(await probeUnreachable(reply(body))).toEqual({
      kind: "daemon",
      address: "127.0.0.1:6768",
    });
    expect(
      await probeServerMode(
        reply(JSON.stringify({ address: "127.0.0.1:6768", serverMode: "dev" })),
      ),
    ).toBe("dev");
  });

  it("answers null for a missing mode, an unknown value, or no server at all", async () => {
    expect(await probeServerMode(reply(JSON.stringify({ address: "127.0.0.1:6768" })))).toBeNull();
    expect(
      await probeServerMode(
        reply(JSON.stringify({ address: "127.0.0.1:6768", serverMode: "cloud" })),
      ),
    ).toBeNull();
    expect(await probeServerMode(reply("Bad gateway", 502))).toBeNull();
    expect(
      await probeServerMode(async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).toBeNull();
  });

  it("shares one request while it is in flight and asks again once it settles", async () => {
    let answer!: (mode: "terminal") => void;
    const pending = vi.fn(() => new Promise<"terminal">((resolve) => (answer = resolve)));
    const first = loadServerMode(pending);
    const second = loadServerMode(pending);
    expect(pending).toHaveBeenCalledTimes(1);
    answer("terminal");
    expect(await Promise.all([first, second])).toEqual(["terminal", "terminal"]);
    const next = vi.fn(async () => "service" as const);
    expect(await loadServerMode(next)).toBe("service");
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("createServerMode", () => {
  it("rereads the mode on every open and reconnect, starting from and keeping the last known one", async () => {
    await loadServerMode(async () => "terminal");
    const answers: Array<"service" | "terminal" | null> = ["terminal", "service", null];
    const load = vi.fn(async () => answers.shift() ?? null);
    const [connected, setConnected] = createSignal(true);
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    const opened = createRoot((dispose) => ({ mode: createServerMode(connected, load), dispose }));
    flushSolid();
    expect(opened.mode()).toBe("terminal");
    await flush();
    expect(load).toHaveBeenCalledTimes(1);

    setConnected(false);
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    setConnected(true);
    await flush();
    expect([load.mock.calls.length, opened.mode()]).toEqual([2, "service"]);

    setConnected(false);
    flushSolid();
    setConnected(true);
    await flush();
    expect([load.mock.calls.length, opened.mode()]).toEqual([3, "service"]);
    opened.dispose();

    await loadServerMode(async () => "service");
    const reopened = createRoot((dispose) => ({
      mode: createServerMode(connected, async () => "terminal"),
      dispose,
    }));
    flushSolid();
    expect(reopened.mode()).toBe("service");
    await flush();
    expect(reopened.mode()).toBe("terminal");
    reopened.dispose();
  });
});

describe("describeUnreachable", () => {
  it("names ren, its address, and the copyable start command in both dev and prod unless it is on 6767", () => {
    expect(describeUnreachable({ kind: "daemon", address: "[::1]:6790" }, true)).toEqual({
      title: "Couldn't reach ren at [::1]:6790",
      command: "pnpm run up",
      hint: "Check that ren is running on the primary host, then retry.",
    });
    expect(describeUnreachable({ kind: "daemon", address: "127.0.0.1:6767" }, true)).toEqual({
      title: "Couldn't reach ren at 127.0.0.1:6767",
      command: null,
      hint: "Start ren on the primary host and try again.",
    });
    expect(describeUnreachable({ kind: "daemon", address: "127.0.0.1:6768" }, false)).toEqual({
      title: "Couldn't reach ren at 127.0.0.1:6768",
      command: "ren restart",
      hint: "Check that ren is running on the primary host, then retry.",
    });
    expect(describeUnreachable({ kind: "daemon", address: "127.0.0.1:6767" }, false)).toEqual({
      title: "Couldn't reach ren at 127.0.0.1:6767",
      command: null,
      hint: "Start ren on the primary host and try again.",
    });
    expect(describeUnreachable({ kind: "server" }, true)).toEqual({
      title: "Couldn't reach ren",
      command: null,
      hint: null,
    });
    expect(describeUnreachable(null, false)).toEqual({
      title: "Couldn't reach ren",
      command: null,
      hint: null,
    });
  });
});

describe("createReachProbe", () => {
  afterEach(() => vi.useRealTimers());

  it("probes as soon as the connection fails, again every few seconds while it stays down, and stops once it recovers", async () => {
    vi.useFakeTimers();
    const answers: Unreachable[] = [
      { kind: "daemon", address: "127.0.0.1:6768" },
      { kind: "server" },
    ];
    const probe = vi.fn(async () => answers.shift() ?? { kind: "server" as const });
    const [failing, setFailing] = createSignal(false);
    const { result, dispose } = createRoot((dispose) => ({
      result: createReachProbe(failing, probe),
      dispose,
    }));
    flushSolid();

    expect(probe).not.toHaveBeenCalled();
    setFailing(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(result()).toEqual({ kind: "daemon", address: "127.0.0.1:6768" });

    await vi.advanceTimersByTimeAsync(REACH_PROBE_MS - 1);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(result()).toEqual({ kind: "server" });

    setFailing(false);
    await vi.advanceTimersByTimeAsync(REACH_PROBE_MS * 3);
    expect(probe).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("drops a reply that lands after the connection recovered", async () => {
    let settle: (value: Unreachable) => void = () => {};
    const probe = vi.fn(() => new Promise<Unreachable>((resolve) => (settle = resolve)));
    const [failing, setFailing] = createSignal(true);
    const { result, dispose } = createRoot((dispose) => ({
      result: createReachProbe(failing, probe),
      dispose,
    }));
    await Promise.resolve();
    setFailing(false);
    flushSolid();
    settle({ kind: "server" });
    await Promise.resolve();
    expect(result()).toBeNull();
    dispose();
  });
});
