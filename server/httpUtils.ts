import type http from "node:http";
import type { Duplex } from "node:stream";
import zlib from "node:zlib";
import { EDGE_ERROR_CODE_HEADER, type EdgeErrorCode } from "../src/lib/platform/edgeContract.ts";
import { isLoopbackHost, type ServerMode } from "../src/lib/platform/devServer.ts";
import { formatHost } from "./layout.ts";
import { PRECOMPRESS_MIN_BYTES } from "./precompress.ts";

type ContentEncoding = "br" | "gzip";

const COMPRESSIBLE_EXACT = new Set([
  "application/javascript",
  "application/ecmascript",
  "application/json",
  "application/xml",
  "application/wasm",
]);

const QVALUE_RE = /^q\s*=\s*(1(?:\.0{0,3})?|0(?:\.[0-9]{0,3})?)$/i;

export function selectContentEncoding(acceptEncoding: string | undefined): ContentEncoding | null {
  if (!acceptEncoding) return null;
  const weights = new Map<string, number>();
  for (const part of acceptEncoding.split(",")) {
    const [name = "", ...params] = part.split(";");
    const token = name.trim().toLowerCase();
    const encoding = token === "x-gzip" ? "gzip" : token;
    if (encoding !== "br" && encoding !== "gzip" && encoding !== "identity" && encoding !== "*")
      continue;
    const q = params.find((param) => /^\s*q\s*=/i.test(param));
    const weight = q === undefined ? 1 : Number(QVALUE_RE.exec(q.trim())?.[1]);
    if (Number.isFinite(weight))
      weights.set(encoding, Math.max(weights.get(encoding) ?? 0, weight));
  }

  const fallback = weights.get("*") ?? 0;
  const br = weights.get("br") ?? fallback;
  const gzip = weights.get("gzip") ?? fallback;
  const best = Math.max(br, gzip);
  if (!best || (weights.get("identity") ?? 0) > best) return null;
  return br >= gzip ? "br" : "gzip";
}

export function isCompressibleContentType(
  contentType: string | number | readonly string[] | undefined,
): boolean {
  if (!contentType) return false;
  const raw =
    typeof contentType === "string"
      ? contentType
      : typeof contentType === "number"
        ? String(contentType)
        : (contentType[0] ?? "");
  const mime = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!mime || mime === "text/event-stream") return false;
  if (mime.startsWith("text/")) return true;
  if (COMPRESSIBLE_EXACT.has(mime)) return true;
  return mime.endsWith("+json") || mime.endsWith("+xml");
}

export const DEFAULT_DAEMON_URL = "ws://127.0.0.1:6768";

export function parseDaemonTarget(rawUrl: string): { host: string; port: number } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid daemon URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported daemon URL scheme: ${parsed.protocol}`);
  }
  const port = parsed.port ? Number(parsed.port) : 80;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host || port < 1) {
    throw new Error(`Daemon URL needs a host and a port above 0: ${rawUrl}`);
  }
  return { host, port };
}

export function formatDaemonAddress(rawUrl: string): string {
  const { host, port } = parseDaemonTarget(rawUrl);
  return `${formatHost(host)}:${port}`;
}

export function resolveDaemonUrl(env: Readonly<Record<string, string | undefined>>): string {
  const rawUrl = env.REN_DAEMON_URL?.trim();
  if (!rawUrl) return DEFAULT_DAEMON_URL;
  parseDaemonTarget(rawUrl);
  return rawUrl;
}

export function resolveServerMode(
  env: Readonly<Record<string, string | undefined>>,
): Exclude<ServerMode, "dev"> {
  return env.REN_SERVER_MODE?.trim() === "service" ? "service" : "terminal";
}

export function buildAllowedHosts(hostname: string, extra?: string): string[] {
  const hosts = [".ts.net", ".local"];
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  const shortName = normalized.endsWith(".local")
    ? normalized.slice(0, -".local".length)
    : normalized;
  if (shortName && /^[a-z0-9-]+$/i.test(shortName)) {
    hosts.push(shortName);
  }
  for (const entry of extra?.split(",") ?? []) {
    const host = entry.trim().toLowerCase();
    if (host && !hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

const IPV4_OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const LOOPBACK_IPV4_RE = new RegExp(
  `^(?:::ffff:)?127\\.${IPV4_OCTET}\\.${IPV4_OCTET}\\.${IPV4_OCTET}$`,
);

function extractHostname(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const trimmed = hostHeader.trim();
  if (!trimmed || /[@/?#\\]/.test(trimmed)) return null;
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

export function isLoopbackAddress(address: string | undefined): boolean {
  return address === "::1" || LOOPBACK_IPV4_RE.test(address ?? "");
}

export function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  return isLoopbackHost(extractHostname(hostHeader) ?? "");
}

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function isAllowedHost(
  hostHeader: string | undefined,
  allowedHosts: readonly string[],
): boolean {
  const hostname = extractHostname(hostHeader);
  if (!hostname) return false;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (hostname.startsWith("[") && hostname.endsWith("]")) return true;
  if (IPV4_RE.test(hostname)) {
    return hostname.split(".").every((octet) => Number(octet) <= 255);
  }
  for (const rule of allowedHosts) {
    const normalized = rule.trim().toLowerCase();
    if (!normalized) continue;
    if (normalized.startsWith(".")) {
      if (hostname.length > normalized.length && hostname.endsWith(normalized)) return true;
    } else if (hostname === normalized) {
      return true;
    }
  }
  return false;
}

export function isAllowedSameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  if (!host || origin === "null") return false;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.origin === origin &&
      parsed.host === host
    );
  } catch {
    return false;
  }
}

export function isStrictSameOrigin(
  origin: string | undefined,
  host: string | undefined,
  scheme: string,
): boolean {
  if (!origin || !isAllowedSameOrigin(origin, host)) return false;
  return new URL(origin).protocol === `${scheme}:`;
}

export function forwardedScheme(
  header: string | readonly string[] | undefined,
): "http" | "https" | null {
  const raw = typeof header === "string" ? header : header?.[0];
  const first = typeof raw === "string" ? (raw.split(",")[0] ?? "").trim().toLowerCase() : "";
  return first === "http" || first === "https" ? first : null;
}

export const IMAGE_MIME: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const OVERSIZED_DISCARD_MS = 1000;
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
    raw.length >= PRECOMPRESS_MIN_BYTES
      ? selectContentEncoding(req.headers["accept-encoding"])
      : null;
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
