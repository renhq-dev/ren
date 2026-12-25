import { isRecord } from "../records";
import {
  buildEdgeRouteUrl,
  EDGE_ERROR_CODE_HEADER,
  EDGE_ROUTES,
  localVisualUrl,
  parseEdgeErrorCode,
  parseEdgeErrorParams,
  type EdgeErrorCode,
  type EdgeErrorParams,
  type EdgeJsonRouteKey,
  type EdgeJsonRouteMap,
} from "./edgeContract";

export type EdgeFetchPriority = "auto" | "high" | "low";

type EdgeRequestInit = RequestInit & {
  priority?: EdgeFetchPriority;
};

export type EdgeFetcher = (input: string, init?: EdgeRequestInit) => Promise<Response>;

const defaultEdgeFetcher: EdgeFetcher = (input, init) => fetch(input, init);

interface EdgeRequestBase<K extends EdgeJsonRouteKey> {
  baseUrl?: string | undefined;
  cache?: RequestInit["cache"] | undefined;
  credentials?: RequestInit["credentials"] | undefined;
  priority?: EdgeFetchPriority | undefined;
  acceptJson?: boolean | undefined;
  headers?: Record<string, string> | undefined;
  signal?: AbortSignal | undefined;
  fetcher?: EdgeFetcher | undefined;
  query?: EdgeJsonRouteMap[K]["query"] | undefined;
}

type EdgeBodyOption<K extends EdgeJsonRouteKey> = EdgeJsonRouteMap[K]["body"] extends undefined
  ? { body?: undefined }
  : { body: EdgeJsonRouteMap[K]["body"] };

type EdgeRequestOptions<K extends EdgeJsonRouteKey> = EdgeRequestBase<K> & EdgeBodyOption<K>;

type SingleEdgeRoute<K extends EdgeJsonRouteKey, Full = K> = K extends unknown
  ? [Full] extends [K]
    ? K
    : never
  : never;

type EdgeRequestArgs<K extends EdgeJsonRouteKey> = EdgeJsonRouteMap[K]["body"] extends undefined
  ? [options?: EdgeRequestOptions<K>]
  : [options: EdgeRequestOptions<K>];

type EdgeCallOptions<K extends EdgeJsonRouteKey> = EdgeRequestOptions<K> & {
  parse: (raw: unknown) => EdgeJsonRouteMap[K]["response"] | null;
};

export type EdgeCallResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; kind: "network"; error: unknown }
  | {
      ok: false;
      kind: "http";
      status: number;
      errorMessage: string | null;
      errorCode?: EdgeErrorCode;
      errorParams?: EdgeErrorParams;
      text: string;
      body: unknown;
    }
  | { ok: false; kind: "invalid"; status: number; body: unknown };

function extractErrorMessage(body: unknown): string | null {
  if (!isRecord(body) || typeof body.error !== "string") return null;
  const trimmed = body.error.trim();
  return trimmed ? trimmed : null;
}

function tryParseJson(raw: string): unknown {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    return null;
  }
}

function sendEdgeRequest<K extends EdgeJsonRouteKey>(
  route: K,
  options: EdgeRequestOptions<K>,
): Promise<Response> {
  const url = buildEdgeRouteUrl(route, {
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
    ...(options.query !== undefined ? { query: options.query } : {}),
  });
  const init: EdgeRequestInit = {};
  const method = EDGE_ROUTES[route].method;
  if (method !== "GET") init.method = method;
  if (options.cache !== undefined) init.cache = options.cache;
  if (options.credentials !== undefined) init.credentials = options.credentials;
  if (options.priority !== undefined) init.priority = options.priority;
  if (options.signal !== undefined) init.signal = options.signal;

  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  if (options.acceptJson) headers.Accept = "application/json";
  if (options.headers) Object.assign(headers, options.headers);
  if (Object.keys(headers).length > 0) init.headers = headers;

  const fetcher = options.fetcher ?? defaultEdgeFetcher;
  return fetcher(url, init);
}

export function requestEdgeRoute<K extends EdgeJsonRouteKey>(
  route: K & SingleEdgeRoute<K>,
  ...args: EdgeRequestArgs<K>
): Promise<Response> {
  return sendEdgeRequest(route, args[0] ?? ({} as EdgeRequestOptions<K>));
}

export async function callEdgeRoute<K extends EdgeJsonRouteKey>(
  route: K & SingleEdgeRoute<K>,
  options: EdgeCallOptions<K>,
): Promise<EdgeCallResult<EdgeJsonRouteMap[K]["response"]>> {
  let res: Response;
  try {
    res = await sendEdgeRequest(route, options);
  } catch (error) {
    return { ok: false, kind: "network", error };
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const body = tryParseJson(text);
    const rec = isRecord(body) ? body : null;
    const headerCode = res.headers.get(EDGE_ERROR_CODE_HEADER);
    const errorCode = parseEdgeErrorCode(rec?.code) ?? parseEdgeErrorCode(headerCode);
    const errorParams = rec ? parseEdgeErrorParams(rec.params) : undefined;
    return {
      ok: false,
      kind: "http",
      status: res.status,
      errorMessage: extractErrorMessage(body),
      ...(errorCode ? { errorCode } : {}),
      ...(errorParams ? { errorParams } : {}),
      text,
      body,
    };
  }

  const body: unknown = await res.json().catch(() => null);
  const parsed = options.parse(body);
  if (parsed === null) {
    return { ok: false, kind: "invalid", status: res.status, body };
  }
  return { ok: true, status: res.status, data: parsed };
}

export function fetchLocalVisual(
  filePath: string,
  token: string,
  options: { signal: AbortSignal; fetcher?: EdgeFetcher },
): Promise<Response> {
  const fetcher = options.fetcher ?? defaultEdgeFetcher;
  return fetcher(localVisualUrl(filePath, token), { signal: options.signal });
}
