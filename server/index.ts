import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { BUNDLE_MANIFEST_FILE } from "../src/lib/platform/bundleManifest.ts";
import {
  buildAllowedHosts,
  DEFAULT_DAEMON_URL,
  isAllowedHost,
  isCompressibleContentType,
  parseDaemonTarget,
  resolveDaemonUrl,
  resolveServerMode,
  IMAGE_MIME,
  hasAllowedOrigin,
  matchOriginFormPath,
  parseOriginFormUrl,
  selectContentEncoding,
  sendCompressed,
} from "./httpUtils.ts";
import { canonicalPath, formatHost, parsePort, resolveStateDir } from "./layout.ts";
import { field } from "./json.ts";
import { isInsideDir } from "./fsAtomic.ts";
import { createLocalRoutes, type LocalRoutesOptions } from "./localRoutes.ts";
import {
  isPrecompressibleAsset,
  isPrecompressedSidecarPath,
  normalizeDistRelPath,
  PRECOMPRESS_MIN_BYTES,
} from "./precompress.ts";

const DOCUMENT_CSP = "frame-ancestors 'none'; object-src 'none'; base-uri 'none'";
const CACHE_CONTROL_NO_CACHE = "no-cache";
const CACHE_CONTROL_PUBLIC_ASSET = "public, max-age=86400";
const CACHE_CONTROL_IMMUTABLE_ASSET = "public, max-age=31536000, immutable";
const TUNNEL_CLOSE_GRACE_MS = 1000;

function resolveStaticCacheControl(normalizedRelPath: string, isHtmlDocument: boolean): string {
  if (isHtmlDocument || normalizedRelPath === BUNDLE_MANIFEST_FILE) {
    return CACHE_CONTROL_NO_CACHE;
  }
  if (normalizedRelPath.startsWith("assets/")) {
    return CACHE_CONTROL_IMMUTABLE_ASSET;
  }
  return CACHE_CONTROL_PUBLIC_ASSET;
}

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ...IMAGE_MIME,
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

interface RenServerOptions extends LocalRoutesOptions {
  allowedHosts?: readonly string[];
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
    !matchOriginFormPath(req.url, "/ws") ||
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
  let closeTimer: NodeJS.Timeout | undefined;
  const cleanup = () => {
    clearTimeout(closeTimer);
    activeSockets.delete(socket);
    activeSockets.delete(upstream);
    if (!socket.destroyed) socket.destroy();
    if (!upstream.destroyed) upstream.destroy();
  };

  socket.on("error", cleanup);
  upstream.on("error", cleanup);
  socket.once("end", () => {
    closeTimer = setTimeout(cleanup, TUNNEL_CLOSE_GRACE_MS).unref();
  });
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

async function resolvePrecompressedFile(
  appRoot: string,
  filePath: string,
  sourceSize: number,
  sourceMtimeMs: number,
  encoding: "br" | "gzip",
) {
  const candidate = `${filePath}.${encoding === "br" ? "br" : "gz"}`;
  if (!isInsideDir(candidate, appRoot)) return null;
  try {
    const real = await fsp.realpath(candidate);
    if (!isInsideDir(real, appRoot)) return null;
    const stat = await fsp.stat(real);
    if (!stat.isFile() || stat.size >= sourceSize || stat.mtimeMs < sourceMtimeMs) {
      return null;
    }
    return { filePath: real, size: stat.size };
  } catch {
    return null;
  }
}

async function trySendPrecompressed(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  appRoot: string,
  filePath: string,
  allowPrecompressedSidecar: boolean,
  stat: { size: number; mtimeMs: number },
  mime: string,
  etag: string,
): Promise<boolean> {
  if (
    !allowPrecompressedSidecar ||
    !isCompressibleContentType(mime) ||
    stat.size < PRECOMPRESS_MIN_BYTES
  ) {
    return false;
  }
  const encoding = selectContentEncoding(req.headers["accept-encoding"]);
  if (!encoding) return false;
  const precompressed = await resolvePrecompressedFile(
    appRoot,
    filePath,
    stat.size,
    stat.mtimeMs,
    encoding,
  );
  if (!precompressed) return false;
  if (req.method === "HEAD") {
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Encoding", encoding);
    res.setHeader("ETag", `W/${etag}`);
    res.setHeader("Content-Length", precompressed.size);
    res.end();
    return true;
  }
  let body: Buffer;
  try {
    body = await fsp.readFile(precompressed.filePath);
  } catch {
    return false;
  }
  res.setHeader("Vary", "Accept-Encoding");
  res.setHeader("Content-Encoding", encoding);
  res.setHeader("ETag", `W/${etag}`);
  res.setHeader("Content-Length", body.length);
  res.end(body);
  return true;
}

async function resolveStaticFile(appRoot: string, pathname: string) {
  const tryFile = async (rel: string, isIndex: boolean) => {
    const candidate = path.resolve(appRoot, rel);
    if (
      !isInsideDir(candidate, appRoot) ||
      isPrecompressedSidecarPath(path.relative(appRoot, candidate))
    ) {
      return null;
    }
    try {
      const real = await fsp.realpath(candidate);
      if (!isInsideDir(real, appRoot) || isPrecompressedSidecarPath(path.relative(appRoot, real))) {
        return null;
      }
      const stat = await fsp.stat(real);
      if (!stat.isFile()) return null;
      return { filePath: real, isIndex, stat };
    } catch {
      return null;
    }
  };

  const trimmed = pathname.replace(/^\/+/, "");
  if (!trimmed) {
    return tryFile("index.html", true);
  }
  if (isPrecompressedSidecarPath(path.relative(appRoot, path.resolve(appRoot, trimmed)))) {
    return null;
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
    options.allowedHosts ?? buildAllowedHosts(os.hostname(), process.env.REN_ALLOWED_HOSTS);
  const localRoutes = createLocalRoutes({ ...options, stateDir, appDir: appRoot });

  const serveStatic = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.end("Method not allowed");
      return;
    }

    const parsed = parseOriginFormUrl(req.url || "/");
    if (!parsed) {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }

    let pathname: string;
    try {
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
      const { stat } = resolved;
      const ext = path.extname(resolved.filePath).toLowerCase();
      const mime = STATIC_MIME[ext] ?? "application/octet-stream";
      const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
      const isHtmlDocument = resolved.isIndex || ext === ".html";
      const normalizedRelPath = normalizeDistRelPath(path.relative(appRoot, resolved.filePath));
      const allowPrecompressedSidecar =
        !resolved.isIndex && isPrecompressibleAsset(normalizedRelPath);

      res.setHeader("Content-Type", mime);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("ETag", etag);
      res.setHeader("Cache-Control", resolveStaticCacheControl(normalizedRelPath, isHtmlDocument));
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

      if (
        await trySendPrecompressed(
          req,
          res,
          appRoot,
          resolved.filePath,
          allowPrecompressedSidecar,
          stat,
          mime,
          etag,
        )
      ) {
        return;
      }

      sendCompressed(res, await fsp.readFile(resolved.filePath));
    } catch {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.removeHeader("ETag");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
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
      port = parsePort(next, { allowZero: true }) ?? 5173;
      i++;
    } else if (arg === "--appDir" && next) {
      appDir = path.resolve(next);
      i++;
    }
  }

  return {
    host,
    port,
    ...(appDir !== undefined ? { appDir } : {}),
  };
}

if (import.meta.main) {
  const cfg = parseCliArgs(process.argv.slice(2));
  let daemonUrl: string;
  try {
    daemonUrl = resolveDaemonUrl(process.env);
  } catch (err) {
    console.error(`ren: REN_DAEMON_URL ${field(err, "message")}`);
    process.exit(1);
  }
  const { server, close } = createRenServer({
    ...(cfg.appDir !== undefined ? { appDir: cfg.appDir } : {}),
    daemonUrl,
    serverMode: resolveServerMode(process.env),
    voiceLiveLog: (event) => {
      if (event.event === "client_close" && event.code === 1000) return;
      console.warn(`[voice-live] ${JSON.stringify(event)}`);
    },
  });

  server.listen(cfg.port, cfg.host, () => {
    const addr = server.address();
    const shownPort = typeof addr === "object" && addr ? addr.port : cfg.port;
    console.log(
      `ren server listening on http://${formatHost(cfg.host)}:${shownPort} (${daemonUrl})`,
    );
  });

  const shutdown = () => {
    void close()
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
