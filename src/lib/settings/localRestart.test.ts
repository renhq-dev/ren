import { describe, expect, it, vi } from "vitest";
import { EDGE_ROUTES } from "../platform/edgeContract";
import { requestLocalServiceRestart, restartLocalService } from "./localRestart";

describe("requestLocalServiceRestart", () => {
  it("posts to the local restart endpoint and returns restarted on success", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 202 }));
    expect(await requestLocalServiceRestart(fetcher)).toBe("restarted");
    expect(fetcher).toHaveBeenCalledWith(EDGE_ROUTES.localRestart.path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });
  });

  it("treats 404, 405, and 501 responses as unsupported", async () => {
    for (const status of [404, 405, 501]) {
      const result = await requestLocalServiceRestart(async () => new Response("", { status }));
      expect(result).toBe("unsupported");
    }
  });

  it("throws the trimmed JSON error message or falls back to HTTP status", async () => {
    await expect(
      requestLocalServiceRestart(
        async () => new Response(JSON.stringify({ error: "  Restart blocked  " }), { status: 403 }),
      ),
    ).rejects.toThrow("Restart blocked");

    await expect(
      requestLocalServiceRestart(async () => new Response("Internal error", { status: 500 })),
    ).rejects.toThrow("HTTP 500");
  });
});

describe("restartLocalService", () => {
  it("falls back to daemon restart when the HTTP restart route is unsupported", async () => {
    const calls: string[] = [];
    const store = {
      restart: vi.fn(async (run?: () => Promise<void>) => {
        if (run) {
          calls.push("http");
          await run();
          return true;
        }
        calls.push("daemon");
        return true;
      }),
    };

    expect(await restartLocalService(store, async () => new Response("", { status: 501 }))).toBe(
      true,
    );
    expect(calls).toEqual(["http", "daemon"]);
  });

  it("does not fall back when the HTTP restart succeeds or fails with another status", async () => {
    const okStore = {
      restart: vi.fn(async (run?: () => Promise<void>) => {
        if (run) await run();
        return true;
      }),
    };
    expect(
      await restartLocalService(okStore, async () => new Response("{}", { status: 202 })),
    ).toBe(true);
    expect(okStore.restart).toHaveBeenCalledTimes(1);

    const errStore = {
      restart: vi.fn(async (run?: () => Promise<void>) => {
        if (!run) return true;
        try {
          await run();
          return true;
        } catch {
          return false;
        }
      }),
    };
    expect(
      await restartLocalService(errStore, async () => new Response("{}", { status: 403 })),
    ).toBe(false);
    expect(errStore.restart).toHaveBeenCalledTimes(1);
  });
});
