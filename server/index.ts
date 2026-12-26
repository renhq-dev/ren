import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
  buildAllowedDevHosts,
  DEFAULT_DAEMON_URL,
  isAllowedHost,
  isCompressibleContentType,
  parseDaemonTarget,
  resolveDaemonUrl,
  resolveServerMode,
} from "./devServer.ts";
import { hasAllowedOrigin, sendCompressed } from "./httpUtils.ts";
import { canonicalPath, formatHost, resolveStateDir } from "./layout.ts";
import { isInsideDir } from "./localMediaRoutes.ts";
import { createLocalRoutes, type LocalRoutesOptions } from "./localRoutes.ts";

const DOCUMENT_CSP = "frame-ancestors 'none'; object-src 'none'; base-uri 'none'";

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

interface RenServerOptions extends LocalRoutesOptions {
  allowedHosts?: readonly string[];
}

function isOriginFormUrl(rawUrl: string | undefined): rawUrl is string {
  return (
    typeof rawUrl === "string" &&
    rawUrl.startsWith("/") &&
    !/^\/[/\\]/.test(rawUrl) &&
    !/[\r\n]/.test(rawUrl)
  );
}

function isWsPath(rawUrl: string | undefined): boolean {
  if (!isOriginFormUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    return parsed.origin === "http://localhost" && parsed.pathname === "/ws";
  } catch {
    return false;
  }
}

function stripWeakPrefix(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
}

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const target = stripWeakPrefix(etag);
  return header
    .split(",")
    .map((part) => stripWeakPrefix(part.trim()))
    .some((candidate) => candidate === target);
}

function tuneTunnelSocket(sock: Duplex): void {
  if (sock instanceof net.Socket) {
    sock.setTimeout(0);
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 0);
  }
}

function proxyWebSocketUpgrade(
  req: http.IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: { host: string; port: number },
  allowedHosts: readonly string[],
  activeSockets: Set<Duplex>,
): void {
  if (
    req.method !== "GET" ||
    !isAllowedHost(req.headers.host, allowedHosts) ||
    !isWsPath(req.url) ||
    !hasAllowedOrigin(req)
  ) {
    socket.destroy();
    return;
  }

  tuneTunnelSocket(socket);
  const upstream = net.connect(target.port, target.host);
  tuneTunnelSocket(upstream);
  activeSockets.add(socket);
  activeSockets.add(upstream);
  const cleanup = () => {
    activeSockets.delete(socket);
    activeSockets.delete(upstream);
    if (!socket.destroyed) socket.destroy();
    if (!upstream.destroyed) upstream.destroy();
  };

  socket.on("error", cleanup);
  upstream.on("error", cleanup);
  socket.on("close", cleanup);
  upstream.on("close", cleanup);

  upstream.on("connect", () => {
    const lines = [`${req.method || "GET"} ${req.url || "/ws"} HTTP/1.1`];
    const rawHeaders = req.rawHeaders;
    for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
      const key = rawHeaders.at(i);
      const value = rawHeaders.at(i + 1);
      if (key === undefined || value === undefined) continue;
      const lower = key.toLowerCase();
      if (lower === "origin" || lower === "host") continue;
      lines.push(`${key}: ${value}`);
    }
    lines.push(`Host: ${formatHost(target.host)}:${target.port}`);
    lines.push("", "");
    upstream.write(lines.join("\r\n"));
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
}

async function resolveStaticFile(
  appRoot: string,
  pathname: string,
): Promise<{ filePath: string; isIndex: boolean } | null> {
  const tryFile = async (rel: string, isIndex: boolean) => {
    const candidate = path.resolve(appRoot, rel);
    if (!isInsideDir(candidate, appRoot)) return null;
    try {
      const real = await fsp.realpath(candidate);
      if (!isInsideDir(real, appRoot)) return null;
      const stat = await fsp.stat(real);
      if (!stat.isFile()) return null;
      return { filePath: real, isIndex };
    } catch {
      return null;
    }
  };

  const trimmed = pathname.replace(/^\/+/, "");
  if (!trimmed) {
    return tryFile("index.html", true);
  }
  const direct = await tryFile(trimmed, trimmed === "index.html");
  if (direct) return direct;

  if (pathname.startsWith("/assets/") || path.extname(trimmed)) {
    return null;
  }
  return tryFile("index.html", true);
}

export function createRenServer(options: RenServerOptions = {}): {
  server: http.Server;
  close: () => Promise<void>;
} {
  const stateDir = options.stateDir ?? resolveStateDir(process.env, os.homedir());
  const appRoot = canonicalPath(options.appDir ?? path.join(stateDir, "app"));
  const daemonTarget = parseDaemonTarget(options.daemonUrl ?? DEFAULT_DAEMON_URL);
  const allowedHosts =
    options.allowedHosts ?? buildAllowedDevHosts(os.hostname(), process.env.REN_ALLOWED_HOSTS);
  const localRoutes = createLocalRoutes({ ...options, stateDir, appDir: appRoot });

  const serveStatic = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.end("Method not allowed");
      return;
    }

    const rawUrl = req.url || "/";
    if (!isOriginFormUrl(rawUrl)) {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }

    let pathname: string;
    try {
      const parsed = new URL(rawUrl, "http://localhost");
      if (parsed.origin !== "http://localhost") {
        res.statusCode = 400;
        res.end("Bad request");
        return;
      }
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }

    if (pathname.includes("\0")) {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }

    const resolved = await resolveStaticFile(appRoot, pathname);
    if (!resolved) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }

    try {
      const stat = await fsp.stat(resolved.filePath);
      const ext = path.extname(resolved.filePath).toLowerCase();
      const mime = STATIC_MIME[ext] ?? "application/octet-stream";
      const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
      const isHtmlDocument = resolved.isIndex || ext === ".html";
      const relPath = path.relative(appRoot, resolved.filePath);
      const isHashedAsset = !isHtmlDocument && relPath.startsWith(`assets${path.sep}`);

      res.setHeader("Content-Type", mime);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("ETag", etag);
      res.setHeader(
        "Cache-Control",
        isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
      );
      if (isHtmlDocument) {
        res.setHeader("Content-Security-Policy", DOCUMENT_CSP);
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Referrer-Policy", "no-referrer");
      }

      if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
        if (isCompressibleContentType(mime)) res.setHeader("Vary", "Accept-Encoding");
        res.statusCode = 304;
        res.end();
        return;
      }

      sendCompressed(res, await fsp.readFile(resolved.filePath));
    } catch {
      res.statusCode = 500;
      res.end("Internal error");
    }
  };

  const activeWsSockets = new Set<Duplex>();
  const server = http.createServer((req, res) => {
    if (!isAllowedHost(req.headers.host, allowedHosts)) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }
    localRoutes.middleware(req, res, () => {
      void serveStatic(req, res);
    });
  });

  server.on("upgrade", (req, socket, head) => {
    if (localRoutes.upgrade(req, socket, head, allowedHosts)) return;
    proxyWebSocketUpgrade(req, socket, head, daemonTarget, allowedHosts, activeWsSockets);
  });

  let closePromise: Promise<void> | null = null;
  const close = () => {
    if (closePromise) return closePromise;
    closePromise = new Promise<void>((resolve, reject) => {
      localRoutes.close();
      for (const s of activeWsSockets) s.destroy();
      activeWsSockets.clear();
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections();
    });
    return closePromise;
  };

  return { server, close };
}

export function parseCliArgs(argv: readonly string[]): {
  host: string;
  port: number;
  appDir?: string;
} {
  let host = "127.0.0.1";
  let port = 5173;
  let appDir: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--host" && next) {
      host = next;
      i++;
    } else if (arg === "--port" && next) {
      const parsedPort = /^(?:0|[1-9]\d*)$/.test(next) ? Number(next) : Number.NaN;
      port =
        Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 5173;
      i++;
    } else if (arg === "--appDir" && next) {
      appDir = path.resolve(next);
      i++;
    }
  }

  return {
    host,
    port: Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 5173,
    ...(appDir !== undefined ? { appDir } : {}),
  };
}

if (import.meta.main) {
  const cfg = parseCliArgs(process.argv.slice(2));
  let daemonUrl: string;
  try {
    daemonUrl = resolveDaemonUrl(process.env);
  } catch (err) {
    console.error(`ren: REN_DAEMON_URL ${(err as Error).message}`);
    process.exit(1);
  }
  const { server, close } = createRenServer({
    ...(cfg.appDir !== undefined ? { appDir: cfg.appDir } : {}),
    daemonUrl,
    serverMode: resolveServerMode(process.env),
  });

  server.listen(cfg.port, cfg.host, () => {
    const addr = server.address();
    const shownPort = typeof addr === "object" && addr ? addr.port : cfg.port;
    console.log(
      `ren server listening on http://${formatHost(cfg.host)}:${shownPort} (${daemonUrl})`,
    );
  });

  const shutdown = () => {
    void close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
