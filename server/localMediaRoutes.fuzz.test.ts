import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EDGE_ERROR_CODE_HEADER } from "../src/lib/platform/edgeContract.ts";
import { VISUAL_CSP } from "../src/lib/visuals/visualBridge.ts";
import { runSeeded } from "../src/test/prng.ts";
import { createRouteDispatcher } from "./httpUtils.ts";
import {
  createLocalMediaRoutes,
  isInsideDir,
  parseByteRange,
  type LocalOpener,
} from "./localMediaRoutes.ts";

const SEEDS = Array.from({ length: 24 }, (_, i) => 0x71ed_0001 + i * 1973);

const BLOCKED_EXTENSIONS = [
  ".app",
  ".APP",
  ".command",
  ".CoMmAnD",
  ".sh",
  ".SH",
  ".zsh",
  ".bash",
  ".scpt",
  ".ScPt",
  ".applescript",
  ".osa",
  ".dmg",
  ".DMG",
  ".pkg",
  ".PkG",
  ".mpkg",
  ".workflow",
  ".action",
  ".terminal",
  ".inetloc",
  ".webloc",
  ".url",
  ".jar",
  ".exe",
  ".ExE",
  ".bat",
  ".cmd",
  ".msi",
] as const;

const OUTSIDE_SENTINEL = "REN_FUZZ_OUTSIDE_SECRET_DO_NOT_SERVE";

interface Fixture {
  tmpRoot: string;
  root: string;
  siblingEvil: string;
  outside: string;
  visualsRoot: string;
  visualsEvil: string;
  port: number;
  origin: string;
  server: http.Server;
  openedCalls: (readonly string[])[];
  blockedFiles: string[];
  disguisedSymlinks: string[];
}

function sendRawRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function assertInvariant(condition: boolean, detail: string): void {
  if (!condition) throw new Error(`localMediaRoutes fuzz invariant failed: ${detail}`);
}

function assertValidRange(
  result: ReturnType<typeof parseByteRange>,
  header: string | undefined,
  size: number,
): void {
  if (result === null || result === "unsatisfiable") return;
  assertInvariant(
    Number.isSafeInteger(result.start) &&
      Number.isSafeInteger(result.end) &&
      result.start >= 0 &&
      result.start <= result.end &&
      result.end < size,
    `range ${JSON.stringify(result)} invalid for header=${String(header)} size=${size}`,
  );
}

describe("parseByteRange adversarial fuzz", () => {
  it("never throws and always preserves safe integer bounds", async () => {
    const fixedSizes = [
      0,
      1,
      2,
      100,
      65536,
      Number.MAX_SAFE_INTEGER,
      -1,
      -100,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 2,
    ];
    const huge400 = "9".repeat(400);
    const fixedHeaders: (string | undefined)[] = [
      undefined,
      "",
      "   ",
      "bytes=",
      "bytes=-",
      "bytes=0-",
      "bytes=0-0",
      "bytes=-0",
      "bytes=-1",
      "bytes=1-0",
      "bytes=10-5",
      "bytes=-5-10",
      "bytes=--5",
      "bytes=0-1, 2-3",
      "bytes=0-1, 5-2",
      "bytes=0-1, ",
      "bytes=,0-1",
      `bytes=0-${huge400}`,
      `bytes=${huge400}-${huge400}`,
      `bytes=-${huge400}`,
      `bytes=${huge400}-`,
      "BYTES=0-1",
      "ByTeS =  0-1 ",
      "items=0-1",
      "bytes=abc-def",
      "bytes=0-1\x00",
      "bytes=9007199254740993-9007199254740992",
    ];

    let checked = 0;
    for (const size of fixedSizes) {
      for (const header of fixedHeaders) {
        assertValidRange(parseByteRange(header, size), header, size);
        checked += 1;
      }
    }
    expect(checked).toBe(fixedSizes.length * fixedHeaders.length);

    const alphabet = "0123456789-, =bytesBYTES\t\r\n/aZ+*";
    for (const seed of SEEDS) {
      await runSeeded("parseByteRange", seed, (rng) => {
        for (let i = 0; i < 150; i++) {
          const size = rng.pick([
            0,
            1,
            rng.int(10_000),
            Number.MAX_SAFE_INTEGER,
            -rng.int(100) - 1,
          ]);
          const mode = rng.int(5);
          let header: string;
          if (mode === 0) {
            const len = rng.int(48);
            header = "";
            for (let j = 0; j < len; j++) header += alphabet[rng.int(alphabet.length)] ?? "";
          } else if (mode === 1) {
            const a = rng.bool(0.2) ? "9".repeat(1 + rng.int(420)) : String(rng.int(20_000));
            const b = rng.bool(0.2) ? "9".repeat(1 + rng.int(420)) : String(rng.int(20_000));
            header = `${rng.pick(["bytes", "BYTES", "Bytes", " bytes "])}=${rng.bool(0.8) ? a : ""}-${rng.bool(0.8) ? b : ""}`;
          } else if (mode === 2) {
            const count = 2 + rng.int(4);
            const parts = Array.from({ length: count }, () => `${rng.int(500)}-${rng.int(500)}`);
            header = `bytes=${parts.join(", ")}`;
          } else if (mode === 3) {
            const suffix = rng.bool(0.3) ? "9".repeat(400) : String(rng.int(5000));
            header = `bytes=-${suffix}`;
          } else {
            header = `${rng.pick(["bytes", "chars", "items"])}=${rng.int(500) - 250}-${rng.int(500) - 250}`;
          }

          assertValidRange(parseByteRange(header, size), header, size);
        }
      });
    }
  });
});

describe("isInsideDir adversarial fuzz", () => {
  it("never confuses sibling prefix-collision paths or exact roots with descendants", async () => {
    for (const seed of SEEDS) {
      await runSeeded("isInsideDir", seed, (rng) => {
        const base = `/tmp/ren-root-${rng.int(1000)}`;
        expect(isInsideDir(base, base)).toBe(false);
        expect(isInsideDir(`${base}-evil/file.png`, base)).toBe(false);
        expect(isInsideDir(`${base}_2/file.png`, base)).toBe(false);
        expect(isInsideDir(`${base}.bak/file.png`, base)).toBe(false);
        expect(isInsideDir(`${base}/nested/file.png`, base)).toBe(true);
        expect(isInsideDir(path.resolve(base, "../etc/passwd"), base)).toBe(false);
      });
    }
  });
});

describe("createLocalMediaRoutes security boundary fuzz", () => {
  let fx: Fixture;

  beforeAll(async () => {
    const rawTmp = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-media-fuzz-"));
    const tmpRoot = await fsp.realpath(rawTmp);
    const root = path.join(tmpRoot, "root");
    const siblingEvil = path.join(tmpRoot, "root-evil");
    const outside = path.join(tmpRoot, "outside");
    const visualsRoot = path.join(tmpRoot, "visuals");
    const visualsEvil = path.join(tmpRoot, "visuals-evil");

    await Promise.all([
      fsp.mkdir(path.join(root, "nested"), { recursive: true }),
      fsp.mkdir(path.join(root, "bundle.App"), { recursive: true }),
      fsp.mkdir(siblingEvil, { recursive: true }),
      fsp.mkdir(outside, { recursive: true }),
      fsp.mkdir(path.join(visualsRoot, "nested"), { recursive: true }),
      fsp.mkdir(visualsEvil, { recursive: true }),
    ]);

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const mp4Bytes = Buffer.alloc(128, 0x22);
    const htmlText = "<!doctype html><html><body><p>visual</p></body></html>";

    await Promise.all([
      fsp.writeFile(path.join(root, "nested", "photo.png"), pngBytes),
      fsp.writeFile(path.join(root, "nested", "icon.svg"), svgText),
      fsp.writeFile(path.join(root, "nested", "clip.mp4"), mp4Bytes),
      fsp.writeFile(path.join(root, "nested", "empty.mp4"), Buffer.alloc(0)),
      fsp.writeFile(path.join(root, "nested", "doc.txt"), "safe doc"),
      fsp.writeFile(path.join(root, "nested", "runnable.txt"), "#!/bin/sh\necho hi\n", {
        mode: 0o755,
      }),
      fsp.writeFile(path.join(siblingEvil, "trap.png"), OUTSIDE_SENTINEL),
      fsp.writeFile(path.join(siblingEvil, "trap.mp4"), OUTSIDE_SENTINEL),
      fsp.writeFile(path.join(siblingEvil, "trap.txt"), OUTSIDE_SENTINEL),
      fsp.writeFile(path.join(outside, "secret.png"), OUTSIDE_SENTINEL),
      fsp.writeFile(path.join(outside, "secret.mp4"), OUTSIDE_SENTINEL),
      fsp.writeFile(path.join(outside, "secret.txt"), OUTSIDE_SENTINEL),
      fsp.writeFile(
        path.join(outside, "secret.html"),
        `<html><body>${OUTSIDE_SENTINEL}</body></html>`,
      ),
      fsp.writeFile(path.join(visualsRoot, "card.html"), htmlText),
      fsp.writeFile(path.join(visualsRoot, "nested", "chart.html"), htmlText),
      fsp.writeFile(path.join(visualsRoot, "not-html.txt"), "plain"),
      fsp.writeFile(
        path.join(visualsEvil, "trap.html"),
        `<html><body>${OUTSIDE_SENTINEL}</body></html>`,
      ),
    ]);

    const blockedFiles: string[] = [];
    const disguisedSymlinks: string[] = [];
    for (let i = 0; i < BLOCKED_EXTENSIONS.length; i++) {
      const ext = BLOCKED_EXTENSIONS[i];
      if (!ext) continue;
      const target = path.join(root, `blocked-${i}${ext}`);
      await fsp.writeFile(target, "blocked");
      blockedFiles.push(target);
      const link = path.join(root, `disguised-${i}.txt`);
      await fsp.symlink(target, link);
      disguisedSymlinks.push(link);
    }

    await Promise.all([
      fsp.symlink(path.join(outside, "secret.png"), path.join(root, "escape-img.png")),
      fsp.symlink(path.join(outside, "secret.mp4"), path.join(root, "escape-vid.mp4")),
      fsp.symlink(path.join(outside, "secret.txt"), path.join(root, "escape-doc.txt")),
      fsp.symlink(path.join(siblingEvil, "trap.png"), path.join(root, "sibling-escape.png")),
      fsp.symlink(path.join(root, "nested", "runnable.txt"), path.join(root, "disguised-exec.txt")),
      fsp.symlink(path.join(root, "nested", "icon.svg"), path.join(root, "svg-as-png.png")),
      fsp.symlink(path.join(root, "does-not-exist.png"), path.join(root, "dangling.png")),
      fsp.symlink(path.join(outside, "secret.html"), path.join(visualsRoot, "escape-vis.html")),
      fsp.symlink(path.join(visualsEvil, "trap.html"), path.join(visualsRoot, "sibling-vis.html")),
    ]);

    const openedCalls: (readonly string[])[] = [];
    const openLocal: LocalOpener = async (args) => {
      openedCalls.push(args);
    };

    const routes = createLocalMediaRoutes({
      allowedImageRoots: [root],
      mediaRoots: [root],
      visualsRoot,
      openLocal,
    });
    const middleware = createRouteDispatcher(routes);
    const server = http.createServer((req, res) =>
      middleware(req, res, () => {
        res.statusCode = 404;
        res.end("unmatched");
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    fx = {
      tmpRoot,
      root,
      siblingEvil,
      outside,
      visualsRoot,
      visualsEvil,
      port,
      origin: `http://127.0.0.1:${port}`,
      server,
      openedCalls,
      blockedFiles,
      disguisedSymlinks,
    };
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      fx.server.close(() => resolve());
      fx.server.closeAllConnections();
    });
    await fsp.rm(fx.tmpRoot, { recursive: true, force: true });
  });

  it("blocks escapes, symlinks, sibling prefixes, traversal, and null bytes across image, video, and visual routes", async () => {
    const outsideImageTargets = [
      path.join(fx.outside, "secret.png"),
      path.join(fx.siblingEvil, "trap.png"),
      path.join(fx.root, "escape-img.png"),
      path.join(fx.root, "sibling-escape.png"),
      path.join(fx.root, "nested", "..", "..", "outside", "secret.png"),
      path.join(fx.root, "nested", "..", "..", "root-evil", "trap.png"),
      path.join(fx.root, "nested", "photo.png") + "\x00.png",
      path.join(fx.root, "nested", "doc.txt"),
      path.join(fx.root, "dangling.png"),
      fx.root,
      "",
    ];

    for (const target of outsideImageTargets) {
      const encoded = encodeURIComponent(target);
      const res = await sendRawRequest(fx.port, "GET", `/local-image?path=${encoded}`, {
        Origin: fx.origin,
      });
      expect(res.status, `image ${target}`).toBeGreaterThanOrEqual(400);
      expect(res.body.toString("utf8")).not.toContain(OUTSIDE_SENTINEL);
    }

    const encodedTraversal = `/local-image?path=${encodeURIComponent(fx.root)}/%2e%2e/outside/secret.png`;
    const encRes = await sendRawRequest(fx.port, "GET", encodedTraversal, { Origin: fx.origin });
    expect(encRes.status).toBeGreaterThanOrEqual(400);
    expect(encRes.body.toString("utf8")).not.toContain(OUTSIDE_SENTINEL);

    for (const svgPath of [
      path.join(fx.root, "nested", "icon.svg"),
      path.join(fx.root, "svg-as-png.png"),
    ]) {
      const res = await sendRawRequest(
        fx.port,
        "GET",
        `/local-image?path=${encodeURIComponent(svgPath)}`,
        { Origin: fx.origin },
      );
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("image/svg+xml");
      expect(res.headers["content-security-policy"]).toBe("sandbox");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
    }

    const outsideVideoTargets = [
      path.join(fx.outside, "secret.mp4"),
      path.join(fx.siblingEvil, "trap.mp4"),
      path.join(fx.root, "escape-vid.mp4"),
      path.join(fx.root, "nested", "..", "..", "outside", "secret.mp4"),
      path.join(fx.root, "nested", "clip.mp4") + "\x00.mp4",
      path.join(fx.root, "nested", "doc.txt"),
    ];
    for (const target of outsideVideoTargets) {
      const res = await sendRawRequest(
        fx.port,
        "GET",
        `/local-video?path=${encodeURIComponent(target)}`,
        { Origin: fx.origin },
      );
      expect(res.status, `video ${target}`).toBeGreaterThanOrEqual(400);
      expect(res.body.toString("utf8")).not.toContain(OUTSIDE_SENTINEL);
    }

    const badTokens = [
      "",
      "short",
      "1234567",
      "a".repeat(65),
      "zzzzzzzz",
      'abcdef12";alert(1)//',
      "abcdef12</script><script>alert(1)</script>",
      "abcdef12\x00",
      "abcdef12 ",
      "../abcdef12",
    ];
    const validVisual = path.join(fx.visualsRoot, "card.html");
    for (const token of badTokens) {
      const res = await sendRawRequest(
        fx.port,
        "GET",
        `/local-visual?path=${encodeURIComponent(validVisual)}&token=${encodeURIComponent(token)}`,
        { Origin: fx.origin },
      );
      expect(res.status, `token ${token}`).toBe(400);
      expect(res.headers[EDGE_ERROR_CODE_HEADER]).toBe("edge.invalid_token");
    }

    const outsideVisualTargets = [
      path.join(fx.outside, "secret.html"),
      path.join(fx.visualsEvil, "trap.html"),
      path.join(fx.visualsRoot, "escape-vis.html"),
      path.join(fx.visualsRoot, "sibling-vis.html"),
      path.join(fx.visualsRoot, "not-html.txt"),
      path.join(fx.visualsRoot, "nested", "..", "..", "outside", "secret.html"),
      validVisual + "\x00.html",
    ];
    for (const target of outsideVisualTargets) {
      const res = await sendRawRequest(
        fx.port,
        "GET",
        `/local-visual?path=${encodeURIComponent(target)}&token=deadbeef1234`,
        { Origin: fx.origin },
      );
      expect(res.status, `visual ${target}`).toBeGreaterThanOrEqual(400);
      expect(res.body.toString("utf8")).not.toContain(OUTSIDE_SENTINEL);
    }

    const okVisual = await sendRawRequest(
      fx.port,
      "GET",
      `/local-visual?path=${encodeURIComponent(validVisual)}&token=deadbeef-1234`,
      { Origin: fx.origin },
    );
    expect(okVisual.status).toBe(200);
    expect(okVisual.headers["content-security-policy"]).toBe(VISUAL_CSP);
    expect(okVisual.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("blocks outside roots, symlinks, and launchable executables on /api/open-local across seeded permutations", async () => {
    fx.openedCalls.length = 0;

    const mustBlockLaunch = [
      ...fx.blockedFiles,
      ...fx.disguisedSymlinks,
      path.join(fx.root, "nested", "runnable.txt"),
      path.join(fx.root, "disguised-exec.txt"),
    ];
    for (const target of mustBlockLaunch) {
      const res = await sendRawRequest(
        fx.port,
        "POST",
        "/api/open-local",
        { Origin: fx.origin, "Content-Type": "application/json" },
        JSON.stringify({ path: target, reveal: false }),
      );
      expect(res.status, `open-local launchable ${target}`).toBe(403);
      expect(res.headers[EDGE_ERROR_CODE_HEADER]).toBe("edge.open_local.launchable_file");
    }

    const mustBlockOther = [
      path.join(fx.outside, "secret.txt"),
      path.join(fx.siblingEvil, "trap.txt"),
      path.join(fx.root, "escape-doc.txt"),
      path.join(fx.root, "bundle.App"),
      path.join(fx.root, "nested", "..", "..", "outside", "secret.txt"),
      path.join(fx.root, "nested", "doc.txt") + "\x00",
      "relative/doc.txt",
    ];
    for (const target of mustBlockOther) {
      const res = await sendRawRequest(
        fx.port,
        "POST",
        "/api/open-local",
        { Origin: fx.origin, "Content-Type": "application/json" },
        JSON.stringify({ path: target, reveal: false }),
      );
      expect(res.status, `open-local blocked ${target}`).toBeGreaterThanOrEqual(400);
    }

    expect(fx.openedCalls).toEqual([]);

    await runSeeded("local-media-fuzz-mix", 0xaa55_7711, async (rng) => {
      const videoFile = path.join(fx.root, "nested", "clip.mp4");
      const emptyVideo = path.join(fx.root, "nested", "empty.mp4");
      const safeDoc = path.join(fx.root, "nested", "doc.txt");
      const bundleDir = path.join(fx.root, "bundle.App");

      for (let i = 0; i < 60; i++) {
        const op = rng.int(4);
        if (op === 0) {
          const rangeHeader = rng.pick([
            "bytes=0-15",
            "bytes=100-500",
            "bytes=-16",
            "bytes=999-1000",
            "bytes=10-5",
            `bytes=0-${"9".repeat(400)}`,
            "bytes=0-1, 2-3",
            "invalid",
          ]);
          const target = rng.bool(0.2) ? emptyVideo : videoFile;
          const res = await sendRawRequest(
            fx.port,
            "GET",
            `/local-video?path=${encodeURIComponent(target)}`,
            { Origin: fx.origin, Range: rangeHeader },
          );
          assertInvariant([200, 206, 416].includes(res.status), `video status ${res.status}`);
          assertInvariant(
            res.headers["x-content-type-options"] === "nosniff",
            "video missing nosniff",
          );
        } else if (op === 1) {
          const target = rng.pick([...mustBlockLaunch, ...mustBlockOther]);
          const res = await sendRawRequest(
            fx.port,
            "POST",
            "/api/open-local",
            { Origin: fx.origin, "Content-Type": "application/json" },
            JSON.stringify({ path: target, reveal: false }),
          );
          assertInvariant(res.status >= 400, `blocked open-local status ${res.status}`);
        } else if (op === 2) {
          const revealTarget = rng.pick([safeDoc, bundleDir, ...fx.disguisedSymlinks]);
          const before = fx.openedCalls.length;
          const res = await sendRawRequest(
            fx.port,
            "POST",
            "/api/open-local",
            { Origin: fx.origin, "Content-Type": "application/json" },
            JSON.stringify({ path: revealTarget, reveal: true }),
          );
          assertInvariant(res.status === 200, `reveal status ${res.status}`);
          assertInvariant(fx.openedCalls.length === before + 1, "reveal did not invoke opener");
          const args = fx.openedCalls.at(-1);
          const resolvedArg = args?.[1] ?? "";
          assertInvariant(
            args?.[0] === "-R" && (resolvedArg === fx.root || isInsideDir(resolvedArg, fx.root)),
            `reveal args outside root: ${JSON.stringify(args)}`,
          );
        } else {
          const before = fx.openedCalls.length;
          const res = await sendRawRequest(
            fx.port,
            "POST",
            "/api/open-local",
            { Origin: fx.origin, "Content-Type": "application/json" },
            JSON.stringify({ path: safeDoc, reveal: false }),
          );
          assertInvariant(res.status === 200, `safe open status ${res.status}`);
          assertInvariant(fx.openedCalls.length === before + 1, "safe open did not invoke opener");
          assertInvariant(
            fx.openedCalls.at(-1)?.[0] === safeDoc,
            `unexpected open target: ${JSON.stringify(fx.openedCalls.at(-1))}`,
          );
        }
      }
    });
  });
});
