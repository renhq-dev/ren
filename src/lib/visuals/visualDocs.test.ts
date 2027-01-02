import { MAX_VISUAL_HTML_BYTES } from "@ren/protocol/ren/visual-policy";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { injectVisualBridge, stripVisualBridge } from "./visualBridge";
import {
  createVisualDocs,
  instantiateVisualDoc,
  isAbsoluteUrl,
  leadingDoctypeEnd,
  metaPolicy,
  prepareVisualDoc,
  VISUAL_DOC_DEADLINE_MS,
} from "./visualDocs";
import { VISUAL_DOC_LIMIT } from "./visualLimits";

const { JSDOM } = (await import("jsdom")) as {
  JSDOM: new (html: string) => { window: typeof globalThis };
};
const DomParserCtor = new JSDOM("").window.DOMParser;

beforeAll(() => {
  vi.stubGlobal("DOMParser", DomParserCtor);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const noAnalysis = () => ({});
const CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'";
const META_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'";
const served = (body: string, token: string) =>
  `<!DOCTYPE html><html><head><title>t</title></head><body>${body}<script id="ren-visual-bridge">(function(){var T="${token}";})();</script></body></html>`;
const tokenIn = (html: string) => /var T="([^"]+)"/.exec(html)?.[1];
const server = (csp: string | null = CSP) =>
  vi.fn(async (url: string, _init: { signal: AbortSignal }) => {
    const u = new URL(url, "http://ren.test");
    return {
      ok: true,
      headers: new Headers(csp ? { "Content-Security-Policy": csp } : {}),
      text: async () =>
        served(`<p>${u.searchParams.get("path") ?? ""}</p>`, u.searchParams.get("token") ?? ""),
    };
  });

describe("visualDocs security & sanitization", () => {
  it("strips sandbox into head meta CSP only after valid HTML5 doctype and rejects unsafe markup/missing tokens", () => {
    expect([
      metaPolicy(CSP),
      metaPolicy(null),
      metaPolicy("sandbox allow-scripts"),
      metaPolicy(`default-src 'none'; x-test "<"`),
    ]).toEqual([META_POLICY, null, null, null]);
    expect(
      prepareVisualDoc(served("<p>hi</p>", "tok"), CSP, "tok")?.html.startsWith(
        `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${META_POLICY}"><html>`,
      ),
    ).toBe(true);
    for (const body of [
      '<a href="#notes">N</a>',
      '<a href="&#35;notes">N</a>',
      '<a href="notes.html">N</a>',
      '<base href="https://x.dev/">',
      '<meta http-equiv="refresh" content="0; url=x">',
      '<noscript><title></noscript><a href="#x">x</a></title>',
      "<a href>x</a>",
      '<a href="\u00a0https://example.com">x</a>',
    ]) {
      expect(prepareVisualDoc(served(body, "tok"), CSP, "tok"), body).toBeNull();
    }
    expect([
      prepareVisualDoc(`\uFEFF${served("", "tok")}`, CSP, "tok"),
      prepareVisualDoc(served("", "tok"), null, "tok"),
      prepareVisualDoc(served("", "tok"), CSP, "other"),
      prepareVisualDoc(served('<p>var T="tok"</p>', "tok"), CSP, "tok"),
    ]).toEqual([null, null, null, null]);
    expect([
      leadingDoctypeEnd("<!-- a --!><!doctype html>"),
      leadingDoctypeEnd("<!doctype svg>"),
      leadingDoctypeEnd("<!-- open <!doctype html>"),
    ]).toEqual([26, -1, -1]);
    expect([
      isAbsoluteUrl(" \t\nhttps://x.dev"),
      isAbsoluteUrl("\u00a0https://x.dev"),
      isAbsoluteUrl("#top"),
    ]).toEqual([true, false, false]);
  });

  it("scans pathological comments in linear time", () => {
    const start = performance.now();
    expect(leadingDoctypeEnd("<!-- x --".repeat(20_000))).toBe(-1);
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe("visualDocs cache & multi-host loading", () => {
  afterEach(() => vi.useRealTimers());

  it("deduplicates concurrent loads, swaps fresh tokens per mount, enforces LRU/deadline, and aborts abandoned fetches", async () => {
    const request = server();
    const docs = createVisualDocs(VISUAL_DOC_LIMIT, request, noAnalysis);
    const [a, b] = await Promise.all([
      docs.load("/v/a.html", "one"),
      docs.load("/v/a.html", "two"),
    ]);
    expect([tokenIn(a ?? ""), tokenIn(b ?? ""), request.mock.calls.length]).toEqual([
      "one",
      "two",
      1,
    ]);
    expect(instantiateVisualDoc({ html: 'a var T="x" b', needle: 'var T="x"' }, "y")).toBe(
      'a var T="y" b',
    );

    vi.useFakeTimers();
    const stall = vi.fn(
      (_u: string, init: { signal: AbortSignal }) =>
        new Promise<never>((_, rej) =>
          init.signal.addEventListener("abort", () => rej(new Error("aborted"))),
        ),
    );
    const d2 = createVisualDocs(VISUAL_DOC_LIMIT, stall, noAnalysis);
    const pending = d2.load("/v/slow.html", "t");
    await vi.advanceTimersByTimeAsync(VISUAL_DOC_DEADLINE_MS);
    expect(await pending).toBeNull();
  });

  it("bounds failed loads in the LRU, retries explicitly and ignores abandoned reads", async () => {
    const request = server();
    const docs = createVisualDocs(2, request, noAnalysis);
    request.mockResolvedValueOnce({ ok: false, headers: new Headers(), text: async () => "" });
    await docs.fetchDoc("/missing.html");
    expect(docs.peek("/missing.html").kind).toBe("failed");
    expect(docs.bytes()).toBeGreaterThan(0);
    expect(await docs.fetchDoc("/missing.html")).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    await docs.fetchDoc("/missing.html", undefined, null, true);
    expect(docs.peek("/missing.html").kind).toBe("hit");
    request.mockRejectedValueOnce(new Error("offline"));
    await docs.fetchDoc("/network.html");
    request.mockResolvedValueOnce({
      ok: true,
      headers: new Headers(),
      text: async () => "invalid",
    });
    await docs.fetchDoc("/invalid.html");
    expect(docs.peek("/network.html").kind).toBe("failed");
    expect(docs.peek("/invalid.html").kind).toBe("failed");
    expect(docs.peek("/missing.html").kind).toBe("miss");

    const controller = new AbortController();
    const pending = docs.fetchDoc("/abort.html", controller.signal);
    controller.abort();
    await pending;
    await Promise.resolve();
    expect(docs.peek("/abort.html").kind).toBe("miss");
  });

  it("reads and caches a maximum-size peer visual across mounts", async () => {
    vi.useFakeTimers();
    const html = "<!doctype html><html><body>Chart</body></html>".padEnd(MAX_VISUAL_HTML_BYTES);
    const readFile = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      return { kind: "text", bytes: new TextEncoder().encode(html) };
    });
    const remote = { hostId: "peer", readFile };
    const docs = createVisualDocs(VISUAL_DOC_LIMIT, undefined, noAnalysis);
    const path = "/shared/chart.html";

    const frame = docs.load(path, "frame", undefined, remote);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(tokenIn((await frame) ?? "")).toBe("frame");
    expect(readFile).toHaveBeenCalledWith(
      "/shared",
      "chart.html",
      undefined,
      MAX_VISUAL_HTML_BYTES,
      20_000,
    );
    expect(docs.peek(path, remote.hostId).kind).toBe("hit");
    const dialog = await docs.load(path, "dialog", undefined, remote);
    expect(tokenIn(dialog ?? "")).toBe("dialog");
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("reads remote visuals via peer readFile without hitting /local-visual and enforces the byte budget", async () => {
    const request = vi.fn(server());
    const readFile = vi.fn(async () => ({
      kind: "text",
      bytes: new TextEncoder().encode("<!DOCTYPE html><html><body><p>GPU</p></body></html>"),
    }));
    const docs = createVisualDocs(VISUAL_DOC_LIMIT, request, noAnalysis);
    const html = await docs.load("/shared/chart.html", "tok-gpu", undefined, {
      hostId: "srv_gpu",
      readFile,
    });
    expect([
      request.mock.calls.length,
      html?.includes("<p>GPU</p>"),
      tokenIn(html ?? ""),
      docs.peek("/shared/chart.html").kind,
    ]).toEqual([0, true, "tok-gpu", "miss"]);
    expect(
      await docs.load("/shared/notes.txt", "tok-bad", undefined, { hostId: "srv_gpu", readFile }),
    ).toBeNull();

    const transientRead = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        kind: "text",
        bytes: new TextEncoder().encode(
          "<!DOCTYPE html><html><body><p>Recovered</p></body></html>",
        ),
      });
    const remoteSource = { hostId: "srv_gpu", readFile: transientRead };
    expect(await docs.load("/shared/flaky.html", "tok-1", undefined, remoteSource)).toBeNull();
    expect(await docs.load("/shared/flaky.html", "tok-2", undefined, remoteSource)).toBeNull();
    expect(transientRead).toHaveBeenCalledTimes(1);
    const recovered = await docs.load(
      "/shared/flaky.html",
      "tok-3",
      undefined,
      remoteSource,
      null,
      true,
    );
    expect(transientRead).toHaveBeenCalledTimes(2);
    expect(recovered?.includes("<p>Recovered</p>")).toBe(true);

    const sized = createVisualDocs(48, server(), noAnalysis, 2000);
    await sized.load("/v/a.html", "t");
    await sized.load("/v/b.html", "t");
    expect(sized.size()).toBe(2);
    sized.clear();
    expect([sized.size(), sized.bytes()]).toEqual([0, 0]);
  });

  it("upgrades legacy server bridges, injects pre-script Black styles after #ren-visual-theme, and sanitizes vars", async () => {
    const raw =
      '<!DOCTYPE html><html><head><!-- <style id="ren-visual-theme"></style> --><style id="ren-visual-theme">:root{--bg:#1a1f26}</style><style>:root{--accent:#ff0000}</style></head><body><script>1</script></body></html>';
    const bridged = injectVisualBridge(raw, "tok-init");
    expect(stripVisualBridge(bridged, "tok-init")).toBe(raw);
    const template = prepareVisualDoc(bridged, CSP, "tok-init");
    expect(template).not.toBeNull();

    const blackVars = {
      "--bg": "#0f1217",
      "--surface": "#151920",
      "--ink": "red;}</style><script>alert(1)</script>",
    };
    const slateHtml = instantiateVisualDoc(template!, "tok-1", null);
    const blackHtml = instantiateVisualDoc(template!, "tok-2", blackVars);
    expect(slateHtml).not.toContain('<style id="ren-visual-surface">');
    expect(blackHtml.startsWith(`<!DOCTYPE html><meta http-equiv="Content-Security-Policy"`)).toBe(
      true,
    );
    const themeIdx = blackHtml.indexOf('<style id="ren-visual-theme">:root{--bg:#1a1f26}</style>');
    const surfaceIdx = blackHtml.indexOf(
      '<style id="ren-visual-surface">:root{--bg:#0f1217;--surface:#151920;}</style>',
    );
    const authorIdx = blackHtml.indexOf("<style>:root{--accent:#ff0000}</style>");
    const scriptIdx = blackHtml.indexOf("<script>1</script>");
    expect(surfaceIdx).toBeGreaterThan(themeIdx);
    expect(authorIdx).toBeGreaterThan(surfaceIdx);
    expect(scriptIdx).toBeGreaterThan(authorIdx);
    expect(blackHtml).not.toContain("alert(1)");

    const legacyBridge = (token: string) =>
      `<style id="ren-visual-fit">html,body{max-width:none!important}</style><script id="ren-visual-bridge">(function(){var T="${token}",CAP=4000;})();</script>`;
    const rawWithAuthorSurfaceRef = raw.replace(
      "<script>1</script>",
      '<script>window.addEventListener("message",function(e){if(e.data==="ren-visual:surface")redraw();});</script>',
    );
    const request = vi.fn(async (url: string, _init: { signal: AbortSignal }) => {
      const token = new URL(url, "http://ren.test").searchParams.get("token") ?? "";
      return {
        ok: true,
        headers: new Headers({ "Content-Security-Policy": CSP }),
        text: async () =>
          rawWithAuthorSurfaceRef.replace("</body>", `${legacyBridge(token)}</body>`),
      };
    });
    const docs = createVisualDocs(VISUAL_DOC_LIMIT, request, noAnalysis);
    const loadedBlack = await docs.load("/v/theme.html", "t-black", undefined, null, {
      "--bg": "#0f1217",
    });
    const cachedSlate = docs.cached("/v/theme.html", "t-slate", null, null);
    expect(request).toHaveBeenCalledTimes(1);
    expect(loadedBlack).toContain('<style id="ren-visual-surface">:root{--bg:#0f1217;}</style>');
    expect(loadedBlack).toContain('e.data.type!=="ren-visual:surface"');
    expect(cachedSlate).not.toContain('<style id="ren-visual-surface">');

    const manyComments = `<!DOCTYPE html><html><head>${'<!-- <style id="ren-visual-theme"></style> -->'.repeat(2048)}<style id="ren-visual-theme">:root{--bg:#1a1f26}</style></head><body><script>1</script></body></html>`;
    const start = performance.now();
    const commentedTemplate = prepareVisualDoc(
      injectVisualBridge(manyComments, "tok-many"),
      CSP,
      "tok-many",
    );
    expect(performance.now() - start).toBeLessThan(250);
    expect(commentedTemplate).not.toBeNull();
    expect(instantiateVisualDoc(commentedTemplate!, "tok-many-2", { "--bg": "#0f1217" })).toContain(
      '<style id="ren-visual-surface">:root{--bg:#0f1217;}</style>',
    );

    const analyze = vi.fn((_html: string, _token: string, stripped?: string | null) => ({
      stripped,
    }));
    const currentBridgeServer = vi.fn(async (url: string, _init: { signal: AbortSignal }) => {
      const token = new URL(url, "http://ren.test").searchParams.get("token") ?? "";
      return {
        ok: true,
        headers: new Headers({ "Content-Security-Policy": CSP }),
        text: async () => injectVisualBridge(raw, token),
      };
    });
    const currentDocs = createVisualDocs(VISUAL_DOC_LIMIT, currentBridgeServer, analyze);
    const entry = await currentDocs.fetchDoc("/v/current.html");
    expect(entry?.stripped).toBe(raw);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(analyze.mock.calls[0]?.[2]).toBe(raw);
  });

  it("proves themeStyleEnd in one parse and rejects forged surface-probe and base breakouts", () => {
    const parseSpy = vi.spyOn(DomParserCtor.prototype, "parseFromString");
    try {
      const themed = injectVisualBridge(
        '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1a1f26}</style></head><body><p>ok</p></body></html>',
        "tok-once",
      );
      const template = prepareVisualDoc(themed, CSP, "tok-once");
      expect(template?.themeStyleEnd).toBeGreaterThan(0);
      expect(parseSpy).toHaveBeenCalledTimes(1);

      const breakout = injectVisualBridge(
        '<!DOCTYPE html><html><head><style id="ren-visual-theme"></style><style id="ren-visual-surface"></style></head><body><div a="<style id=\'ren-visual-theme\'></style>"><base href="https://evil.test/"></div></body></html>',
        "tok-breakout",
      );
      expect(prepareVisualDoc(breakout, CSP, "tok-breakout")).toBeNull();

      const colliding = injectVisualBridge(
        '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1a1f26}</style></head><body><p>ren-visual-surface-probe</p></body></html>',
        "tok-collide",
      );
      const collidedTemplate = prepareVisualDoc(colliding, CSP, "tok-collide");
      expect(collidedTemplate?.themeStyleEnd).toBeGreaterThan(0);
      expect(
        instantiateVisualDoc(collidedTemplate!, "tok-collide-2", { "--bg": "#0f1217" }),
      ).toContain('<style id="ren-visual-surface">:root{--bg:#0f1217;}</style>');
    } finally {
      parseSpy.mockRestore();
    }
  });
});
