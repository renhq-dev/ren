import type http from "node:http";
import type { TLSSocket } from "node:tls";
import zlib from "node:zlib";
import {
  forwardedScheme,
  isAllowedSameOrigin,
  isCompressibleContentType,
  isLoopbackAddress,
  isLoopbackHostHeader,
  isStrictSameOrigin,
  selectContentEncoding,
} from "../src/lib/platform/devServer.ts";
import { writeAtomic } from "./fsAtomic.ts";

const OVERSIZED_DISCARD_MS = 1000;
const MIN_COMPRESS_BYTES = 1024;
const BROTLI_OPTIONS: zlib.BrotliOptions = {
  params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
};

export type HttpMiddleware = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  next: () => void,
) => void;

class PayloadTooLargeError extends Error {
  constructor() {
    super("Payload too large");
  }
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (req.destroyed) {
      reject(new Error("Request aborted"));
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let discardTimer: NodeJS.Timeout | undefined;
    const rejectOversized = () => reject(new PayloadTooLargeError());
    const discardRest = () => {
      chunks.length = 0;
      discardTimer = setTimeout(rejectOversized, OVERSIZED_DISCARD_MS);
      discardTimer.unref();
    };
    if (Number(req.headers["content-length"]) > maxBytes) discardRest();
    req.on("data", (chunk: Buffer) => {
      if (discardTimer) return;
      total += chunk.length;
      if (total > maxBytes) discardRest();
      else chunks.push(chunk);
    });
    req.on("end", () => {
      clearTimeout(discardTimer);
      if (discardTimer) {
        rejectOversized();
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      clearTimeout(discardTimer);
      reject(err);
    });
    req.on("close", () => {
      clearTimeout(discardTimer);
      reject(new Error("Request aborted"));
    });
  });
}

export async function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  return JSON.parse((await readBody(req, maxBytes)).toString("utf8"));
}

export function abortOnClose(res: http.ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

export function hasAllowedOrigin(req: http.IncomingMessage): boolean {
  return isAllowedSameOrigin(req.headers.origin, req.headers.host);
}

function requestScheme(req: http.IncomingMessage): "http" | "https" {
  if ((req.socket as TLSSocket).encrypted) return "https";
  return forwardedScheme(req.headers["x-forwarded-proto"]) ?? "http";
}

export function hasStrictOrigin(req: http.IncomingMessage): boolean {
  return isStrictSameOrigin(req.headers.origin, req.headers.host, requestScheme(req));
}

const PROXY_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "tailscale-user-login",
] as const;

export function isLocalRequest(req: http.IncomingMessage): boolean {
  return (
    isLoopbackAddress(req.socket.remoteAddress) &&
    isLoopbackHostHeader(req.headers.host) &&
    PROXY_HEADERS.every((name) => req.headers[name] === undefined)
  );
}

export function isJsonContentType(header: string | undefined): boolean {
  return (header ?? "").split(";")[0].trim().toLowerCase() === "application/json";
}

export function sendText(res: http.ServerResponse, statusCode: number, body: string): void {
  res.statusCode = statusCode;
  res.end(body);
}

export function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  sendCompressed(res, JSON.stringify(body));
}

export function sendCompressed(res: http.ServerResponse, body: string | Buffer): void {
  const { req } = res;
  const raw = typeof body === "string" ? Buffer.from(body) : body;
  res.setHeader("Content-Length", raw.length);
  if (
    (req.method !== "GET" && req.method !== "HEAD") ||
    !isCompressibleContentType(res.getHeader("content-type"))
  ) {
    res.end(raw);
    return;
  }
  res.setHeader("Vary", "Accept-Encoding");
  const encoding =
    raw.length >= MIN_COMPRESS_BYTES ? selectContentEncoding(req.headers["accept-encoding"]) : null;
  if (!encoding) {
    res.end(raw);
    return;
  }
  if (req.method === "HEAD") {
    res.removeHeader("Content-Length");
    res.end();
    return;
  }
  const finish = (err: Error | null, compressed: Buffer) => {
    if (res.writableEnded || res.destroyed) return;
    if (err) {
      res.end(raw);
      return;
    }
    const etag = res.getHeader("etag");
    if (typeof etag === "string") res.setHeader("ETag", `W/${etag}`);
    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Content-Length", compressed.length);
    res.end(compressed);
  };
  if (encoding === "br") zlib.brotliCompress(raw, BROTLI_OPTIONS, finish);
  else zlib.gzip(raw, finish);
}

export function sendBodyError(res: http.ServerResponse, err: unknown, message: string): void {
  if (res.writableEnded || res.destroyed) return;
  res.setHeader("Connection", "close");
  if (err instanceof PayloadTooLargeError) sendJson(res, 413, { error: "Too large" });
  else sendJson(res, 400, { error: message });
}

export function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  return writeAtomic(file, JSON.stringify(value, null, 2) + "\n");
}
