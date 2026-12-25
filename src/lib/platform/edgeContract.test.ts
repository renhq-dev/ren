import { describe, expect, it, vi } from "vitest";
import { callEdgeRoute, fetchLocalVisual, requestEdgeRoute } from "./edgeClient";
import {
  buildEdgeRouteUrl,
  EDGE_ROUTES,
  EDGE_WS_ROUTES,
  isEdgeRoutePathname,
  isLocalImageQueryUrl,
  isLocalImageUrl,
  isLocalVideoUrl,
  LOCAL_MEDIA_PATHNAMES,
  localImageUrl,
  localVideoUrl,
  localVisualUrl,
  parseDaemonInfo,
  parseLocalVideoQueryPath,
  parseOpenLocalRequest,
} from "./edgeContract";

describe("edgeContract", () => {
  it("builds route URLs with optional base URL and release-check force flag", () => {
    expect(buildEdgeRouteUrl("daemon")).toBe("/api/daemon");
    expect(buildEdgeRouteUrl("daemon", { baseUrl: "https://mac.local:5173/" })).toBe(
      "https://mac.local:5173/api/daemon",
    );
    expect(buildEdgeRouteUrl("releaseCheck")).toBe("/api/release-check");
    expect(buildEdgeRouteUrl("releaseCheck", { query: { force: false } })).toBe(
      "/api/release-check",
    );
    expect(buildEdgeRouteUrl("releaseCheck", { query: { force: true } })).toBe(
      "/api/release-check?force=1",
    );
    expect(EDGE_WS_ROUTES.voiceLive.path).toBe("/api/voice-live");
  });

  it("parses daemon info and open-local requests strictly", () => {
    expect(parseDaemonInfo({ address: " 127.0.0.1:6768 ", serverMode: "service" })).toEqual({
      address: "127.0.0.1:6768",
      serverMode: "service",
    });
    expect(parseDaemonInfo({ address: "127.0.0.1:6768", serverMode: "unknown" })).toEqual({
      address: "127.0.0.1:6768",
    });
    expect(parseDaemonInfo({ address: "   " })).toBeNull();
    expect(parseDaemonInfo({ address: "" })).toBeNull();
    expect(parseDaemonInfo({ address: 6768 })).toBeNull();
    expect(parseDaemonInfo(null)).toBeNull();

    expect(parseOpenLocalRequest({ path: "/Users/me/file.md", reveal: true })).toEqual({
      path: "/Users/me/file.md",
      reveal: true,
    });
    expect(parseOpenLocalRequest({ path: "/Users/me/file.md" })).toEqual({
      path: "/Users/me/file.md",
      reveal: false,
    });
    expect(parseOpenLocalRequest({ path: "", reveal: true })).toBeNull();
    expect(parseOpenLocalRequest("bad")).toBeNull();
  });

  it("builds and inspects local media URLs and edge route pathnames", () => {
    expect(localImageUrl("/tmp/shot 1.png")).toBe("/local-image?path=%2Ftmp%2Fshot%201.png");
    expect(localVideoUrl("/tmp/clip.mp4")).toBe("/local-video?path=%2Ftmp%2Fclip.mp4");
    expect(localVisualUrl("/tmp/chart.html", "tok-123")).toBe(
      "/local-visual?path=%2Ftmp%2Fchart.html&token=tok-123",
    );
    expect(isLocalImageQueryUrl("/local-image?path=%2Ftmp%2Fa.png")).toBe(true);
    expect(isLocalImageQueryUrl("/local-images/a.png")).toBe(false);
    expect(parseLocalVideoQueryPath("/local-video?path=%2Ftmp%2Fclip%201.mp4")).toBe(
      "/tmp/clip 1.mp4",
    );
    expect(parseLocalVideoQueryPath("/local-video?path=%E0%A4%A")).toBe("%E0%A4%A");
    expect(parseLocalVideoQueryPath("https://example.com/clip.mp4")).toBeNull();
    expect(LOCAL_MEDIA_PATHNAMES.has(EDGE_ROUTES.localImage.path)).toBe(true);
    expect(LOCAL_MEDIA_PATHNAMES.has(EDGE_ROUTES.localVideo.path)).toBe(true);
    expect(LOCAL_MEDIA_PATHNAMES.has(EDGE_ROUTES.localVisual.path)).toBe(false);

    expect(isEdgeRoutePathname("/local-image")).toBe(true);
    expect(isEdgeRoutePathname("/LOCAL-VISUAL")).toBe(true);
    expect(isEdgeRoutePathname("/api/daemon")).toBe(true);
    expect(isEdgeRoutePathname("/API/open-local")).toBe(true);
    expect(isEdgeRoutePathname("/local-images/logo.png")).toBe(false);
    expect(isEdgeRoutePathname("/local-image.png")).toBe(false);
    expect(isEdgeRoutePathname("/api")).toBe(false);

    expect(isLocalImageUrl("/local-image?path=%2Ftmp%2Fa.png")).toBe(true);
    expect(isLocalVideoUrl("/local-video?path=%2Ftmp%2Fa.mp4")).toBe(true);
    expect(
      isLocalVideoUrl("https://evil.example/local-video?path=%2Ftmp%2Fa.mp4", "https://ren.local"),
    ).toBe(false);
  });
});

describe("edgeClient", () => {
  it("dispatches typed JSON routes and distinguishes ok, http, invalid, and network results", async () => {
    const fetcher = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const ok = await callEdgeRoute("openLocal", {
      body: { path: "/tmp/a.md", reveal: true },
      fetcher,
      parse: () => ({ ok: true as const }),
    });
    expect(ok).toEqual({ ok: true, status: 200, data: { ok: true } });
    expect(fetcher).toHaveBeenCalledWith("/api/open-local", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/tmp/a.md", reveal: true }),
    });

    const httpJson = await callEdgeRoute("voiceConfigGet", {
      cache: "no-store",
      acceptJson: true,
      fetcher: async () => new Response(JSON.stringify({ error: "  Bad key  " }), { status: 400 }),
      parse: () => null,
    });
    expect(httpJson).toEqual({
      ok: false,
      kind: "http",
      status: 400,
      errorMessage: "Bad key",
      text: JSON.stringify({ error: "  Bad key  " }),
      body: { error: "  Bad key  " },
    });

    const httpText = await callEdgeRoute("openLocal", {
      body: { path: "/etc/passwd", reveal: false },
      fetcher: async () => new Response("Forbidden", { status: 403 }),
      parse: () => ({ ok: true as const }),
    });
    expect(httpText).toEqual({
      ok: false,
      kind: "http",
      status: 403,
      errorMessage: null,
      text: "Forbidden",
      body: null,
    });

    const invalid = await callEdgeRoute("daemon", {
      fetcher: async () => new Response("<html>not json</html>", { status: 200 }),
      parse: parseDaemonInfo,
    });
    expect(invalid).toEqual({ ok: false, kind: "invalid", status: 200, body: null });

    const network = await callEdgeRoute("daemon", {
      fetcher: async () => {
        throw new TypeError("offline");
      },
      parse: parseDaemonInfo,
    });
    expect(network.ok).toBe(false);
    expect(network.ok ? null : network.kind).toBe("network");
  });

  it("omits method on GET requests, forwards optional priority only when set, and routes local visuals through fetchLocalVisual", async () => {
    const fetcher = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }),
    );
    await requestEdgeRoute("daemon", { cache: "no-store", fetcher });
    expect(fetcher).toHaveBeenCalledWith("/api/daemon", { cache: "no-store" });
    expect("priority" in (fetcher.mock.calls[0]?.[1] ?? {})).toBe(false);

    await requestEdgeRoute("bundleManifest", { cache: "no-store", priority: "low", fetcher });
    expect(fetcher).toHaveBeenLastCalledWith("/api/bundle-manifest", {
      cache: "no-store",
      priority: "low",
    });

    const callFetcher = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ latestVersion: null, checkedAt: null }), { status: 200 }),
    );
    const callResult = await callEdgeRoute("releaseCheck", {
      cache: "no-store",
      acceptJson: true,
      priority: "low",
      fetcher: callFetcher,
      parse: () => ({ latestVersion: null, checkedAt: null }),
    });
    expect(callResult).toEqual({
      ok: true,
      status: 200,
      data: { latestVersion: null, checkedAt: null },
    });
    expect(callFetcher).toHaveBeenCalledWith("/api/release-check", {
      cache: "no-store",
      priority: "low",
      headers: { Accept: "application/json" },
    });

    const controller = new AbortController();
    await fetchLocalVisual("/tmp/v.html", "tok-1", { signal: controller.signal, fetcher });
    expect(fetcher).toHaveBeenLastCalledWith("/local-visual?path=%2Ftmp%2Fv.html&token=tok-1", {
      signal: controller.signal,
    });
  });

  it("rejects missing required bodies, union route mismatches, and mismatched response parsers at compile time", () => {
    const checkTypes = (
      readRoute: "daemon" | "releaseCheck",
      writeRoute: "daemon" | "openLocal",
    ) => {
      // @ts-expect-error openLocal requires options with a typed body
      void requestEdgeRoute("openLocal");
      // @ts-expect-error openLocal requires body inside options
      void requestEdgeRoute("openLocal", {});
      // @ts-expect-error releaseCheck parser must return ReleaseCheck | null, not DaemonInfoResponse
      void callEdgeRoute("releaseCheck", { parse: parseDaemonInfo });
      // @ts-expect-error openLocal requires body in callEdgeRoute
      void callEdgeRoute("openLocal", { parse: () => ({ ok: true as const }) });
      // @ts-expect-error union route keys cannot bypass per-route response parser typing
      void callEdgeRoute(readRoute, { parse: parseDaemonInfo });
      // @ts-expect-error union route keys cannot bypass required body typing
      void requestEdgeRoute(writeRoute, { body: undefined });
    };
    expect(typeof checkTypes).toBe("function");
  });
});
