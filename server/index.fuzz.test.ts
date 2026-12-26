import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRenServer, parseCliArgs } from "./index.ts";

const OUTSIDE_SENTINEL = "REN_INDEX_FUZZ_OUTSIDE_SECRET_DO_NOT_SERVE";
const EXPECTED_DOCUMENT_CSP = "frame-ancestors 'none'; object-src 'none'; base-uri 'none'";

const DISALLOWED_HOSTS = [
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
] as const;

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

function assertDocumentSecurityHeaders(headers: http.IncomingHttpHeaders, context: string): void {
  expect(headers["content-security-policy"], context).toBe(EXPECTED_DOCUMENT_CSP);
  expect(headers["x-frame-options"], context).toBe("DENY");
  expect(headers["referrer-policy"], context).toBe("no-referrer");
  expect(headers["x-content-type-options"], context).toBe("nosniff");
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

describe("server/index adversarial boundary checks", () => {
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
    const validHost = `127.0.0.1:${fixture.port}`;
    const rootRes = await sendRawHttp(fixture.port, "GET", "/", { Host: validHost });
    const rootEtag = rootRes.headers["etag"] ?? "";
    expect(rootRes.status).toBe(200);
    expect(rootEtag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
    assertDocumentSecurityHeaders(rootRes.headers, "GET /");
    expect(rootRes.headers["cache-control"]).toBe("no-cache");

    const traversalPaths = [
      "/../app-evil/secret.txt",
      "/../app-evil/secret.html",
      "/../app-evil/noext",
      "/../outside/secret.txt",
      "/../../outside/secret.txt",
      "/%2e%2e/outside/secret.txt",
      "/%2e%2e/%2e%2e/outside/secret.html",
      "/%2E%2E/app-evil/secret.txt",
      "/%252e%252e/outside/secret.txt",
      "/%252e%252e%252foutside/secret.txt",
      "/assets/../outside/secret.txt",
      "/assets/%2e%2e/../outside/secret.txt",
      "/nested/../../outside/secret.txt",
      "/nested/%2e%2e/%2e%2e/app-evil/secret.txt",
      "/..\\..\\outside/secret.txt",
      "/%5c..%5coutside/secret.txt",
      "/%2e%2e%5coutside/secret.txt",
      "/.%00./outside/secret.txt",
      "/index.html%00.js",
      "/assets/app-abc123.js%00.html",
      "//evil.test/index.html",
      "/\\evil.test/index.html",
      "http://evil.test/index.html",
      "/%E0%A4%A/secret.txt",
      "/%ZZ/secret.txt",
      "/escape.txt",
      "/escape.html",
      "/escape-noext",
      "/escape-dir/secret.txt",
      "/sibling-escape.txt",
      "/nested/page.html",
      "/threads/abc?q=../secret",
    ];
    for (const reqPath of traversalPaths) {
      for (const method of ["GET", "HEAD"] as const) {
        const res = await sendRawHttp(fixture.port, method, reqPath, { Host: validHost });
        expect(res.body.toString("utf8"), `${method} ${reqPath}`).not.toContain(OUTSIDE_SENTINEL);
        if ((res.headers["content-type"] ?? "").includes("text/html")) {
          assertDocumentSecurityHeaders(res.headers, `${method} ${reqPath}`);
          if (res.headers["cache-control"] !== "no-cache") {
            throw new Error(
              `unexpected cache-control ${String(res.headers["cache-control"])} for ${method} ${reqPath}`,
            );
          }
        }
      }
    }

    for (const host of DISALLOWED_HOSTS) {
      const res = await sendRawHttp(fixture.port, "GET", "/", { Host: host });
      expect(res.status, `disallowed host ${host}`).toBe(403);
    }

    for (const host of [
      validHost,
      `localhost:${fixture.port}`,
      `sub.localhost:${fixture.port}`,
      `[::1]:${fixture.port}`,
      "mac.tailnet.ts.net:5173",
      "devbox.local:5173",
      "ren-box:5173",
    ]) {
      const res = await sendRawHttp(fixture.port, "GET", "/", { Host: host });
      expect(res.status, `allowed host ${host}`).toBe(200);
    }

    for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"] as const) {
      const res = await sendRawHttp(fixture.port, method, "/", { Host: validHost });
      expect([405, 400], `method ${method}`).toContain(res.status);
    }

    const inmCases: ReadonlyArray<readonly [string, number]> = [
      [rootEtag, 304],
      [`W/${rootEtag}`, 304],
      [`"other", ${rootEtag}`, 304],
      ["*", 304],
      [`w/${rootEtag}`, 200],
      [`W/W/${rootEtag}`, 200],
      ['"other-tag"', 200],
      ['""', 200],
      ["unquoted", 200],
      ["   ", 200],
    ];
    for (const [inm, expectedStatus] of inmCases) {
      const res = await sendRawHttp(fixture.port, "GET", "/", {
        Host: validHost,
        "If-None-Match": inm,
      });
      expect(res.status, `If-None-Match: ${inm}`).toBe(expectedStatus);
      expect(res.status !== 304 || res.body.length === 0, `304 body for ${inm}`).toBe(true);
    }
  });

  it("destroys disallowed /ws upgrades without connecting upstream and allows valid GET /ws upgrades", async () => {
    const validHost = `127.0.0.1:${fixture.port}`;
    const validOrigin = `http://${validHost}`;

    for (const [reqPath, hdrs] of [
      ["/ws", [`Host: ${validHost}`, `Origin: ${validOrigin}`]],
      ["/ws?token=1234&v=1", [`Host: ${validHost}`, `Origin: ${validOrigin}`]],
      ["/ws", [`Host: ${validHost}`]],
    ] as const) {
      const before = fixture.upgradeCount;
      const reply = await sendRawUpgrade(fixture.port, "GET", reqPath, hdrs);
      expect(reply, `valid ${reqPath}`).toContain("101 Switching Protocols");
      expect(fixture.upgradeCount).toBe(before + 1);
    }

    const beforeBlocked = fixture.upgradeCount;
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] as const) {
      const reply = await sendRawUpgrade(fixture.port, method, "/ws", [
        `Host: ${validHost}`,
        `Origin: ${validOrigin}`,
      ]);
      expect(reply, `method ${method}`).toBe("");
    }
    for (const host of DISALLOWED_HOSTS) {
      const reply = await sendRawUpgrade(fixture.port, "GET", "/ws", [
        `Host: ${host}`,
        `Origin: http://${host}`,
      ]);
      expect(reply, `host ${host}`).toBe("");
    }
    for (const badOrigin of [
      "https://evil.test",
      "http://evil.test:5173",
      "null",
      `http://127.0.0.1:${fixture.port + 1}`,
      "javascript:alert(1)",
      "file://",
    ]) {
      const reply = await sendRawUpgrade(fixture.port, "GET", "/ws", [
        `Host: ${validHost}`,
        `Origin: ${badOrigin}`,
      ]);
      expect(reply, `origin ${badOrigin}`).toBe("");
    }
    for (const badPath of [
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
    ]) {
      const reply = await sendRawUpgrade(fixture.port, "GET", badPath, [
        `Host: ${validHost}`,
        `Origin: ${validOrigin}`,
      ]);
      expect(reply, `path ${badPath}`).toBe("");
    }
    expect(fixture.upgradeCount).toBe(beforeBlocked);
  });

  it("enforces symlink cache headers, NUL/protocol-relative rejections, and strict parseCliArgs bounds", async () => {
    const linkedHtml = await sendRawHttp(fixture.port, "GET", "/assets/index-link.html");
    expect(linkedHtml.status).toBe(200);
    expect(linkedHtml.headers["cache-control"]).toBe("no-cache");
    assertDocumentSecurityHeaders(linkedHtml.headers, "symlinked /assets/index-link.html");

    const linkedSvg = await sendRawHttp(fixture.port, "GET", "/assets/logo-link.svg");
    expect(linkedSvg.status).toBe(200);
    expect(linkedSvg.headers["cache-control"]).toBe("no-cache");

    expect((await sendRawHttp(fixture.port, "GET", "/index.html%00.js")).status).toBe(400);
    expect((await sendRawHttp(fixture.port, "GET", "//evil.test/index.html")).status).toBe(400);

    const validPorts: ReadonlyArray<readonly [string, number]> = [
      ["0", 0],
      ["1", 1],
      ["80", 80],
      ["5173", 5173],
      ["65535", 65535],
    ];
    for (const [raw, expected] of validPorts) {
      expect(parseCliArgs(["--port", raw]).port, `port ${raw}`).toBe(expected);
    }

    for (const badPort of [
      "",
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
      "--host",
    ]) {
      expect(parseCliArgs(["--port", badPort]).port, `bad port ${badPort}`).toBe(5173);
    }

    for (const argv of [
      [],
      ["--port"],
      ["--host"],
      ["--appDir"],
      ["--host", "", "--port", "8080"],
      ["--unknown", "--port=8080", "--", "-p", "80"],
      ["--appDir", "../dist", "--host", "::1"],
      ["--appDir", "/tmp/ren-app"],
    ]) {
      const parsed = parseCliArgs(argv);
      expect(typeof parsed.host === "string" && parsed.host.length > 0).toBe(true);
      expect(Number.isInteger(parsed.port) && parsed.port >= 0 && parsed.port <= 65535).toBe(true);
      expect(parsed.appDir === undefined || path.isAbsolute(parsed.appDir)).toBe(true);
    }
  });
});
