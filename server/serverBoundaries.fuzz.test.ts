import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { runSeeded } from "../src/test/prng";
import { copyAtomic, writeAtomic } from "./fsAtomic.ts";
import { createRouteDispatcher, rejectUpgrade, sameOriginRead, sendJson } from "./httpUtils.ts";
import { field } from "./json.ts";
import { run } from "./process.ts";
import type { Layout } from "./layout.ts";
import { createLocalRoutes } from "./localRoutes.ts";
import { runRestart } from "./service.ts";
import { syncApp } from "./up.ts";
import { runUpdate } from "./update.ts";
import { createVoiceLive } from "./voiceLive.ts";
import { createVoiceService, scrubSecrets } from "./voiceService.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-server-fuzz-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("edge server boundary fuzzing", () => {
  it("guards rejectUpgrade against immediate socket error events and rejects non-origin-form dispatcher URLs", () => {
    const fakeSocket = new PassThrough();
    fakeSocket.write = (() => {
      fakeSocket.emit("error", new Error("EPIPE"));
      return false;
    }) as typeof fakeSocket.write;
    fakeSocket.destroy = () => {
      fakeSocket.emit("error", new Error("ECONNRESET"));
      return fakeSocket;
    };
    expect(() => rejectUpgrade(fakeSocket, 403, "Forbidden")).not.toThrow();

    const dispatch = createRouteDispatcher([
      sameOriginRead({
        path: "/api/daemon",
        handle: ({ res }) => sendJson(res, 200, { ok: true }),
      }),
    ]);
    for (const badUrl of [
      "//evil.test/api/daemon",
      "/\\evil.test/api/daemon",
      "http://evil.test/api/daemon",
      "relative/path",
    ]) {
      let status = 0;
      const req = {
        url: badUrl,
        method: "GET",
        headers: { host: "localhost:5173" },
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as http.IncomingMessage;
      const resState = { statusCode: 0 };
      const res = {
        get statusCode() {
          return resState.statusCode;
        },
        set statusCode(code: number) {
          resState.statusCode = code;
        },
        setHeader() {},
        writeHead(code: number) {
          resState.statusCode = code;
        },
        end() {
          status = resState.statusCode;
        },
      } as unknown as http.ServerResponse;
      let nextCalled = false;
      dispatch(req, res, () => {
        nextCalled = true;
      });
      expect(status, badUrl).toBe(400);
      expect(nextCalled, badUrl).toBe(false);
    }
  });

  it("catches synchronous restartService throws on /api/restart and fuzzes localRoutes payloads", async () => {
    const dir = await makeTempDir();
    const routes = createLocalRoutes({
      daemonUrl: "ws://127.0.0.1:6768",
      serverMode: "service",
      platform: "darwin",
      stateDir: dir,
      restartService: () => {
        throw new Error("sync restart boom");
      },
    });
    const server = http.createServer((req, res) => {
      routes.middleware(req, res, () => {
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const restartRes = await fetch(`http://127.0.0.1:${port}/api/restart`, {
        method: "POST",
        headers: {
          origin: `http://127.0.0.1:${port}`,
          "x-ren-request": "1",
        },
      });
      expect(restartRes.status).toBe(202);
      await restartRes.text();

      await runSeeded("local-routes-fuzz", 0x10ca_0427, async (rng) => {
        const paths = [
          "/api/daemon",
          "/api/bundle-manifest",
          "/api/release-check",
          "/api/voice-config",
          "/api/voice-config/test",
        ];
        for (let i = 0; i < 40; i++) {
          const target = rng.pick(paths);
          const method = rng.pick(["GET", "POST", "PUT", "DELETE"]);
          const res = await fetch(`http://127.0.0.1:${port}${target}`, {
            method,
            headers: {
              origin: rng.bool(0.7) ? `http://127.0.0.1:${port}` : "https://evil.test",
              ...(method !== "GET" && method !== "DELETE"
                ? { "content-type": "application/json", "x-ren-request": "1" }
                : {}),
            },
            ...(method === "POST" || method === "PUT"
              ? {
                  body: rng.pick([
                    "{",
                    "null",
                    "[]",
                    '{"engine":"bogus"}',
                    '{"apiKey":"\uD800bad"}',
                  ]),
                }
              : {}),
          });
          expect(res.status).toBeGreaterThanOrEqual(200);
          expect(res.status).toBeLessThan(600);
          await res.text();
        }
      });
    } finally {
      routes.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("fuzzes scrubSecrets with lone surrogates, surrogate truncation, and depletedKeys bounds", async () => {
    expect(() => scrubSecrets("boom", ["\uD800abcd"])).not.toThrow();
    const truncated = scrubSecrets(`${"a".repeat(238)}😀tail`, []);
    expect(truncated.isWellFormed()).toBe(true);

    await runSeeded("scrub-secrets-fuzz", 0x5c2b_0427, (rng) => {
      const chars = ["a", "b", "%", "&", "=", "\uD800", "\uDC00", "😀", " ", "\n", '"', "\\"];
      for (let i = 0; i < 200; i++) {
        let secret = "";
        let msg = "";
        for (let k = 0; k < 8 + rng.int(12); k++) secret += rng.pick(chars);
        for (let k = 0; k < 20 + rng.int(40); k++) msg += rng.pick(chars);
        const out = scrubSecrets(`${msg} ${secret}`, [secret]);
        expect(out.length).toBeLessThanOrEqual(240);
      }
    });

    const dir = await makeTempDir();
    const service = createVoiceService({
      file: path.join(dir, "voice.json"),
      env: { GEMINI_API_KEY: "key-0000" },
      fetch: async () => new Response("{}", { status: 402 }),
    });
    service.noteOutcome("quota", "key-0000");
    expect((await service.view()).gemini.outOfCredit).toBe(true);
    for (let i = 1; i <= 100; i++) {
      service.noteOutcome("quota", `key-${i}`);
    }
    expect((await service.view()).gemini.outOfCredit).toBeFalsy();
  });

  it("handles voiceLive synchronous connect callbacks, activity transitions, and bounded transcripts", async () => {
    let sentSetup = false;
    const messageRef: { fn: ((raw: string) => void) | null } = { fn: null };
    const voiceLive = createVoiceLive({
      read: async () => ({
        engine: "gemini",
        gemini: {
          apiKey: "AIzaSyFakeKeyForVoiceLiveTest",
          model: "gemini-2.5-flash-native-audio-preview-12-2025",
        },
      }),
      env: {},
      connect: (_url, _key, handlers) => {
        messageRef.fn = handlers.onMessage;
        handlers.onOpen();
        return {
          send: (payload) => {
            if (payload.includes("setup")) sentSetup = true;
          },
          close: () => {},
        };
      },
    });
    const server = http.createServer();
    server.on("upgrade", (req, socket, head) => {
      voiceLive.accept(req, socket, head);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice-live`);
      const messages: unknown[] = [];
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 30));
      expect(sentSetup).toBe(true);
      ws.on("message", (data) => {
        const text = Buffer.isBuffer(data)
          ? data.toString("utf8")
          : Array.isArray(data)
            ? Buffer.concat(data).toString("utf8")
            : Buffer.from(data).toString("utf8");
        messages.push(JSON.parse(text));
      });
      messageRef.fn?.(JSON.stringify({ setupComplete: {} }));
      messageRef.fn?.(JSON.stringify({ voiceActivity: { voiceActivityType: "ACTIVITY_START" } }));
      const chunk = "word ".repeat(5_000);
      for (let i = 0; i < 12; i++) {
        messageRef.fn?.(JSON.stringify({ serverContent: { inputTranscription: { text: chunk } } }));
      }
      messageRef.fn?.(JSON.stringify({ voiceActivity: { voiceActivityType: "ACTIVITY_END" } }));
      await new Promise<void>((resolve) => setTimeout(resolve, 30));
      expect(messages.some((m) => (m as { type?: string }).type === "ready")).toBe(true);
      const lastPartial = messages.findLast((m) => (m as { type?: string }).type === "partial") as
        | { text: string }
        | undefined;
      expect(lastPartial?.text.length).toBeLessThanOrEqual(100_000);
      ws.close();
    } finally {
      voiceLive.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("handles NUL bytes in run(), prototype lookups in field(), syncApp traversal, update validation, and fsAtomic", async () => {
    const nulResult = await run(["echo\0bad"]);
    expect(nulResult.code).toBe(127);

    expect(field({}, "constructor.name")).toBe("");
    expect(field({}, "toString")).toBe("");
    expect(field([1, 2, 3], "length")).toBe("");
    expect(field({ a: { b: "ok" } }, "a.b")).toBe("ok");

    const root = await makeTempDir();
    const source = path.join(root, "source");
    const app = path.join(root, "app");
    const stateDir = path.join(root, "state");
    const outside = path.join(root, "outside.txt");
    await fsp.mkdir(path.join(source, "assets"), { recursive: true });
    await fsp.mkdir(stateDir, { recursive: true });
    await fsp.writeFile(path.join(source, "manifest.json"), JSON.stringify({ bundleId: "b1" }));
    await fsp.writeFile(path.join(source, "index.html"), "<html></html>");
    await fsp.writeFile(path.join(source, "assets", "app.js"), "console.log(1);");
    await fsp.writeFile(outside, "keep");
    const oldTime = new Date(1_600_000_000_000);
    await fsp.utimes(outside, oldTime, oldTime);
    await fsp.writeFile(
      path.join(stateDir, ".deploy-current-assets"),
      "../../outside.txt\r\n../outside.txt\n",
    );

    const synced = await syncApp(source, app, stateDir, 1_700_000_000_000);
    expect(synced).toBe(true);
    const outsideStat = await fsp.stat(outside);
    expect(Math.floor(outsideStat.mtimeMs / 1000)).toBe(Math.floor(oldTime.getTime() / 1000));

    const fakeLayout: Layout = {
      mode: "package",
      root: path.join(root, "pkg"),
      entry: path.join(root, "pkg", "cli.js"),
      version: "0.4.0",
      daemon: [path.join(root, "pkg", "daemon")],
      daemonManifest: path.join(root, "pkg", "daemon-package.json"),
      daemonStamp: path.join(root, "pkg", "daemon-stamp"),
      appSource: source,
    };
    await expect(
      runRestart(["--detached", "9".repeat(400)], {
        layout: fakeLayout,
        env: {},
        platform: "darwin",
        uid: 501,
        execPath: process.execPath,
        out: () => {},
        err: () => {},
      }),
    ).rejects.toThrow("usage: ren restart");

    const fakeNpm = path.join(root, "fake-npm.sh");
    await fsp.writeFile(
      fakeNpm,
      `#!/bin/sh\nif [ "$1" = "root" ]; then echo "${path.dirname(fakeLayout.root)}"; exit 0; fi\necho "1.2.3 trailing junk"\n`,
      { mode: 0o755 },
    );
    await fsp.mkdir(fakeLayout.root, { recursive: true });
    await expect(
      runUpdate(["--check"], {
        layout: { ...fakeLayout, root: path.join(path.dirname(fakeLayout.root), "renhq") },
        env: { NPM_BIN: fakeNpm, REN_STATE_DIR: path.join(root, "state") },
        uid: 501,
        execPath: process.execPath,
        out: () => {},
        err: () => {},
      }),
    ).rejects.toThrow("couldn't read the latest renhq version from npm");

    const fakeGit = path.join(root, "fake-git.sh");
    await fsp.writeFile(
      fakeGit,
      `#!/bin/sh\ncase "$1" in\n  rev-parse) if [ "$3" = "HEAD" ]; then echo "main"; else echo "origin/main"; fi ;;\n  status) echo "" ;;\n  fetch) exit 0 ;;\n  rev-list) exit 1 ;;\nesac\n`,
      { mode: 0o755 },
    );
    await expect(
      runUpdate(["--check"], {
        layout: { ...fakeLayout, mode: "checkout" },
        env: {
          GIT_BIN: fakeGit,
          REN_LAUNCH_AGENTS_DIR: path.join(root, "agents"),
          REN_STATE_DIR: path.join(root, "state"),
        },
        uid: 501,
        execPath: process.execPath,
        out: () => {},
        err: () => {},
      }),
    ).rejects.toThrow("couldn't count commits behind origin/main");

    const atomicTarget = path.join(root, "atomic.txt");
    const copyTarget = path.join(root, "copied.txt");
    await runSeeded("fs-atomic-fuzz", 0xa704_0427, async (rng) => {
      for (let i = 0; i < 20; i++) {
        const content = `payload-${i}-${rng.int(10_000)}\n`;
        await writeAtomic(atomicTarget, content);
        expect(await fsp.readFile(atomicTarget, "utf8")).toBe(content);
        await copyAtomic(atomicTarget, copyTarget);
        expect(await fsp.readFile(copyTarget, "utf8")).toBe(content);
      }
    });
  });
});
