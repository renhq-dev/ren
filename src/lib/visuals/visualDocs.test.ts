import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createVisualDocs,
  instantiateVisualDoc,
  isAbsoluteUrl,
  leadingDoctypeEnd,
  metaPolicy,
  prepareVisualDoc,
  VISUAL_DOC_DEADLINE_MS,
  VISUAL_DOC_LIMIT,
} from "./visualDocs";

const { JSDOM } = (await import("jsdom")) as {
  JSDOM: new (html: string) => { window: typeof globalThis };
};
vi.stubGlobal("DOMParser", new JSDOM("").window.DOMParser);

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
    expect(leadingDoctypeEnd(`${"<!-- x --".repeat(20_000)}`)).toBe(-1);
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe("visualDocs cache & multi-host loading", () => {
  afterEach(() => vi.useRealTimers());

  it("deduplicates concurrent loads, swaps fresh tokens per mount, enforces LRU/deadline, and aborts abandoned fetches", async () => {
    const request = server();
    const docs = createVisualDocs(VISUAL_DOC_LIMIT, request);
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
    const d2 = createVisualDocs(VISUAL_DOC_LIMIT, stall);
    const pending = d2.load("/v/slow.html", "t");
    await vi.advanceTimersByTimeAsync(VISUAL_DOC_DEADLINE_MS);
    expect(await pending).toBeNull();
  });

  it("reads remote visuals via peer readFile without hitting /local-visual and enforces byte budget/trim", async () => {
    const request = vi.fn(server());
    const readFile = vi.fn(async () => ({
      kind: "text",
      bytes: new TextEncoder().encode("<!DOCTYPE html><html><body><p>GPU</p></body></html>"),
    }));
    const docs = createVisualDocs(VISUAL_DOC_LIMIT, request);
    const html = await docs.load("/shared/chart.html", "tok-gpu", undefined, {
      hostId: "srv_gpu",
      readFile,
    });
    expect([
      request.mock.calls.length,
      html?.includes("<p>GPU</p>"),
      tokenIn(html ?? ""),
      docs.peek("/shared/chart.html"),
    ]).toEqual([0, true, "tok-gpu", null]);
    expect(
      await docs.load("/shared/notes.txt", "tok-bad", undefined, { hostId: "srv_gpu", readFile }),
    ).toBeNull();

    const sized = createVisualDocs(48, server(), undefined, 2000);
    await sized.load("/v/a.html", "t");
    await sized.load("/v/b.html", "t");
    expect(sized.trim(0)).toBe(2);
    expect([sized.size(), sized.bytes()]).toEqual([0, 0]);
  });
});
