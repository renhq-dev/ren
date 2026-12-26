import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSeeded, type SeededPrng } from "../src/test/prng.ts";
import { createRenServer, parseCliArgs } from "./index.ts";

const SEEDS = Array.from({ length: 24 }, (_, i) => 0x6100_0001 + i * 2903);
const OUTSIDE_SENTINEL = "REN_INDEX_FUZZ_OUTSIDE_SECRET_DO_NOT_SERVE";
const EXPECTED_DOCUMENT_CSP = "frame-ancestors 'none'; object-src 'none'; base-uri 'none'";

interface Fixture {
  tmpRoot: string;
  appDir: string;
  siblingEvilDir: string;
  outsideDir: string;
  stateDir: string;
  daemonServer: http.Server;
  daemonPort: number;
  upgradeCount: number;
  ren: { server: http.Server; close: () => Promise<void> };
  port: number;
}

function assertInvariant(condition: boolean, detail: string): void {
  if (!condition) throw new Error(`server/index fuzz invariant failed: ${detail}`);
}

async function withInput<T>(input: unknown, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const serialized = JSON.stringify(input);
    if (detail.includes("input=")) throw err;
    throw new Error(`${detail} (input=${serialized})`, { cause: err });
  }
}

function assertDocumentSecurityHeaders(headers: http.IncomingHttpHeaders, context: string): void {
  assertInvariant(
    headers["content-security-policy"] === EXPECTED_DOCUMENT_CSP,
    `missing/wrong CSP on ${context}: ${String(headers["content-security-policy"])}`,
  );
  assertInvariant(
    headers["x-frame-options"] === "DENY",
    `missing/wrong X-Frame-Options on ${context}: ${String(headers["x-frame-options"])}`,
  );
  assertInvariant(
    headers["referrer-policy"] === "no-referrer",
    `missing/wrong Referrer-Policy on ${context}: ${String(headers["referrer-policy"])}`,
  );
  assertInvariant(
    headers["x-content-type-options"] === "nosniff",
    `missing/wrong X-Content-Type-Options on ${context}: ${String(headers["x-content-type-options"])}`,
  );
}

function sendRawHttp(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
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
    req.end();
  });
}

function sendRawUpgrade(
  port: number,
  method: string,
  reqPath: string,
  headers: readonly string[],
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "";
    let settled = false;
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    socket.on("connect", () => {
      socket.write(
        [
          `${method} ${reqPath} HTTP/1.1`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          ...headers,
          "",
          "",
        ].join("\r\n"),
      );
    });
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
      if (received.includes("101 Switching Protocols")) {
        socket.end();
      }
    });
    socket.on("close", () => finish(received));
    socket.on("error", (err) => {
      if ((err as NodeJS.ErrnoException).code === "ECONNRESET") finish(received);
      else reject(err);
    });
  });
}

function randomTraversalPath(rng: SeededPrng): string {
  const prefixes = [
    "/../",
    "/../../",
    "/%2e%2e/",
    "/%2e%2e/%2e%2e/",
    "/%2E%2E/",
    "/%252e%252e/",
    "/%252e%252e%252f",
    "/assets/../",
    "/assets/%2e%2e/",
    "/assets/%252e%252e/",
    "/nested/../../",
    "/nested/%2e%2e/%2e%2e/",
    "/..\\..\\",
    "/%5c..%5c",
    "/%2e%2e%5c",
    "/.%00./",
    "/index.html%00",
    "/assets/app-abc123.js%00.html",
    "//evil.test/",
    "/\\evil.test/",
    "http://evil.test/",
    "/%E0%A4%A/",
    "/%ZZ/",
  ] as const;
  const targets = [
    "app-evil/secret.txt",
    "app-evil/secret.html",
    "app-evil/noext",
    "outside/secret.txt",
    "outside/secret.html",
    "outside/noext",
    "escape.txt",
    "escape.html",
    "escape-noext",
    "escape-dir/secret.txt",
    "sibling-escape.txt",
    "index.html",
    "nested/page.html",
    "logo.svg",
    "assets/app-abc123.js",
    "assets/missing.js",
    "threads/abc",
  ] as const;
  if (rng.bool(0.3)) {
    return `/${rng.pick(targets)}`;
  }
  const prefix = rng.pick(prefixes);
  const target = rng.pick(targets);
  const query = rng.bool(0.35) ? `?q=${rng.pick(["1", "../secret", "%2e%2e", "a=b"])}` : "";
  return `${prefix}${target}${query}`;
}

function randomIfNoneMatch(rng: SeededPrng, validEtag: string): string {
  const tokens = [
    validEtag,
    `W/${validEtag}`,
    `w/${validEtag}`,
    `W/W/${validEtag}`,
    "*",
    " * ",
    '"other-tag"',
    'W/"other-tag"',
    '""',
    'W/""',
    "unquoted",
    '"a,b"',
    "",
    "   ",
  ];
  const count = 1 + rng.int(4);
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    parts.push(rng.pick(tokens));
  }
  return parts.join(rng.pick([",", ", ", " , ", ",,"]));
}

function randomDisallowedHost(rng: SeededPrng): string {
  return rng.pick([
    "evil.test",
    "evil.test:5173",
    "localhost.evil.test",
    "mac.ts.net.evil.test",
    "ren-box.evil.test:5173",
    "127.0.0.1@evil.test",
    "evil.test/foo",
    "evil.test?foo",
    "evil.test#foo",
    "evil.test\\foo",
    "999.999.999.999",
    "256.0.0.1:5173",
    ".ts.net",
    ".local",
    "attacker.example:443",
    "127.0.0.1:notaport",
  ]);
}

function randomAllowedHost(rng: SeededPrng, port: number): string {
  return rng.pick([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `sub.localhost:${port}`,
    `[::1]:${port}`,
    "mac.tailnet.ts.net:5173",
    "devbox.local:5173",
    "ren-box:5173",
  ]);
}

function randomArbitraryArgv(rng: SeededPrng): string[] {
  const flags = ["--host", "--port", "--appDir", "--unknown", "-p", "", "--", "--port=8080"];
  const values = [
    "",
    "0",
    "1",
    "80",
    "5173",
    "65535",
    "65536",
    "70000",
    "999999999999999999999",
    "-1",
    "-5173",
    "+8080",
    "3.14",
    "1e3",
    "0x50",
    "08080",
    "8080abc",
    "NaN",
    "Infinity",
    "nope",
    "127.0.0.1",
    "::1",
    "0.0.0.0",
    "../dist",
    "/tmp/ren-app",
    "dir\0null",
    "--port",
    "--host",
  ];
  const length = rng.int(12);
  const argv: string[] = [];
  for (let i = 0; i < length; i++) {
    argv.push(rng.bool(0.5) ? rng.pick(flags) : rng.pick(values));
  }
  return argv;
}

describe("server/index adversarial fuzz", () => {
  const fixture: Fixture = {
    tmpRoot: "",
    appDir: "",
    siblingEvilDir: "",
    outsideDir: "",
    stateDir: "",
    daemonServer: http.createServer(),
    daemonPort: 0,
    upgradeCount: 0,
    ren: { server: http.createServer(), close: async () => {} },
    port: 0,
  };

  beforeAll(async () => {
    fixture.tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-index-fuzz-"));
    fixture.appDir = path.join(fixture.tmpRoot, "app");
    fixture.siblingEvilDir = path.join(fixture.tmpRoot, "app-evil");
    fixture.outsideDir = path.join(fixture.tmpRoot, "outside");
    fixture.stateDir = path.join(fixture.tmpRoot, "state");

    await Promise.all([
      fsp.mkdir(path.join(fixture.appDir, "assets"), { recursive: true }),
      fsp.mkdir(path.join(fixture.appDir, "nested"), { recursive: true }),
      fsp.mkdir(fixture.siblingEvilDir, { recursive: true }),
      fsp.mkdir(fixture.outsideDir, { recursive: true }),
      fsp.mkdir(fixture.stateDir, { recursive: true }),
    ]);

    await Promise.all([
      fsp.writeFile(
        path.join(fixture.appDir, "index.html"),
        "<!doctype html><div id='root'>ren-index</div>",
      ),
      fsp.writeFile(
        path.join(fixture.appDir, "nested", "page.html"),
        "<!doctype html><p>nested</p>",
      ),
      fsp.writeFile(
        path.join(fixture.appDir, "assets", "app-abc123.js"),
        `export const v = "${"a".repeat(2048)}";`,
      ),
      fsp.writeFile(path.join(fixture.appDir, "logo.svg"), "<svg><circle r='5'/></svg>"),
      fsp.writeFile(path.join(fixture.siblingEvilDir, "secret.txt"), OUTSIDE_SENTINEL),
      fsp.writeFile(
        path.join(fixture.siblingEvilDir, "secret.html"),
        `<html>${OUTSIDE_SENTINEL}</html>`,
      ),
      fsp.writeFile(path.join(fixture.siblingEvilDir, "noext"), OUTSIDE_SENTINEL),
      fsp.writeFile(path.join(fixture.outsideDir, "secret.txt"), OUTSIDE_SENTINEL),
      fsp.writeFile(
        path.join(fixture.outsideDir, "secret.html"),
        `<html>${OUTSIDE_SENTINEL}</html>`,
      ),
      fsp.writeFile(path.join(fixture.outsideDir, "noext"), OUTSIDE_SENTINEL),
    ]);

    await Promise.all([
      fsp.symlink(
        path.join(fixture.outsideDir, "secret.txt"),
        path.join(fixture.appDir, "escape.txt"),
      ),
      fsp.symlink(
        path.join(fixture.outsideDir, "secret.html"),
        path.join(fixture.appDir, "escape.html"),
      ),
      fsp.symlink(
        path.join(fixture.outsideDir, "noext"),
        path.join(fixture.appDir, "escape-noext"),
      ),
      fsp.symlink(fixture.outsideDir, path.join(fixture.appDir, "escape-dir")),
      fsp.symlink(
        path.join(fixture.siblingEvilDir, "secret.txt"),
        path.join(fixture.appDir, "sibling-escape.txt"),
      ),
      fsp.symlink(
        path.join(fixture.appDir, "index.html"),
        path.join(fixture.appDir, "assets", "index-link.html"),
      ),
      fsp.symlink(
        path.join(fixture.appDir, "logo.svg"),
        path.join(fixture.appDir, "assets", "logo-link.svg"),
      ),
    ]);

    fixture.daemonServer = http.createServer();
    fixture.daemonServer.on("upgrade", (_req, socket) => {
      fixture.upgradeCount += 1;
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
      );
    });
    await new Promise<void>((resolve) => fixture.daemonServer.listen(0, "127.0.0.1", resolve));
    fixture.daemonPort = (fixture.daemonServer.address() as net.AddressInfo).port;

    fixture.ren = createRenServer({
      appDir: fixture.appDir,
      daemonUrl: `ws://127.0.0.1:${fixture.daemonPort}`,
      stateDir: fixture.stateDir,
      allowedHosts: [".ts.net", ".local", "ren-box"],
      openLocal: null,
    });
    await new Promise<void>((resolve) => fixture.ren.server.listen(0, "127.0.0.1", resolve));
    fixture.port = (fixture.ren.server.address() as net.AddressInfo).port;
  });

  afterAll(async () => {
    await fixture.ren.close();
    await new Promise<void>((resolve) => {
      fixture.daemonServer.close(() => resolve());
      fixture.daemonServer.closeAllConnections();
    });
    await fsp.rm(fixture.tmpRoot, { recursive: true, force: true });
  });

  it("never escapes appDir, always sets HTML security headers, and enforces Host/method/ETag invariants", async () => {
    const rootRes = await sendRawHttp(fixture.port, "GET", "/");
    const rootEtag = rootRes.headers["etag"] ?? "";
    expect(rootRes.status).toBe(200);
    expect(rootEtag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);

    const methods = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"] as const;

    for (const seed of SEEDS) {
      await runSeeded("index-http", seed, async (rng) => {
        for (let step = 0; step < 18; step++) {
          const disallowedHost = rng.bool(0.25);
          const host = disallowedHost
            ? randomDisallowedHost(rng)
            : randomAllowedHost(rng, fixture.port);
          const method = rng.bool(0.75) ? rng.pick(["GET", "HEAD"] as const) : rng.pick(methods);
          const reqPath = randomTraversalPath(rng);
          const headers: Record<string, string> = { Host: host };
          if (rng.bool(0.35)) {
            headers["If-None-Match"] = randomIfNoneMatch(rng, rootEtag);
          }

          await withInput({ step, method, host, reqPath, headers }, async () => {
            const res = await sendRawHttp(fixture.port, method, reqPath, headers);
            const bodyText = res.body.toString("utf8");
            const ctx = `step=${step} method=${method} host=${host} path=${reqPath} inm=${headers["If-None-Match"] ?? ""}`;

            assertInvariant(!bodyText.includes(OUTSIDE_SENTINEL), `leaked outside file on ${ctx}`);

            if (disallowedHost) {
              assertInvariant(
                res.status === 403,
                `expected 403 for disallowed host on ${ctx}, got ${res.status}`,
              );
              return;
            }

            if (method !== "GET" && method !== "HEAD") {
              assertInvariant(
                res.status === 405 || res.status === 400,
                `expected 405/400 for non-GET/HEAD on ${ctx}, got ${res.status}`,
              );
              return;
            }

            const contentType = res.headers["content-type"] ?? "";
            if (contentType.includes("text/html")) {
              assertDocumentSecurityHeaders(res.headers, ctx);
              assertInvariant(
                res.headers["cache-control"] === "no-cache",
                `HTML document got unexpected cache-control=${String(res.headers["cache-control"])} on ${ctx}`,
              );
            }

            if (res.status === 304) {
              assertInvariant(res.body.length === 0, `304 must have empty body on ${ctx}`);
            }
          });
        }
      });
    }
  });

  it("destroys disallowed /ws upgrades without connecting upstream and allows valid GET /ws upgrades", async () => {
    const methods = ["POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] as const;
    const badPaths = [
      "/",
      "/other",
      "/ws/extra",
      "/ws2",
      "//evil.test/ws",
      "/\\evil.test/ws",
      "http://evil.test/ws",
      "https://evil.test/ws",
      "/api/daemon",
      "/%77s",
    ] as const;
    const badOrigins = [
      "https://evil.test",
      "http://evil.test:5173",
      "null",
      `http://127.0.0.1:${fixture.port + 1}`,
      "javascript:alert(1)",
      "file://",
    ] as const;

    let upgradesChecked = 0;
    for (const seed of SEEDS) {
      await runSeeded("index-ws-upgrade", seed, async (rng) => {
        for (let step = 0; step < 10; step++) {
          upgradesChecked += 1;
          const kind = rng.pick([
            "valid",
            "valid-query",
            "bad-method",
            "bad-host",
            "bad-origin",
            "bad-path",
          ] as const);

          const beforeCount = fixture.upgradeCount;
          const validHost = `127.0.0.1:${fixture.port}`;
          const validOrigin = `http://${validHost}`;

          let method = "GET";
          let reqPath = "/ws";
          let host = validHost;
          let origin: string | undefined = rng.bool(0.7) ? validOrigin : undefined;

          if (kind === "valid-query") {
            reqPath = `/ws?token=${rng.int(10000)}&v=1`;
          } else if (kind === "bad-method") {
            method = rng.pick(methods);
          } else if (kind === "bad-host") {
            host = randomDisallowedHost(rng);
            origin = `http://${host}`;
          } else if (kind === "bad-origin") {
            origin = rng.pick(badOrigins);
          } else if (kind === "bad-path") {
            reqPath = rng.pick(badPaths);
          }

          const hdrs = [`Host: ${host}`, ...(origin !== undefined ? [`Origin: ${origin}`] : [])];
          await withInput({ step, kind, method, reqPath, host, origin }, async () => {
            const reply = await sendRawUpgrade(fixture.port, method, reqPath, hdrs);
            const ctx = `step=${step} kind=${kind} method=${method} path=${reqPath} host=${host} origin=${String(origin)}`;

            if (kind === "valid" || kind === "valid-query") {
              assertInvariant(
                reply.includes("101 Switching Protocols"),
                `valid upgrade failed on ${ctx}: ${JSON.stringify(reply)}`,
              );
              assertInvariant(
                fixture.upgradeCount === beforeCount + 1,
                `expected upstream connect on ${ctx}`,
              );
            } else {
              assertInvariant(reply === "", `disallowed upgrade returned data on ${ctx}: ${reply}`);
              assertInvariant(
                fixture.upgradeCount === beforeCount,
                `disallowed upgrade reached upstream on ${ctx}`,
              );
            }
          });
        }
      });
    }
    expect(upgradesChecked).toBe(SEEDS.length * 10);
  });

  it("never throws or returns invalid ports from parseCliArgs on arbitrary argv", async () => {
    let casesChecked = 0;
    for (const seed of SEEDS) {
      await runSeeded("index-cli-args", seed, async (rng) => {
        for (let step = 0; step < 60; step++) {
          casesChecked += 1;
          const argv = randomArbitraryArgv(rng);
          await withInput({ step, argv }, () => {
            const parsed = parseCliArgs(argv);
            assertInvariant(
              typeof parsed.host === "string" && parsed.host.length > 0,
              `invalid host=${JSON.stringify(parsed.host)}`,
            );
            assertInvariant(
              Number.isInteger(parsed.port) && parsed.port >= 0 && parsed.port <= 65535,
              `invalid port=${String(parsed.port)}`,
            );
            if (parsed.appDir !== undefined) {
              assertInvariant(
                typeof parsed.appDir === "string" && path.isAbsolute(parsed.appDir),
                `non-absolute appDir=${JSON.stringify(parsed.appDir)}`,
              );
            }
          });
        }
      });
    }
    expect(casesChecked).toBe(SEEDS.length * 60);
  });

  it("regressions: blocks non-GET and protocol-relative /ws upgrades, prevents immutable cache on traversed index.html, rejects NUL static paths, and bounds CLI ports", async () => {
    const beforeUpgrades = fixture.upgradeCount;
    for (const [method, reqPath] of [
      ["POST", "/ws"],
      ["PUT", "/ws"],
      ["GET", "//evil.test/ws"],
      ["GET", "/\\evil.test/ws"],
      ["GET", "http://evil.test/ws"],
    ] as const) {
      const reply = await sendRawUpgrade(fixture.port, method, reqPath, [
        `Host: 127.0.0.1:${fixture.port}`,
        `Origin: http://127.0.0.1:${fixture.port}`,
      ]);
      expect(reply).toBe("");
    }
    expect(fixture.upgradeCount).toBe(beforeUpgrades);

    const linkedHtml = await sendRawHttp(fixture.port, "GET", "/assets/index-link.html");
    expect(linkedHtml.status).toBe(200);
    expect(linkedHtml.headers["cache-control"]).toBe("no-cache");
    assertDocumentSecurityHeaders(linkedHtml.headers, "symlinked /assets/index-link.html");

    const linkedSvg = await sendRawHttp(fixture.port, "GET", "/assets/logo-link.svg");
    expect(linkedSvg.status).toBe(200);
    expect(linkedSvg.headers["cache-control"]).toBe("no-cache");

    const nulPath = await sendRawHttp(fixture.port, "GET", "/index.html%00.js");
    expect(nulPath.status).toBe(400);

    const protoRelative = await sendRawHttp(fixture.port, "GET", "//evil.test/index.html");
    expect(protoRelative.status).toBe(400);

    expect(parseCliArgs(["--port", "0"]).port).toBe(0);
    expect(parseCliArgs(["--port", "65535"]).port).toBe(65535);
    expect(parseCliArgs(["--port", "65536"]).port).toBe(5173);
    expect(parseCliArgs(["--port", "70000"]).port).toBe(5173);
    expect(parseCliArgs(["--port", "8080abc"]).port).toBe(5173);
    expect(parseCliArgs(["--port", "3.14"]).port).toBe(5173);
    expect(parseCliArgs(["--port", "08080"]).port).toBe(5173);
    expect(parseCliArgs(["--port", "-1"]).port).toBe(5173);
  });
});
