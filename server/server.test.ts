import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVisualTools, resolveVisualsDirForHome, storeVisual } from "@ren/server/sandbox";
import { createRenServer, parseCliArgs } from "./index.ts";
import { isCompressibleContentType } from "./httpUtils.ts";
import { field } from "./json.ts";
import { parseByteRange } from "./localMediaRoutes.ts";
import {
  createPrecompressBrotliOptions,
  isPrecompressibleAsset,
  PRECOMPRESS_GZIP_LEVEL,
  PRECOMPRESS_MIN_BYTES,
} from "./precompress.ts";
import { instantiateVisualDoc, prepareVisualDoc } from "../src/lib/visuals/visualDocs.ts";
import { httpRequest } from "./test/rawHttp.ts";

describe("standalone ren server", () => {
  let tmpRoot: string;
  let appDir: string;
  let stateDir: string;
  let imageDir: string;
  let daemonServer: http.Server;
  let daemonPort: number;
  let lastDaemonUpgradeHeaders: http.IncomingHttpHeaders | null;
  let ren: { server: http.Server; close: () => Promise<void> };
  let port: number;
  let openCalls: string[][];

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-server-test-"));
    appDir = path.join(tmpRoot, "app");
    stateDir = path.join(tmpRoot, "state");
    imageDir = path.join(tmpRoot, "images");
    await Promise.all([
      fsp.mkdir(path.join(appDir, "assets"), { recursive: true }),
      fsp.mkdir(stateDir, { recursive: true }),
      fsp.mkdir(imageDir, { recursive: true }),
    ]);

    await fsp.writeFile(path.join(appDir, "index.html"), "<!doctype html><div id='root'>ok</div>");
    await fsp.writeFile(
      path.join(appDir, "assets", "app-abc123.js"),
      `export const payload = "${"x".repeat(2048)}";`,
    );

    lastDaemonUpgradeHeaders = null;
    openCalls = [];
    daemonServer = http.createServer();
    daemonServer.on("upgrade", (req, socket) => {
      lastDaemonUpgradeHeaders = req.headers;
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
      );
      socket.on("data", (chunk) => {
        socket.write(Buffer.concat([Buffer.from("echo:"), chunk]));
      });
      socket.on("end", () => socket.end());
    });
    await new Promise<void>((resolve) => daemonServer.listen(0, "127.0.0.1", resolve));
    const dAddr = daemonServer.address() as net.AddressInfo;
    daemonPort = dAddr.port;

    ren = createRenServer({
      appDir,
      daemonUrl: `ws://127.0.0.1:${daemonPort}`,
      stateDir,
      allowedImageRoots: [imageDir],
      allowedHosts: [".ts.net", ".local", "ren-box"],
      openLocal: async (args) => {
        openCalls.push([...args]);
      },
    });
    await new Promise<void>((resolve) => ren.server.listen(0, "127.0.0.1", resolve));
    const addr = ren.server.address() as net.AddressInfo;
    port = addr.port;
  });

  afterEach(async () => {
    await ren.close();
    await new Promise<void>((resolve) => {
      daemonServer.close(() => resolve());
      daemonServer.closeAllConnections();
    });
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("rejects unsupported secure daemon URL schemes", () => {
    expect(() => createRenServer({ appDir, daemonUrl: "wss://127.0.0.1:6768" })).toThrow(
      /Unsupported daemon URL scheme/,
    );
  });

  it("proxies /ws to REN_DAEMON_URL when started from the command line", async () => {
    const child = spawn(
      process.execPath,
      [path.join(import.meta.dirname, "index.ts"), "--port", "0", "--appDir", appDir],
      {
        env: { ...process.env, REN_DAEMON_URL: `ws://127.0.0.1:${daemonPort}` },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    try {
      const { childPort, daemonUrl } = await new Promise<{ childPort: number; daemonUrl: string }>(
        (resolve, reject) => {
          let out = "";
          child.stdout.on("data", (chunk: Buffer) => {
            out += chunk.toString("utf8");
            const match = /listening on http:\/\/127\.0\.0\.1:(\d+) \((\S+)\)/.exec(out);
            if (match?.[1] && match[2]) {
              resolve({ childPort: Number(match[1]), daemonUrl: match[2] });
            }
          });
          child.once("exit", (code) => reject(new Error(`server exited with ${code}`)));
        },
      );
      expect(daemonUrl).toBe(`ws://127.0.0.1:${daemonPort}`);
      const reply = await new Promise<string>((resolve, reject) => {
        const socket = net.connect(childPort, "127.0.0.1", () => {
          socket.write(
            [
              "GET /ws HTTP/1.1",
              `Host: 127.0.0.1:${childPort}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              "",
              "",
            ].join("\r\n"),
          );
        });
        socket.once("data", (chunk) => {
          socket.destroy();
          resolve(chunk.toString("utf8"));
        });
        socket.on("error", reject);
      });
      expect(reply).toContain("101 Switching Protocols");
      expect(lastDaemonUpgradeHeaders?.host).toBe(`127.0.0.1:${daemonPort}`);
    } finally {
      child.kill();
    }
  });

  it("refuses to start on REN_DAEMON_URL port 0 instead of reaching another daemon", async () => {
    const child = spawn(
      process.execPath,
      [path.join(import.meta.dirname, "index.ts"), "--port", "0", "--appDir", appDir],
      {
        env: { ...process.env, REN_DAEMON_URL: "ws://127.0.0.1:0" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    expect(code).toBe(1);
    expect(out).not.toContain("listening");
    expect(err).toContain("REN_DAEMON_URL Daemon URL needs a host and a port above 0");
  });

  it("brackets an IPv6 daemon host in the upgrade Host header", async () => {
    const v6Daemon = http.createServer();
    let v6Host: string | undefined;
    v6Daemon.on("upgrade", (req, socket) => {
      v6Host = req.headers.host;
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
      );
    });
    await new Promise<void>((resolve) => v6Daemon.listen(0, "::1", resolve));
    const v6Port = (v6Daemon.address() as net.AddressInfo).port;
    const v6Ren = createRenServer({ appDir, daemonUrl: `ws://[::1]:${v6Port}` });
    await new Promise<void>((resolve) => v6Ren.server.listen(0, "127.0.0.1", resolve));
    const renPort = (v6Ren.server.address() as net.AddressInfo).port;
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const socket = net.connect(renPort, "127.0.0.1", () => {
          socket.write(
            [
              "GET /ws HTTP/1.1",
              `Host: 127.0.0.1:${renPort}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              "",
              "",
            ].join("\r\n"),
          );
        });
        socket.once("data", (chunk) => {
          socket.destroy();
          resolve(chunk.toString("utf8"));
        });
        socket.on("error", reject);
      });
      expect(reply).toContain("101 Switching Protocols");
      expect(v6Host).toBe(`[::1]:${v6Port}`);
    } finally {
      await v6Ren.close();
      await new Promise<void>((resolve) => v6Daemon.close(() => resolve()));
    }
  });

  it("enforces allowed Host headers on HTTP and /ws upgrades", async () => {
    const blockedHttp = await httpRequest(port, "/api/daemon", {
      headers: { Host: "evil.test:5173", Origin: "http://evil.test:5173" },
    });
    expect(blockedHttp.status).toBe(403);

    const allowedTailnet = await httpRequest(port, "/api/daemon", {
      headers: { Host: "mac.tailnet.ts.net:5173", Origin: "https://mac.tailnet.ts.net:5173" },
    });
    expect(allowedTailnet.status).toBe(200);

    const blockedWs = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(port, "127.0.0.1");
      let buf = "";
      sock.on("connect", () => {
        sock.write(
          [
            "GET /ws HTTP/1.1",
            "Host: evil.test:5173",
            "Origin: http://evil.test:5173",
            "Upgrade: websocket",
            "Connection: Upgrade",
            "",
            "",
          ].join("\r\n"),
        );
      });
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8");
      });
      sock.on("close", () => resolve(buf));
      sock.on("error", reject);
    });
    expect(blockedWs).toBe("");
  });

  it("serves static files, SPA fallback, immutable assets, compression, 304 ETag, and blocks escapes", async () => {
    const indexRes = await httpRequest(port, "/thread/123");
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers["cache-control"]).toBe("no-cache");
    expect(indexRes.body.toString("utf8")).toContain("id='root'");

    const missingAsset = await httpRequest(port, "/assets/missing.js");
    expect(missingAsset.status).toBe(404);

    const encodedTraversal = await httpRequest(port, "/%2e%2e/secret.txt");
    expect(encodedTraversal.status).toBe(404);

    const outsideSecret = path.join(tmpRoot, "secret.txt");
    await fsp.writeFile(outsideSecret, "secret");
    await fsp.symlink(outsideSecret, path.join(appDir, "escape.txt"));
    const symlinkRes = await httpRequest(port, "/escape.txt");
    expect(symlinkRes.status).toBe(404);

    const assetRes = await httpRequest(port, "/assets/app-abc123.js", {
      headers: { "Accept-Encoding": "br, gzip" },
    });
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(assetRes.headers["content-encoding"]).toBe("br");
    expect(assetRes.headers["vary"]).toContain("Accept-Encoding");
    expect(assetRes.headers["etag"]).toMatch(/^W\/"/);
    expect(zlib.brotliDecompressSync(assetRes.body).toString("utf8")).toContain(
      "export const payload",
    );

    const notModified = await httpRequest(port, "/assets/app-abc123.js", {
      headers: { "If-None-Match": String(assetRes.headers["etag"]) },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.body.length).toBe(0);
    expect(notModified.headers["vary"]).toBe("Accept-Encoding");

    const head = await httpRequest(port, "/assets/app-abc123.js", {
      method: "HEAD",
      headers: { "Accept-Encoding": "br" },
    });
    expect([head.status, head.headers["content-length"], head.body.length]).toEqual([
      200,
      undefined,
      0,
    ]);

    const small = await httpRequest(port, "/", { headers: { "Accept-Encoding": "br" } });
    expect([small.headers["content-encoding"], small.headers["vary"]]).toEqual([
      undefined,
      "Accept-Encoding",
    ]);
  });

  it("serves fresh precompressed .br/.gz sidecars and ignores symlink escapes or stale sidecars", async () => {
    const assetPath = path.join(appDir, "assets", "pre-abc123.js");
    const sourceText = `export const v = "${"precompressed-".repeat(200)}";\n`;
    await fsp.writeFile(assetPath, sourceText);
    const brBytes = zlib.brotliCompressSync(Buffer.from(sourceText));
    const gzBytes = zlib.gzipSync(Buffer.from(sourceText));
    await fsp.writeFile(`${assetPath}.br`, brBytes);
    await fsp.writeFile(`${assetPath}.gz`, gzBytes);

    const brRes = await httpRequest(port, "/assets/pre-abc123.js", {
      headers: { "Accept-Encoding": "br, gzip" },
    });
    expect(brRes.status).toBe(200);
    expect(brRes.headers["content-encoding"]).toBe("br");
    expect(brRes.headers["content-length"]).toBe(String(brBytes.length));
    expect(brRes.body).toEqual(brBytes);

    const gzRes = await httpRequest(port, "/assets/pre-abc123.js", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(gzRes.status).toBe(200);
    expect(gzRes.headers["content-encoding"]).toBe("gzip");
    expect(gzRes.headers["content-length"]).toBe(String(gzBytes.length));
    expect(gzRes.body).toEqual(gzBytes);

    const headRes = await httpRequest(port, "/assets/pre-abc123.js", {
      method: "HEAD",
      headers: { "Accept-Encoding": "br" },
    });
    expect([headRes.status, headRes.headers["content-length"], headRes.body.length]).toEqual([
      200,
      String(brBytes.length),
      0,
    ]);

    const outside = path.join(tmpRoot, "outside.br");
    await fsp.writeFile(outside, zlib.brotliCompressSync(Buffer.from("secret")));
    await fsp.rm(`${assetPath}.br`);
    await fsp.symlink(outside, `${assetPath}.br`);
    const escapedRes = await httpRequest(port, "/assets/pre-abc123.js", {
      headers: { "Accept-Encoding": "br" },
    });
    expect(escapedRes.status).toBe(200);
    expect(zlib.brotliDecompressSync(escapedRes.body).toString("utf8")).toBe(sourceText);

    await fsp.rm(`${assetPath}.br`);
    const staleBr = zlib.brotliCompressSync(Buffer.from("stale content"));
    await fsp.writeFile(`${assetPath}.br`, staleBr);
    const oldTime = new Date(Date.now() - 500);
    await fsp.utimes(`${assetPath}.br`, oldTime, oldTime);
    const staleRes = await httpRequest(port, "/assets/pre-abc123.js", {
      headers: { "Accept-Encoding": "br" },
    });
    expect(staleRes.status).toBe(200);
    expect(zlib.brotliDecompressSync(staleRes.body).toString("utf8")).toBe(sourceText);

    await fsp.rm(`${assetPath}.br`);
    await fsp.writeFile(`${assetPath}.br`, brBytes);
    await fsp.chmod(`${assetPath}.br`, 0o000);
    try {
      const unreadableRes = await httpRequest(port, "/assets/pre-abc123.js", {
        headers: { "Accept-Encoding": "br" },
      });
      expect(unreadableRes.status).toBe(200);
      expect(zlib.brotliDecompressSync(unreadableRes.body).toString("utf8")).toBe(sourceText);
    } finally {
      await fsp.chmod(`${assetPath}.br`, 0o644);
    }

    const indexPath = path.join(appDir, "index.html");
    const publishedHtml = `<!doctype html><html><body>${"build-a-".repeat(250)}</body></html>`;
    const incomingHtml = `<!doctype html><html><body>${"build-b-".repeat(250)}</body></html>`;
    await fsp.writeFile(indexPath, publishedHtml);
    await fsp.writeFile(`${indexPath}.br`, zlib.brotliCompressSync(Buffer.from(incomingHtml)));
    const htmlRes = await httpRequest(port, "/", {
      headers: { "Accept-Encoding": "br" },
    });
    expect(htmlRes.status).toBe(200);
    expect(zlib.brotliDecompressSync(htmlRes.body).toString("utf8")).toBe(publishedHtml);
  });

  it("enforces static asset Cache-Control, root and hashed precompression sidecars, and 404 rejection for direct .br/.gz requests", async () => {
    const publicDir = path.resolve(import.meta.dirname, "../public");
    const publicEntries = (await fsp.readdir(publicDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
    expect(publicEntries).toContain("favicon.svg");
    expect(publicEntries).toContain("manifest.webmanifest");
    expect(publicEntries.some((name) => name.endsWith(".png"))).toBe(true);

    const precompressedPublic: Array<{ name: string; raw: Buffer; br: Buffer; gz: Buffer }> = [];
    const uncompressedPublic: Array<{ name: string; raw: Buffer }> = [];
    for (const name of publicEntries) {
      const raw = await fsp.readFile(path.join(publicDir, name));
      const dest = path.join(appDir, name);
      await fsp.writeFile(dest, raw);
      if (isPrecompressibleAsset(name) && raw.length >= PRECOMPRESS_MIN_BYTES) {
        const br = zlib.brotliCompressSync(raw, createPrecompressBrotliOptions(raw.length));
        const gz = zlib.gzipSync(raw, { level: PRECOMPRESS_GZIP_LEVEL });
        if (br.length < raw.length && gz.length < raw.length) {
          await fsp.writeFile(`${dest}.br`, br);
          await fsp.writeFile(`${dest}.gz`, gz);
          precompressedPublic.push({ name, raw, br, gz });
          continue;
        }
      }
      uncompressedPublic.push({ name, raw });
    }
    expect(precompressedPublic.map((entry) => entry.name)).toContain("favicon.svg");
    expect(uncompressedPublic.map((entry) => entry.name)).toContain("manifest.webmanifest");

    const indexPath = path.join(appDir, "index.html");
    const indexHtml = `<!doctype html><html><body>${"index-body-".repeat(150)}</body></html>`;
    await fsp.writeFile(indexPath, indexHtml);
    await fsp.writeFile(`${indexPath}.br`, zlib.brotliCompressSync(Buffer.from("stale-index")));
    await fsp.writeFile(`${indexPath}.gz`, zlib.gzipSync(Buffer.from("stale-index")));

    const manifestPath = path.join(appDir, "manifest.json");
    const manifestJson = JSON.stringify({
      bundleId: "edge-cache-test",
      builtAt: "2027-01-01T00:00:00.000Z",
      minNativeApi: 1,
      appVersion: "0.7.0",
      pad: "m".repeat(1200),
    });
    await fsp.writeFile(manifestPath, manifestJson);
    await fsp.writeFile(
      `${manifestPath}.br`,
      zlib.brotliCompressSync(Buffer.from('{"bundleId":"stale"}')),
    );
    await fsp.writeFile(`${manifestPath}.gz`, zlib.gzipSync(Buffer.from('{"bundleId":"stale"}')));

    const hashedPath = path.join(appDir, "assets", "app-abc123.js");
    const hashedRaw = await fsp.readFile(hashedPath);
    const hashedBr = zlib.brotliCompressSync(
      hashedRaw,
      createPrecompressBrotliOptions(hashedRaw.length),
    );
    const hashedGz = zlib.gzipSync(hashedRaw, { level: PRECOMPRESS_GZIP_LEVEL });
    await fsp.writeFile(`${hashedPath}.br`, hashedBr);
    await fsp.writeFile(`${hashedPath}.gz`, hashedGz);

    for (const htmlRoute of ["/", "/index.html", "/thread/42"]) {
      const res = await httpRequest(port, htmlRoute, {
        headers: { "Accept-Encoding": "br, gzip" },
      });
      expect(res.status, htmlRoute).toBe(200);
      expect(res.headers["cache-control"], htmlRoute).toBe("no-cache");
      expect(zlib.brotliDecompressSync(res.body).toString("utf8"), htmlRoute).toBe(indexHtml);
    }

    const manifestRes = await httpRequest(port, "/manifest.json", {
      headers: { "Accept-Encoding": "br, gzip" },
    });
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers["cache-control"]).toBe("no-cache");
    expect(zlib.brotliDecompressSync(manifestRes.body).toString("utf8")).toBe(manifestJson);

    const hashedBrRes = await httpRequest(port, "/assets/app-abc123.js", {
      headers: { "Accept-Encoding": "br, gzip" },
    });
    expect(hashedBrRes.status).toBe(200);
    expect(hashedBrRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(hashedBrRes.headers["content-encoding"]).toBe("br");
    expect(hashedBrRes.headers["vary"]).toBe("Accept-Encoding");
    expect(hashedBrRes.body).toEqual(hashedBr);

    const hashedGzRes = await httpRequest(port, "/assets/app-abc123.js", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(hashedGzRes.status).toBe(200);
    expect(hashedGzRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(hashedGzRes.headers["content-encoding"]).toBe("gzip");
    expect(hashedGzRes.body).toEqual(hashedGz);

    const hashedIdentityRes = await httpRequest(port, "/assets/app-abc123.js");
    expect(hashedIdentityRes.status).toBe(200);
    expect(hashedIdentityRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(hashedIdentityRes.headers["content-encoding"]).toBeUndefined();
    expect(hashedIdentityRes.headers["vary"]).toBe("Accept-Encoding");
    expect(hashedIdentityRes.body).toEqual(hashedRaw);

    for (const { name, raw, br, gz } of precompressedPublic) {
      const res = await httpRequest(port, `/${name}`, {
        headers: { "Accept-Encoding": "br, gzip" },
      });
      expect(res.status, name).toBe(200);
      expect(res.headers["cache-control"], name).toBe("public, max-age=86400");
      expect(res.headers["x-content-type-options"], name).toBe("nosniff");
      expect(res.headers["content-encoding"], name).toBe("br");
      expect(res.headers["vary"], name).toBe("Accept-Encoding");
      expect(res.headers["content-length"], name).toBe(String(br.length));
      expect(res.body, name).toEqual(br);

      const gzRes = await httpRequest(port, `/${name}`, {
        headers: { "Accept-Encoding": "gzip" },
      });
      expect(gzRes.status, `${name} gzip`).toBe(200);
      expect(gzRes.headers["cache-control"], `${name} gzip`).toBe("public, max-age=86400");
      expect(gzRes.headers["content-encoding"], `${name} gzip`).toBe("gzip");
      expect(gzRes.headers["vary"], `${name} gzip`).toBe("Accept-Encoding");
      expect(gzRes.body, `${name} gzip`).toEqual(gz);

      const headRes = await httpRequest(port, `/${name}`, {
        method: "HEAD",
        headers: { "Accept-Encoding": "br" },
      });
      expect(
        [
          headRes.status,
          headRes.headers["cache-control"],
          headRes.headers["content-encoding"],
          headRes.headers["content-length"],
          headRes.body.length,
        ],
        `${name} HEAD`,
      ).toEqual([200, "public, max-age=86400", "br", String(br.length), 0]);

      const notModified = await httpRequest(port, `/${name}`, {
        headers: { "If-None-Match": String(res.headers["etag"]) },
      });
      expect(notModified.status, `${name} 304`).toBe(304);
      expect(notModified.headers["cache-control"], `${name} 304`).toBe("public, max-age=86400");
      expect(notModified.headers["vary"], `${name} 304`).toBe("Accept-Encoding");

      const identityRes = await httpRequest(port, `/${name}`);
      expect(identityRes.status, `${name} identity`).toBe(200);
      expect(identityRes.headers["cache-control"], `${name} identity`).toBe(
        "public, max-age=86400",
      );
      expect(identityRes.headers["content-encoding"], `${name} identity`).toBeUndefined();
      expect(identityRes.headers["vary"], `${name} identity`).toBe("Accept-Encoding");
      expect(identityRes.body, `${name} identity`).toEqual(raw);
    }

    for (const { name, raw } of uncompressedPublic) {
      const res = await httpRequest(port, `/${name}`, {
        headers: { "Accept-Encoding": "br, gzip" },
      });
      expect(res.status, name).toBe(200);
      expect(res.headers["cache-control"], name).toBe("public, max-age=86400");
      expect(res.headers["x-content-type-options"], name).toBe("nosniff");
      expect(res.headers["content-encoding"], name).toBeUndefined();
      expect(res.body, name).toEqual(raw);
      expect(res.headers["vary"], name).toBe(
        isCompressibleContentType(res.headers["content-type"]) ? "Accept-Encoding" : undefined,
      );
    }

    for (const name of publicEntries) {
      for (const directSidecar of [
        `/${name}.br`,
        `/${name}.gz`,
        `/${name}.br/`,
        `/${name}.gz/`,
        `/${name}.br/.`,
        `/${name}.BR`,
        `/${name}.BR/`,
        `/${name}.GZ`,
      ]) {
        const directRes = await httpRequest(port, directSidecar);
        expect(directRes.status, directSidecar).toBe(404);
      }
      for (const headSidecarPath of [`/${name}.br`, `/${name}.br/`]) {
        const headSidecar = await httpRequest(port, headSidecarPath, { method: "HEAD" });
        expect(headSidecar.status, `HEAD ${headSidecarPath}`).toBe(404);
      }
    }

    await fsp.symlink(
      path.join(appDir, "favicon.svg.br"),
      path.join(appDir, "assets", "linked-sidecar.bin"),
    );

    for (const directSidecar of [
      "/index.html.br",
      "/index.html.br/",
      "/index.html.gz",
      "/manifest.json.br",
      "/manifest.json.gz",
      "/assets/app-abc123.js.br",
      "/assets/app-abc123.js.br/",
      "/assets/app-abc123.js.br/.",
      "/assets/app-abc123.js.gz",
      "/assets/app-abc123.js.gz/",
      "/assets/app-abc123.js.BR",
      "/assets/app-abc123.js.GZ/",
      "/assets/app-abc123.js%2ebr",
      "/assets/app-abc123.js%2ebr/",
      "/assets/app-abc123.js.br?v=1",
      "/assets/linked-sidecar.bin",
      "/nonexistent.br",
      "/nonexistent.br/",
      "/nonexistent.gz",
    ]) {
      const directRes = await httpRequest(port, directSidecar);
      expect(directRes.status, directSidecar).toBe(404);
    }
    for (const headPath of ["/assets/app-abc123.js.br", "/assets/app-abc123.js.gz/"]) {
      expect((await httpRequest(port, headPath, { method: "HEAD" })).status, headPath).toBe(404);
    }
  });

  it("does not cache a failed asset read as immutable JavaScript", async () => {
    const file = path.join(appDir, "assets", "app-abc123.js");
    await fsp.chmod(file, 0o000);
    const res = await httpRequest(port, "/assets/app-abc123.js");
    expect(res.status).toBe(500);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers.etag).toBeUndefined();
    expect(res.headers["content-type"]).toContain("text/plain");
  });

  it("applies Stage A security headers strictly to main HTML responses without leaking to assets or media routes", async () => {
    const expectedCsp = "frame-ancestors 'none'; object-src 'none'; base-uri 'none'";
    const expectDocumentHeaders = (headers: http.IncomingHttpHeaders) => {
      expect(headers["content-security-policy"]).toBe(expectedCsp);
      expect(headers["x-frame-options"]).toBe("DENY");
      expect(headers["referrer-policy"]).toBe("no-referrer");
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["cross-origin-opener-policy"]).toBeUndefined();
      expect(headers["cross-origin-resource-policy"]).toBeUndefined();
      expect(headers["cross-origin-embedder-policy"]).toBeUndefined();
      expect(headers["permissions-policy"]).toBeUndefined();
    };

    await fsp.writeFile(path.join(appDir, "standalone.html"), "<!doctype html><p>extra</p>");
    await fsp.writeFile(path.join(appDir, "app.css"), "body { color: inherit; }");
    await fsp.writeFile(path.join(appDir, "logo.svg"), "<svg></svg>");
    await fsp.writeFile(path.join(appDir, "site.webmanifest"), '{"name":"ren"}');

    const rootRes = await httpRequest(port, "/");
    expect(rootRes.status).toBe(200);
    expectDocumentHeaders(rootRes.headers);

    const indexRes = await httpRequest(port, "/index.html");
    expect(indexRes.status).toBe(200);
    expectDocumentHeaders(indexRes.headers);

    const spaRes = await httpRequest(port, "/threads/abc");
    expect(spaRes.status).toBe(200);
    expectDocumentHeaders(spaRes.headers);

    const staticHtmlRes = await httpRequest(port, "/standalone.html");
    expect(staticHtmlRes.status).toBe(200);
    expectDocumentHeaders(staticHtmlRes.headers);

    const headRoot = await httpRequest(port, "/", { method: "HEAD" });
    expect(headRoot.status).toBe(200);
    expect(headRoot.body.length).toBe(0);
    expectDocumentHeaders(headRoot.headers);

    const headSpa = await httpRequest(port, "/threads/abc", { method: "HEAD" });
    expect(headSpa.status).toBe(200);
    expect(headSpa.body.length).toBe(0);
    expectDocumentHeaders(headSpa.headers);

    const rootEtag = String(rootRes.headers["etag"]);
    for (const [reqPath, method, ifNoneMatch] of [
      ["/", "GET", rootEtag],
      ["/", "GET", `W/${rootEtag}`],
      ["/index.html", "GET", rootEtag],
      ["/threads/abc", "GET", rootEtag],
      ["/", "HEAD", rootEtag],
    ] as const) {
      const notModified = await httpRequest(port, reqPath, {
        method,
        headers: { "If-None-Match": ifNoneMatch },
      });
      expect(notModified.status).toBe(304);
      expect(notModified.body.length).toBe(0);
      expectDocumentHeaders(notModified.headers);
    }

    for (const assetPath of [
      "/assets/app-abc123.js",
      "/app.css",
      "/logo.svg",
      "/site.webmanifest",
    ]) {
      const assetRes = await httpRequest(port, assetPath);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(assetRes.headers["content-security-policy"]).toBeUndefined();
      expect(assetRes.headers["x-frame-options"]).toBeUndefined();
      expect(assetRes.headers["referrer-policy"]).toBeUndefined();
    }

    await fsp.mkdir(path.join(stateDir, "visuals"), { recursive: true });
    const visPath = path.join(stateDir, "visuals", "diagram.html");
    await fsp.writeFile(visPath, "<html><body><p>visual</p></body></html>");
    const visRes = await httpRequest(
      port,
      `/local-visual?path=${encodeURIComponent(visPath)}&token=abcdef1234`,
    );
    expect(visRes.status).toBe(200);
    expect(visRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(visRes.headers["content-security-policy"]).toBe(
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'",
    );
    expect(visRes.headers["x-frame-options"]).toBeUndefined();
    expect(visRes.headers["referrer-policy"]).toBeUndefined();

    const svgPath = path.join(imageDir, "preview.svg");
    await fsp.writeFile(svgPath, "<svg></svg>");
    const svgRes = await httpRequest(port, `/local-image?path=${encodeURIComponent(svgPath)}`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(svgRes.headers["content-security-policy"]).toBe("sandbox");
    expect(svgRes.headers["x-frame-options"]).toBeUndefined();
    expect(svgRes.headers["referrer-policy"]).toBeUndefined();
  });

  it("identifies itself as ren through /api/daemon", async () => {
    const forbidden = await httpRequest(port, "/api/daemon", {
      headers: { Origin: "https://evil.example" },
    });
    expect(forbidden.status).toBe(403);
    const probe = await httpRequest(port, "/api/daemon");
    expect(probe.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(probe.body.toString("utf8"))).toEqual({
      address: `127.0.0.1:${daemonPort}`,
    });
    expect((await httpRequest(port, "/api/daemon", { method: "PUT", body: "{}" })).status).toBe(
      405,
    );
  });

  const putVoice = (body: string, headers: Record<string, string> = {}) =>
    httpRequest(port, "/api/voice-config", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
        ...headers,
      },
      body,
    });

  const openChunkedPut = (firstChunk: string) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
    });
    const closed = new Promise<string>((resolve, reject) => {
      socket.on("close", () => resolve(received));
      socket.on("error", reject);
    });
    socket.write(
      [
        "PUT /api/voice-config HTTP/1.1",
        `Host: 127.0.0.1:${port}`,
        `Origin: http://127.0.0.1:${port}`,
        "Content-Type: application/json",
        "Transfer-Encoding: chunked",
        "",
        `${Buffer.byteLength(firstChunk).toString(16)}\r\n${firstChunk}\r\n`,
      ].join("\r\n"),
    );
    return { socket, closed };
  };

  it.each(["Content-Length", "chunked"])(
    "answers an oversized %s PUT with 413 and keeps saving",
    async (framing) => {
      const body = "x".repeat(8 * 1024 * 1024);
      const oversized = await putVoice(
        body,
        framing === "chunked" ? {} : { "Content-Length": String(body.length) },
      );
      expect(oversized.status).toBe(413);
      expect((await putVoice('{"engine":"host"}')).status).toBe(200);
    },
  );

  it("answers and hangs up on an oversized PUT that never finishes", async () => {
    const { closed } = openChunkedPut("x".repeat(300 * 1024));
    expect(await closed).toMatch(/^HTTP\/1\.1 413 /);
  });

  it("keeps saving while an unfinished PUT holds its socket open, and after it drops", async () => {
    const received = new Promise<void>((resolve) => ren.server.once("request", () => resolve()));
    const stalled = openChunkedPut('{"engine":');
    await received;
    expect((await putVoice('{"engine":"host"}')).status).toBe(200);
    expect(stalled.socket.destroyed).toBe(false);

    stalled.socket.destroy();
    await stalled.closed;
    expect((await putVoice('{"engine":"host"}')).status).toBe(200);
  });

  it("rejects malformed JSON", async () => {
    expect((await putVoice('{"engine":')).status).toBe(400);
  });

  it("serves generated avif and bmp images from local-image", async () => {
    for (const [file, type] of [
      ["gen.avif", "image/avif"],
      ["gen.bmp", "image/bmp"],
    ] as const) {
      const imagePath = path.join(imageDir, file);
      await fsp.writeFile(imagePath, "img");
      const res = await httpRequest(port, `/local-image?path=${encodeURIComponent(imagePath)}`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe(type);
      expect(res.body.toString("utf8")).toBe("img");
    }
  });

  it("enforces local-image / local-visual root and CSP guards", async () => {
    const svgPath = path.join(imageDir, "icon.svg");
    await fsp.writeFile(svgPath, "<svg></svg>");
    const svgRes = await httpRequest(port, `/local-image?path=${encodeURIComponent(svgPath)}`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers["content-security-policy"]).toBe("sandbox");
    expect(svgRes.headers["x-content-type-options"]).toBe("nosniff");

    const outsideImg = path.join(tmpRoot, "secret.png");
    await fsp.writeFile(outsideImg, "nope");
    const blockedImg = await httpRequest(
      port,
      `/local-image?path=${encodeURIComponent(outsideImg)}`,
    );
    expect(blockedImg.status).toBe(403);

    await fsp.mkdir(path.join(stateDir, "visuals"), { recursive: true });
    const visPath = path.join(stateDir, "visuals", "chart.html");
    await fsp.writeFile(visPath, "<html><body><p>hi</p></body></html>");
    const badTok = await httpRequest(
      port,
      `/local-visual?path=${encodeURIComponent(visPath)}&token=bad!`,
    );
    expect(badTok.status).toBe(400);

    const visRes = await httpRequest(
      port,
      `/local-visual?path=${encodeURIComponent(visPath)}&token=abcdef1234`,
    );
    expect(visRes.status).toBe(200);
    expect(visRes.headers["content-security-policy"]).toBe(
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'",
    );
    expect(visRes.body.toString("utf8")).toContain('var T="abcdef1234"');
  });

  it("serves a visual that caches as srcdoc with the same CSP and a fresh mount token", async () => {
    await fsp.mkdir(path.join(stateDir, "visuals"), { recursive: true });
    const visPath = path.join(stateDir, "visuals", "plan-1a2b.html");
    await fsp.writeFile(
      visPath,
      "<!DOCTYPE html><html><head></head><body><p>abcdef1234</p></body></html>",
    );
    const fetchToken = "0f0f0f0f-1111-4222-8333-444455556666";
    const res = await httpRequest(
      port,
      `/local-visual?path=${encodeURIComponent(visPath)}&token=${fetchToken}`,
    );
    const csp = String(res.headers["content-security-policy"]);
    const jsdom: string = "jsdom";
    const { JSDOM } = (await import(jsdom)) as {
      JSDOM: new (html: string) => { window: { DOMParser: unknown } };
    };
    vi.stubGlobal("DOMParser", new JSDOM("").window.DOMParser);
    const template = prepareVisualDoc(res.body.toString("utf8"), csp, fetchToken);
    expect(template).not.toBeNull();
    const html = instantiateVisualDoc(template!, "abcdef12-0000-4000-8000-000000000001");
    const directives = csp
      .split(";")
      .map((d) => d.trim())
      .filter((d) => !d.startsWith("sandbox"));
    expect(
      html.startsWith(
        `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${directives.join("; ")}">`,
      ),
    ).toBe(true);
    expect(html).toContain('var T="abcdef12-0000-4000-8000-000000000001"');
    expect(html).not.toContain(fetchToken);
    expect(html).toContain("<p>abcdef1234</p>");
  });

  it.each(["missing state", "linked visuals"])(
    "serves render_visual HTML and PNG outside the image roots with %s",
    async (layout) => {
      const link = path.join(tmpRoot, "link");
      await fsp.symlink(stateDir, link, "dir");
      const state = layout === "missing state" ? path.join(link, "new", "state") : link;
      if (layout === "linked visuals") {
        const target = path.join(tmpRoot, "exports");
        await fsp.mkdir(target);
        await fsp.symlink(target, path.join(state, "visuals"), "dir");
      }
      await ren.close();
      ren = createRenServer({ appDir, stateDir: state, allowedImageRoots: [imageDir] });
      await new Promise<void>((resolve) => ren.server.listen(0, "127.0.0.1", resolve));
      const address = ren.server.address();
      if (!address || typeof address === "string") throw new Error("Missing HTTP address");
      const bytes = Buffer.from("89504e470d0a1a0a", "hex");
      const render = createVisualTools({
        dir: () => resolveVisualsDirForHome(path.join(state, "daemon"), state),
        png: async (html) => {
          const file = html.replace(/\.html$/, ".png");
          await fsp.writeFile(file, bytes);
          return { path: file, width: 1, height: 1 };
        },
      }).find((tool) => tool.name === "render_visual");
      if (!render) throw new Error("Missing render_visual");
      const { structuredContent } = await render.execute(
        { title: "Chart", html: "<p>Chart</p>", exportPng: true },
        { agentId: "test", signal: new AbortController().signal },
      );
      const html = field(structuredContent, "path");
      const png = field(structuredContent, "pngPath");
      if (!html || !png) throw new Error("Missing export");
      const visual = await httpRequest(
        address.port,
        `/local-visual?path=${encodeURIComponent(html)}&token=abcdef1234`,
      );
      expect(visual.status).toBe(200);
      expect(visual.body.toString()).toContain("<p>Chart</p>");
      const image = (file: string) =>
        httpRequest(address.port, `/local-image?path=${encodeURIComponent(file)}`);
      const exported = await image(png);
      expect(exported.status).toBe(200);
      expect(exported.headers["content-type"]).toBe("image/png");
      expect(exported.body).toEqual(bytes);
      const outside = path.join(state, "outside.png");
      await fsp.writeFile(outside, bytes);
      const escape = path.join(path.dirname(png), "escape.png");
      await fsp.symlink(outside, escape);
      expect((await image(escape)).status).toBe(403);
    },
  );

  it("serves /local-visual only from the state directory's visuals folder", async () => {
    const renDir = path.join(stateDir, "visuals");
    const otherDir = path.join(stateDir, "other/visuals");
    await Promise.all([renDir, otherDir].map((dir) => fsp.mkdir(dir, { recursive: true })));
    const visual = (file: string) =>
      httpRequest(port, `/local-visual?path=${encodeURIComponent(file)}&token=abcdef1234`);

    await fsp.writeFile(path.join(renDir, "a.html"), "<p>ren</p>");
    await fsp.writeFile(path.join(otherDir, "b.html"), "<p>other</p>");
    const fromRen = await visual(path.join(renDir, "a.html"));
    expect(fromRen.status).toBe(200);
    expect(fromRen.headers["x-content-type-options"]).toBe("nosniff");
    expect(fromRen.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(fromRen.headers["content-security-policy"]).toContain("connect-src 'none'");
    expect(fromRen.body.toString("utf8")).toContain("<p>ren</p>");
    expect((await visual(path.join(otherDir, "b.html"))).status).toBe(403);

    await fsp.writeFile(path.join(stateDir, "loose.html"), "<p>loose</p>");
    expect((await visual(path.join(stateDir, "loose.html"))).status).toBe(403);
    expect((await visual(`${renDir}/../loose.html`)).status).toBe(403);
    await fsp.writeFile(path.join(renDir, "notes.txt"), "text");
    expect((await visual(path.join(renDir, "notes.txt"))).status).toBe(403);
    await fsp.symlink(path.join(stateDir, "loose.html"), path.join(renDir, "link.html"));
    expect((await visual(path.join(renDir, "link.html"))).status).toBe(403);

    const primaryHome = path.join(stateDir, "daemon");
    const customHome = path.join(tmpRoot, "custom-home");
    const primaryVisual = await storeVisual(
      "Primary route",
      "<p>primary-home</p>",
      resolveVisualsDirForHome(primaryHome, stateDir),
    );
    const customVisual = await storeVisual(
      "Custom route",
      "<p>custom-home</p>",
      resolveVisualsDirForHome(customHome, stateDir),
    );
    const stateDirHomeVisual = await storeVisual(
      "State dir home route",
      "<p>state-dir-home</p>",
      resolveVisualsDirForHome(stateDir, stateDir),
    );
    for (const [stored, expected] of [
      [primaryVisual, "<p>primary-home</p>"],
      [customVisual, "<p>custom-home</p>"],
      [stateDirHomeVisual, "<p>state-dir-home</p>"],
    ] as const) {
      const res = await visual(stored.path);
      expect(res.status, stored.path).toBe(200);
      expect(res.body.toString("utf8")).toContain(expected);
    }
    await fsp.mkdir(path.join(renDir, "dir.html"));
    expect((await visual(path.join(renDir, "dir.html"))).status).toBe(403);
    expect((await visual(path.join(renDir, "missing.html"))).status).toBe(404);
  });

  it("reports the daemon address it proxies to and how it runs, uncached behind the origin and method guards", async () => {
    const res = await httpRequest(port, "/api/daemon", {
      headers: { Origin: `http://127.0.0.1:${port}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body.toString("utf8"))).toEqual({ address: `127.0.0.1:${daemonPort}` });
    expect(
      (await httpRequest(port, "/api/daemon", { headers: { Origin: "https://evil.example" } }))
        .status,
    ).toBe(403);
    expect((await httpRequest(port, "/api/daemon", { method: "POST" })).status).toBe(405);

    const v6 = createRenServer({
      appDir,
      stateDir,
      daemonUrl: "ws://[::1]:6790",
      serverMode: "service",
    });
    await new Promise<void>((resolve) => v6.server.listen(0, "127.0.0.1", resolve));
    try {
      const reply = await httpRequest((v6.server.address() as net.AddressInfo).port, "/api/daemon");
      expect(JSON.parse(reply.body.toString("utf8"))).toEqual({
        address: "[::1]:6790",
        serverMode: "service",
      });
    } finally {
      await v6.close();
    }
  });

  it("serves the deployed bundle manifest uncached behind the origin and method guards", async () => {
    const manifestFile = path.join(appDir, "manifest.json");
    const manifest = {
      bundleId: "a1b2c3d-mj8k2l3x7f",
      builtAt: "2026-12-16T10:00:00.000Z",
      minNativeApi: 1,
      appVersion: "0.0.1",
    };
    const get = (headers: Record<string, string> = {}) =>
      httpRequest(port, "/api/bundle-manifest", { headers });

    const missing = await get();
    expect(missing.status).toBe(404);
    expect(missing.body.toString("utf8")).not.toContain("<div id='root'>");

    await fsp.writeFile(manifestFile, JSON.stringify(manifest));
    const res = await get({ Origin: `http://127.0.0.1:${port}` });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(JSON.parse(res.body.toString("utf8"))).toEqual(manifest);

    await fsp.writeFile(manifestFile, JSON.stringify({ ...manifest, bundleId: "next" }));
    expect(JSON.parse((await get()).body.toString("utf8"))).toMatchObject({ bundleId: "next" });

    expect((await get({ Origin: "https://evil.example" })).status).toBe(403);
    expect((await httpRequest(port, "/api/bundle-manifest", { method: "POST" })).status).toBe(405);
    expect((await httpRequest(port, "/api/bundle-manifest", { method: "HEAD" })).status).toBe(405);

    await fsp.writeFile(manifestFile, "{ nope");
    expect((await get()).status).toBe(404);
    await fsp.writeFile(manifestFile, JSON.stringify({ ...manifest, minNativeApi: "1" }));
    expect((await get()).status).toBe(404);
  });

  it("serves a fixed bundle manifest when one is given", async () => {
    const manifest = {
      bundleId: "dev-1",
      builtAt: "2026-12-16T10:00:00.000Z",
      minNativeApi: 1,
      appVersion: "0.0.1",
    };
    const fixed = createRenServer({ appDir, bundleManifest: manifest });
    await new Promise<void>((resolve) => fixed.server.listen(0, "127.0.0.1", resolve));
    try {
      await fsp.writeFile(
        path.join(appDir, "manifest.json"),
        JSON.stringify({ ...manifest, bundleId: "other" }),
      );
      const res = await httpRequest(
        (fixed.server.address() as net.AddressInfo).port,
        "/api/bundle-manifest",
      );
      expect(JSON.parse(res.body.toString("utf8"))).toEqual(manifest);
    } finally {
      await fixed.close();
    }
  });

  it("serves media from the state directory's ren uploads but never opens it outside the local roots", async () => {
    const uploadDir = path.join(stateDir, "daemon", "uploads", "upload_clip");
    await fsp.mkdir(uploadDir, { recursive: true });
    const clip = path.join(uploadDir, "Screen Recording.mp4");
    await fsp.writeFile(clip, Buffer.alloc(64, 1));
    await fsp.writeFile(path.join(uploadDir, "old.ogv"), Buffer.alloc(8, 1));
    await fsp.writeFile(path.join(uploadDir, "shot.png"), Buffer.alloc(8, 1));

    const video = await httpRequest(port, `/local-video?path=${encodeURIComponent(clip)}`, {
      headers: { Range: "bytes=0-15" },
    });
    expect(video.status).toBe(206);
    expect(video.headers["content-type"]).toBe("video/mp4");
    const ogv = await httpRequest(
      port,
      `/local-video?path=${encodeURIComponent(path.join(uploadDir, "old.ogv"))}`,
    );
    expect(ogv.headers["content-type"]).toBe("video/ogg");
    const image = await httpRequest(
      port,
      `/local-image?path=${encodeURIComponent(path.join(uploadDir, "shot.png"))}`,
    );
    expect(image.status).toBe(200);

    const attachmentDir = path.join(stateDir, "daemon", "paseo-attachments");
    await fsp.mkdir(attachmentDir, { recursive: true });
    const attachment = path.join(attachmentDir, `${"a".repeat(64)}.png`);
    await fsp.writeFile(attachment, Buffer.alloc(8, 1));
    expect(
      (await httpRequest(port, `/local-image?path=${encodeURIComponent(attachment)}`)).status,
    ).toBe(200);
    expect(
      (
        await httpRequest(port, "/api/open-local", {
          method: "POST",
          headers: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" },
          body: JSON.stringify({ path: attachment }),
        })
      ).status,
    ).toBe(403);

    const outside = path.join(stateDir, "daemon", "clip.mp4");
    await fsp.writeFile(outside, Buffer.alloc(8, 1));
    expect(
      (await httpRequest(port, `/local-video?path=${encodeURIComponent(outside)}`)).status,
    ).toBe(403);

    const open = await httpRequest(port, "/api/open-local", {
      method: "POST",
      headers: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path: clip }),
    });
    expect(open.status).toBe(403);
    expect(openCalls).toEqual([]);
  });

  it("streams /local-video with byte ranges, HEAD, and the local root guard", async () => {
    const videoPath = path.join(imageDir, "clip.mp4");
    const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
    await fsp.writeFile(videoPath, bytes);
    const url = `/local-video?path=${encodeURIComponent(videoPath)}`;

    const full = await httpRequest(port, url, { headers: { "Accept-Encoding": "gzip, br" } });
    expect(full.status).toBe(200);
    expect(full.headers["content-type"]).toBe("video/mp4");
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(full.headers["content-length"]).toBe("4096");
    expect(full.headers["content-encoding"]).toBeUndefined();
    expect(full.headers["cache-control"]).toContain("no-transform");
    expect(full.headers["x-content-type-options"]).toBe("nosniff");
    expect(full.body.equals(bytes)).toBe(true);

    const partial = await httpRequest(port, url, { headers: { Range: "bytes=100-199" } });
    expect(partial.status).toBe(206);
    expect(partial.headers["content-range"]).toBe("bytes 100-199/4096");
    expect(partial.headers["content-length"]).toBe("100");
    expect(partial.body.equals(bytes.subarray(100, 200))).toBe(true);

    const open = await httpRequest(port, url, { headers: { Range: "bytes=4000-" } });
    expect(open.status).toBe(206);
    expect(open.headers["content-range"]).toBe("bytes 4000-4095/4096");
    expect(open.body.equals(bytes.subarray(4000))).toBe(true);

    const suffix = await httpRequest(port, url, { headers: { Range: "bytes=-96" } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers["content-range"]).toBe("bytes 4000-4095/4096");
    expect(suffix.body.equals(bytes.subarray(4000))).toBe(true);

    const unsatisfiable = await httpRequest(port, url, { headers: { Range: "bytes=5000-6000" } });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers["content-range"]).toBe("bytes */4096");

    const satisfiableMultipart = await httpRequest(port, url, {
      headers: { Range: "bytes=0-1,5000-" },
    });
    expect(satisfiableMultipart.status).toBe(200);
    expect(satisfiableMultipart.body.equals(bytes)).toBe(true);

    const otherUnit = await httpRequest(port, url, { headers: { Range: "items=0-1" } });
    expect(otherUnit.status).toBe(200);
    expect(otherUnit.body.length).toBe(4096);

    const head = await httpRequest(port, url, { method: "HEAD", headers: { Range: "bytes=0-9" } });
    expect(head.status).toBe(206);
    expect(head.headers["content-length"]).toBe("10");
    expect(head.body.length).toBe(0);

    const webmPath = path.join(imageDir, "clip.webm");
    await fsp.writeFile(webmPath, "webm");
    const webm = await httpRequest(port, `/local-video?path=${encodeURIComponent(webmPath)}`);
    expect(webm.headers["content-type"]).toBe("video/webm");

    const traversal = await httpRequest(
      port,
      `/local-video?path=${encodeURIComponent(`${imageDir}/../secret.mp4`)}`,
    );
    await fsp.writeFile(path.join(tmpRoot, "secret.mp4"), "nope");
    const outside = await httpRequest(
      port,
      `/local-video?path=${encodeURIComponent(`${imageDir}/../secret.mp4`)}`,
    );
    expect(traversal.status).toBe(404);
    expect(outside.status).toBe(403);

    await fsp.symlink(path.join(tmpRoot, "secret.mp4"), path.join(imageDir, "link.mp4"));
    const symlinked = await httpRequest(
      port,
      `/local-video?path=${encodeURIComponent(path.join(imageDir, "link.mp4"))}`,
    );
    expect(symlinked.status).toBe(403);

    const notVideo = path.join(imageDir, "notes.txt");
    await fsp.writeFile(notVideo, "text");
    const wrongType = await httpRequest(port, `/local-video?path=${encodeURIComponent(notVideo)}`);
    expect(wrongType.status).toBe(403);

    const post = await httpRequest(port, url, { method: "POST" });
    expect(post.status).toBe(405);
  });

  it("answers a clean 500 when the video can't be read before the first byte", async () => {
    const videoPath = path.join(imageDir, "locked.mp4");
    await fsp.writeFile(videoPath, Buffer.alloc(2048, 1));
    await fsp.chmod(videoPath, 0o000);
    try {
      const res = await httpRequest(port, `/local-video?path=${encodeURIComponent(videoPath)}`, {
        headers: { Range: "bytes=0-9" },
      });
      expect(res.status).toBe(500);
      expect(res.headers["content-type"]).toBe("text/plain; charset=utf-8");
      expect(res.headers["content-length"]).toBe(String(res.body.length));
      expect(res.headers["content-range"]).toBeUndefined();
      expect(res.headers["accept-ranges"]).toBeUndefined();
      expect(res.body.toString()).toBe("Internal error");
    } finally {
      await fsp.chmod(videoPath, 0o644);
    }
  });

  const truncatedVideo = async (size: number) => {
    const file = path.join(imageDir, "changing.mp4");
    await fsp.writeFile(file, Buffer.alloc(100));
    const open = fs.createReadStream;
    const spy = vi.spyOn(fs, "createReadStream").mockImplementationOnce((name, options) => {
      fs.truncateSync(file, size);
      return open(name, options);
    });
    try {
      return await httpRequest(port, `/local-video?path=${encodeURIComponent(file)}`, {
        headers: { Range: "bytes=50-99", Connection: "close" },
      });
    } finally {
      spy.mockRestore();
    }
  };

  it("answers 500 if the requested video range disappears before open", async () => {
    const res = await truncatedVideo(50);
    expect(res.status).toBe(500);
    expect(res.headers["content-range"]).toBeUndefined();
    expect(res.body.toString()).toBe("Internal error");
  });

  it("aborts an incomplete video response after sending part of the range", async () => {
    const finished = new Promise<boolean>((resolve) => {
      ren.server.once("request", (_req, res) =>
        res.once("close", () => resolve(res.writableFinished)),
      );
    });
    await expect(truncatedVideo(75)).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(await finished).toBe(false);
  });

  it("never opens a video stream once the client hangs up during the lookup", async () => {
    const videoPath = path.join(imageDir, "late.mp4");
    await fsp.writeFile(videoPath, Buffer.alloc(2048));
    const realVideo = await fsp.realpath(videoPath);
    const closed = new Promise<void>((resolve) => {
      ren.server.once("request", (_req, res) => res.once("close", resolve));
    });
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const realStat = fsp.stat.bind(fsp);
    const lookup = gate.promise.then(() => realStat(realVideo));
    const statSpy = vi.spyOn(fsp, "stat").mockImplementation((file: fs.PathLike) => {
      if (String(file) !== realVideo) return realStat(file);
      reached.resolve();
      return lookup;
    });
    const streamSpy = vi.spyOn(fs, "createReadStream");
    try {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: `/local-video?path=${encodeURIComponent(videoPath)}`,
      });
      req.on("error", () => {});
      req.end();
      await reached.promise;
      req.destroy();
      await closed;
      gate.resolve();
      await lookup;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(streamSpy).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      statSpy.mockRestore();
      streamSpy.mockRestore();
    }
  });

  it("opens and reveals local paths through the injected opener only inside allowed roots", async () => {
    const origin = `http://127.0.0.1:${port}`;
    const post = (body: unknown, headers: Record<string, string> = { Origin: origin }) =>
      httpRequest(port, "/api/open-local", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const filePath = path.join(imageDir, "report.md");
    await fsp.writeFile(filePath, "# hi");
    const realImageDir = await fsp.realpath(imageDir);
    const realFile = path.join(realImageDir, "report.md");

    expect((await post({ path: filePath })).status).toBe(200);
    expect((await post({ path: filePath, reveal: true })).status).toBe(200);
    expect((await post({ path: imageDir, reveal: true })).status).toBe(200);
    expect(openCalls).toEqual([[realFile], ["-R", realFile], ["-R", realImageDir]]);

    expect((await post({ path: imageDir })).status).toBe(403);
    expect((await post({ path: path.join(imageDir, "missing.md") })).status).toBe(404);
    expect((await post({ path: "report.md" })).status).toBe(400);
    expect((await post({})).status).toBe(400);

    await fsp.writeFile(path.join(tmpRoot, "secret.md"), "nope");
    expect((await post({ path: `${imageDir}/../secret.md` })).status).toBe(403);
    await fsp.symlink(path.join(tmpRoot, "secret.md"), path.join(imageDir, "escape.md"));
    expect((await post({ path: path.join(imageDir, "escape.md"), reveal: true })).status).toBe(403);

    expect((await post({ path: filePath }, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ path: filePath }, {})).status).toBe(403);
    expect((await post({ path: filePath }, { Origin: `https://127.0.0.1:${port}` })).status).toBe(
      403,
    );
    expect(
      (await post({ path: filePath }, { Origin: origin, "X-Forwarded-Proto": "https" })).status,
    ).toBe(403);
    expect(
      (await post({ path: filePath }, { Origin: origin, "Content-Type": "text/plain" })).status,
    ).toBe(415);
    expect(
      (
        await post(
          { path: filePath },
          { Origin: origin, "Content-Type": "application/json; charset=utf-8" },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await post(
          { path: filePath },
          { Origin: `https://127.0.0.1:${port}`, "X-Forwarded-Proto": "https" },
        )
      ).status,
    ).toBe(200);
    expect((await httpRequest(port, "/api/open-local")).status).toBe(405);
    const malformed = await httpRequest(port, "/api/open-local", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: "{",
    });
    expect(malformed.status).toBe(400);
    expect(openCalls).toHaveLength(5);
  });

  it("refuses to open executable or launchable files but still reveals them", async () => {
    const origin = `http://127.0.0.1:${port}`;
    const post = (body: unknown) =>
      httpRequest(port, "/api/open-local", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify(body),
      });
    const realImageDir = await fsp.realpath(imageDir);
    const script = path.join(imageDir, "build");
    await fsp.writeFile(script, "#!/bin/sh\necho hi\n");
    await fsp.chmod(script, 0o755);
    const launchers = ["run.command", "Tool.WORKFLOW", "notes.webloc", "setup.sh"];
    for (const name of launchers) await fsp.writeFile(path.join(imageDir, name), "x");

    for (const name of ["build", ...launchers]) {
      const opened = await post({ path: path.join(imageDir, name) });
      expect(opened.status).toBe(403);
      expect(opened.body.toString()).toContain("Reveal in Finder");
      expect((await post({ path: path.join(imageDir, name), reveal: true })).status).toBe(200);
    }
    expect(openCalls).toEqual(
      ["build", ...launchers].map((name) => ["-R", path.join(realImageDir, name)]),
    );
  });

  it("forwards the last /ws reply but releases the tunnel if the daemon stays open", async () => {
    daemonServer.removeAllListeners("upgrade");
    const upgraded = once(daemonServer, "upgrade");
    const client = net.connect(port, "127.0.0.1");
    client.write(
      "GET /ws HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
    const [, daemon] = (await upgraded) as [http.IncomingMessage, net.Socket];
    try {
      daemon.resume();
      let reply = "";
      client.on("data", (chunk) => {
        reply += chunk.toString();
      });
      const ended = once(daemon, "end");
      const closed = once(client, "close", { signal: AbortSignal.timeout(3000) });
      client.end();
      await ended;
      daemon.write("last reply");
      await closed;
      expect(reply).toBe("last reply");
    } finally {
      daemon.destroy();
      client.destroy();
    }
  });

  it("proxies same-origin /ws upgrades, strips Origin, rejects bad upgrades, and closes active tunnels on shutdown", async () => {
    const rawUpgrade = (
      reqPath: string,
      extraHeaders: string[],
      keepOpen = false,
    ): Promise<{ data: string; socket: net.Socket }> =>
      new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1");
        let received = "";
        socket.on("connect", () => {
          socket.write(
            [
              `GET ${reqPath} HTTP/1.1`,
              `Host: 127.0.0.1:${port}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              ...extraHeaders,
              "",
              "",
            ].join("\r\n"),
          );
        });
        socket.on("data", (chunk) => {
          received += chunk.toString("utf8");
          if (received.includes("101 Switching Protocols") && !received.includes("echo:ping")) {
            socket.write("ping");
          }
          if (received.includes("echo:ping")) {
            if (!keepOpen) socket.end();
            resolve({ data: received, socket });
          }
        });
        socket.on("close", () => resolve({ data: received, socket }));
        socket.on("error", reject);
      });

    const ok = await rawUpgrade("/ws", [`Origin: http://127.0.0.1:${port}`], true);
    expect(ok.data).toContain("101 Switching Protocols");
    expect(ok.data).toContain("echo:ping");
    expect(lastDaemonUpgradeHeaders?.origin).toBeUndefined();
    expect(lastDaemonUpgradeHeaders?.host).toBe(`127.0.0.1:${daemonPort}`);

    const crossOrigin = await rawUpgrade("/ws", ["Origin: https://evil.example"]);
    expect(crossOrigin.data).toBe("");

    for (const wrongPath of ["/other", "/ws/other"]) {
      expect((await rawUpgrade(wrongPath, [`Origin: http://127.0.0.1:${port}`])).data).toBe("");
    }

    const closedPromise = new Promise<void>((resolve) => ok.socket.once("close", resolve));
    await ren.close();
    await closedPromise;
  });
});

describe("parseByteRange", () => {
  it("reads single ranges, clamps the end, and flags ranges past the end", () => {
    expect(parseByteRange(undefined, 100)).toBeNull();
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-500", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=50-", 100)).toEqual({ start: 50, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-500", 100)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 100)).toBe("unsatisfiable");
  });

  it("matches the unit case-insensitively", () => {
    expect(parseByteRange("Bytes=1-2", 100)).toEqual({ start: 1, end: 2 });
    expect(parseByteRange("BYTES=-10", 100)).toEqual({ start: 90, end: 99 });
  });

  it("flags malformed byte ranges and ignores other units and multi-part ranges", () => {
    expect(parseByteRange("bytes=9-0", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=abc-def", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-1,5-6", 100)).toBeNull();
    expect(parseByteRange("bytes=0-1, 500-", 100)).toBeNull();
    expect(parseByteRange("items=0-1", 100)).toBeNull();
  });

  it("flags multi-part ranges with a malformed part or nothing satisfiable", () => {
    expect(parseByteRange("bytes=abc,def", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-1,x", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-1,9-0", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-1,", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=500-,600-", 100)).toBe("unsatisfiable");
  });
});

describe("parseCliArgs", () => {
  it("binds loopback on 5173 by default", () => {
    expect(parseCliArgs([])).toEqual({ host: "127.0.0.1", port: 5173, appDir: undefined });
  });

  it("reads --host, --port, and --appDir", () => {
    expect(parseCliArgs(["--host", "0.0.0.0", "--port", "8080", "--appDir", "dist"])).toEqual({
      host: "0.0.0.0",
      port: 8080,
      appDir: path.resolve("dist"),
    });
  });

  it("falls back to 5173 for an invalid port", () => {
    expect(parseCliArgs(["--port", "nope"]).port).toBe(5173);
  });
});
