import type http from "node:http";
import type { Duplex } from "node:stream";
import zlib from "node:zlib";
import { EDGE_ERROR_CODE_HEADER, type EdgeErrorCode } from "../src/lib/platform/edgeContract.ts";
import {
  forwardedScheme,
  isAllowedSameOrigin,
  isCompressibleContentType,
  isLoopbackAddress,
  isLoopbackHostHeader,
  isStrictSameOrigin,
  selectContentEncoding,
} from "./devServer.ts";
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

async function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  return JSON.parse((await readBody(req, maxBytes)).toString("utf8"));
}

export function abortOnClose(res: http.ServerResponse): AbortSignal {
  const controller = new AbortController();
  if (res.closed && !res.writableFinished) {
    controller.abort();
    return controller.signal;
  }
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

export function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  socket.on("error", () => {});
  if (socket.writable)
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

export function parseOriginFormUrl(rawUrl: string | undefined): URL | null {
  if (
    typeof rawUrl !== "string" ||
    !rawUrl.startsWith("/") ||
    /^\/[/\\]/.test(rawUrl) ||
    /[\r\n]/.test(rawUrl)
  ) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    return parsed.origin === "http://localhost" ? parsed : null;
  } catch {
    return null;
  }
}

export function matchOriginFormPath(rawUrl: string | undefined, pathname: string): boolean {
  return parseOriginFormUrl(rawUrl)?.pathname === pathname;
}

export function hasAllowedOrigin(req: http.IncomingMessage): boolean {
  return isAllowedSameOrigin(req.headers.origin, req.headers.host);
}

function requestScheme(req: http.IncomingMessage): "http" | "https" {
  if ("encrypted" in req.socket && Boolean(req.socket.encrypted)) return "https";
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
  "x-real-ip",
  "tailscale-user-login",
] as const;

export function isLocalRequest(req: http.IncomingMessage): boolean {
  return (
    isLoopbackAddress(req.socket.remoteAddress) &&
    isLoopbackHostHeader(req.headers.host) &&
    PROXY_HEADERS.every((name) => req.headers[name] === undefined)
  );
}

function isJsonContentType(header: string | undefined): boolean {
  return ((header ?? "").split(";")[0] ?? "").trim().toLowerCase() === "application/json";
}

export function sendText(
  res: http.ServerResponse,
  statusCode: number,
  body: string,
  errorCode?: EdgeErrorCode,
): void {
  res.statusCode = statusCode;
  if (errorCode) res.setHeader(EDGE_ERROR_CODE_HEADER, errorCode);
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

function sendBodyError(
  res: http.ServerResponse,
  err: unknown,
  message: string,
  invalidCode?: EdgeErrorCode,
): void {
  if (res.writableEnded || res.destroyed) return;
  res.setHeader("Connection", "close");
  if (err instanceof PayloadTooLargeError) {
    sendJson(res, 413, { error: "Too large", code: "edge.payload_too_large" });
  } else {
    sendJson(res, 400, { error: message, code: invalidCode ?? "edge.invalid_request" });
  }
}

export function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  return writeAtomic(file, JSON.stringify(value, null, 2) + "\n");
}

const ROUTE_POLICY_BRAND: unique symbol = Symbol("ren.edgeRoute");

type ReadMethod = "GET" | "HEAD";
type MutationMethod = "POST" | "PUT" | "PATCH" | "DELETE";
type RouteLocalityPolicy = "any" | "loopback";
type RoutePath = `/${string}`;

interface RouteRequestContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly url: URL;
}

interface JsonMutationContext<T> extends RouteRequestContext {
  readonly body: T;
}

type Route<
  Kind extends string,
  Method extends ReadMethod | MutationMethod,
  Origin extends "allowed" | "strict",
  Locality extends RouteLocalityPolicy,
> = {
  readonly [ROUTE_POLICY_BRAND]: Kind;
  readonly path: RoutePath;
  readonly methods: readonly Method[];
  readonly policy: { readonly origin: Origin; readonly locality: Locality };
  readonly dispatch: (ctx: RouteRequestContext) => void | Promise<void>;
};

type ReadRoute = Route<"read", ReadMethod, "allowed", "any">;
type LocalReadRoute = Route<"local-read", "GET", "allowed", "loopback">;
type LoopbackActionRoute = Route<"loopback-action", MutationMethod, "strict", "loopback">;
type JsonMutationRoute = Route<"json-mutation", MutationMethod, "strict", RouteLocalityPolicy> & {
  readonly maxBytes: number;
};

export type EdgeRoute = ReadRoute | LocalReadRoute | LoopbackActionRoute | JsonMutationRoute;

interface SameOriginReadOptions {
  readonly path: RoutePath;
  readonly methods?: readonly [ReadMethod, ...ReadMethod[]];
  readonly handle: EdgeRoute["dispatch"];
}

interface LoopbackOnlyActionOptions {
  readonly path: RoutePath;
  readonly method: MutationMethod;
  readonly handle: EdgeRoute["dispatch"];
}

interface StrictJsonMutationOptions<T> {
  readonly path: RoutePath;
  readonly method: MutationMethod;
  readonly origin: "strict";
  readonly locality: RouteLocalityPolicy;
  readonly maxBytes: number;
  readonly parse: (raw: unknown) => T | null;
  readonly invalidMessage: string;
  readonly invalidCode?: EdgeErrorCode;
  readonly handle: (ctx: JsonMutationContext<T>) => void | Promise<void>;
}

export function sameOriginRead(options: SameOriginReadOptions): ReadRoute {
  return {
    [ROUTE_POLICY_BRAND]: "read",
    path: options.path,
    methods: options.methods ? [...options.methods] : ["GET"],
    policy: { origin: "allowed", locality: "any" },
    dispatch: options.handle,
  };
}

export function loopbackOnlyRead(options: Omit<SameOriginReadOptions, "methods">): LocalReadRoute {
  return {
    [ROUTE_POLICY_BRAND]: "local-read",
    path: options.path,
    methods: ["GET"],
    policy: { origin: "allowed", locality: "loopback" },
    dispatch: options.handle,
  };
}

export function loopbackOnlyAction(options: LoopbackOnlyActionOptions): LoopbackActionRoute {
  return {
    [ROUTE_POLICY_BRAND]: "loopback-action",
    path: options.path,
    methods: [options.method],
    policy: { origin: "strict", locality: "loopback" },
    dispatch: options.handle,
  };
}

export function strictJsonMutation<T>(options: StrictJsonMutationOptions<T>): JsonMutationRoute {
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) {
    throw new RangeError(`Invalid maxBytes for route ${options.path}: ${options.maxBytes}`);
  }
  return {
    [ROUTE_POLICY_BRAND]: "json-mutation",
    path: options.path,
    methods: [options.method],
    policy: {
      origin: options.origin,
      locality: options.locality,
    },
    maxBytes: options.maxBytes,
    dispatch: async ({ req, res, url }) => {
      if (!isJsonContentType(req.headers["content-type"])) {
        sendText(res, 415, "Expected application/json", "edge.unsupported_media_type");
        return;
      }
      let raw: unknown;
      try {
        raw = await readJsonBody(req, options.maxBytes);
      } catch (err) {
        sendBodyError(res, err, options.invalidMessage, options.invalidCode);
        return;
      }
      const body = options.parse(raw);
      if (body === null) {
        sendJson(res, 400, {
          error: options.invalidMessage,
          code: options.invalidCode ?? "edge.invalid_request",
        });
        return;
      }
      await options.handle({ req, res, url, body });
    },
  };
}

export function createRouteDispatcher(routes: readonly EdgeRoute[]): HttpMiddleware {
  const byPath = new Map<string, Map<string, EdgeRoute>>();
  for (const route of routes) {
    let methodMap = byPath.get(route.path);
    if (!methodMap) {
      methodMap = new Map<string, EdgeRoute>();
      byPath.set(route.path, methodMap);
    }
    for (const method of route.methods) {
      if (methodMap.has(method)) {
        throw new Error(`Duplicate route registration: ${method} ${route.path}`);
      }
      methodMap.set(method, route);
    }
  }

  return (req, res, next) => {
    const url = parseOriginFormUrl(req.url || "/");
    if (!url) {
      sendText(res, 400, "Bad request", "edge.bad_request");
      return;
    }

    const methodMap = byPath.get(url.pathname);
    if (!methodMap) {
      next();
      return;
    }

    const route = methodMap.get(req.method ?? "");
    if (!route) {
      sendText(res, 405, "Method not allowed", "edge.method_not_allowed");
      return;
    }

    const originOk =
      route.policy.origin === "strict" ? hasStrictOrigin(req) : hasAllowedOrigin(req);
    if (!originOk) {
      sendText(res, 403, "Forbidden", "edge.forbidden");
      return;
    }

    if (route.policy.locality === "loopback" && !isLocalRequest(req)) {
      sendText(res, 403, "Forbidden", "edge.forbidden");
      return;
    }

    const handleError = () => {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        sendText(res, 500, "Internal error", "edge.internal_error");
      } else if (!res.writableEnded && !res.destroyed) {
        res.destroy();
      }
    };
    try {
      const pending = route.dispatch({ req, res, url });
      if (pending) {
        void pending.catch(handleError);
      }
    } catch {
      handleError();
    }
  };
}
