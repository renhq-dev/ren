import type { BlockingWork, WorkerTarget } from "@ren/protocol/ren/host-update";
import { isRecord } from "../../../packages/daemon/packages/protocol/src/ren/records.ts";
import type { BundleManifest } from "./bundleManifest.ts";
import { SERVER_MODES, type ServerMode } from "./devServer.ts";
import type { ReleaseCheck } from "./releaseCheck.ts";
import type { RemoteAccessAction, RemoteAccessResult, RemoteAccessStatus } from "./remoteAccess.ts";

export type DictationEngine = "host" | "gemini";
export type GeminiFailureCode = "quota" | "rate-limit";

export const EDGE_ERROR_CODE_HEADER = "x-ren-error-code";

const EDGE_ERROR_CODES = [
  "edge.bad_request",
  "edge.forbidden",
  "edge.internal_error",
  "edge.invalid_request",
  "edge.invalid_token",
  "edge.method_not_allowed",
  "edge.not_found",
  "edge.open_local.failed",
  "edge.open_local.invalid_request",
  "edge.open_local.launchable_file",
  "edge.open_local.macos_only",
  "edge.open_local.path_not_absolute",
  "edge.payload_too_large",
  "edge.range_not_satisfiable",
  "edge.remote_access_failed",
  "edge.remote_access_invalid",
  "edge.restart_unavailable",
  "edge.unsupported_media_type",
  "edge.voice_config_invalid",
  "edge.voice_config_save_failed",
  "edge.voice_test_failed",
  "edge.voice_test_invalid",
] as const;

export type EdgeErrorCode = (typeof EDGE_ERROR_CODES)[number];

const DICTATION_LIVE_ERROR_REASONS = [
  "voice.add_api_key_first",
  "voice.choose_gemini_first",
  "voice.gemini_key_rejected",
  "voice.gemini_quota",
  "voice.gemini_rate_limit",
  "voice.gemini_slow",
  "voice.gemini_timeout",
  "voice.gemini_unreachable",
  "voice.model_cannot_stream",
  "voice.model_cannot_stream_default",
  "voice.session_ended_code",
  "voice.session_ended_detail",
  "voice.settings_read_failed",
] as const;

export type DictationLiveErrorReason = (typeof DICTATION_LIVE_ERROR_REASONS)[number];

export type EdgeErrorParams = Readonly<Record<string, string | number>>;

const MAX_ERROR_PARAM_ENTRIES = 8;
const MAX_ERROR_PARAM_STRING_LENGTH = 300;

export function parseEdgeErrorCode(value: unknown): EdgeErrorCode | null {
  return EDGE_ERROR_CODES.find((code) => code === value) ?? null;
}

export function parseDictationLiveErrorReason(value: unknown): DictationLiveErrorReason | null {
  return DICTATION_LIVE_ERROR_REASONS.find((reason) => reason === value) ?? null;
}

export function parseEdgeErrorParams(value: unknown): EdgeErrorParams | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string | number> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    if (count >= MAX_ERROR_PARAM_ENTRIES) break;
    if (typeof entry === "string") {
      out[key] = entry.slice(0, MAX_ERROR_PARAM_STRING_LENGTH);
      count++;
    } else if (typeof entry === "number" && Number.isFinite(entry)) {
      out[key] = entry;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

export interface GeminiUpdate {
  apiKey?: string;
  model?: string;
}

export interface DictationConfigUpdate {
  engine?: DictationEngine;
  gemini?: GeminiUpdate;
}

type DictationKeySource = "saved" | "env" | "none";

export interface GeminiView {
  configured: boolean;
  source: DictationKeySource;
  hint?: string;
  model: string;
  outOfCredit?: true;
}

export interface DictationConfigView {
  engine: DictationEngine;
  gemini: GeminiView;
}

export type DictationTestRequest = GeminiUpdate;

export type DictationTestResult =
  | { ok: true; model: string; latencyMs: number }
  | { ok: false; error: string; code?: GeminiFailureCode };

export const EDGE_ROUTES = {
  daemon: { path: "/api/daemon", method: "GET" },
  hostUpdateStatus: { path: "/api/host-update", method: "GET" },
  hostUpdateAction: { path: "/api/host-update", method: "POST" },
  localRestart: { path: "/api/restart", method: "POST" },
  bundleManifest: { path: "/api/bundle-manifest", method: "GET" },
  releaseCheck: { path: "/api/release-check", method: "GET" },
  remoteAccessStatus: { path: "/api/remote-access", method: "GET" },
  remoteAccessAction: { path: "/api/remote-access", method: "POST" },
  voiceConfigGet: { path: "/api/voice-config", method: "GET" },
  voiceConfigPut: { path: "/api/voice-config", method: "PUT" },
  voiceConfigTest: { path: "/api/voice-config/test", method: "POST" },
  openLocal: { path: "/api/open-local", method: "POST" },
  localImage: { path: "/local-image", methods: ["GET", "HEAD"] },
  localVideo: { path: "/local-video", methods: ["GET", "HEAD"] },
  localVisual: { path: "/local-visual", methods: ["GET", "HEAD"] },
} as const;

export const EDGE_WS_ROUTES = {
  voiceLive: { path: "/api/voice-live" },
} as const;

type LocalMediaPath = typeof EDGE_ROUTES.localImage.path | typeof EDGE_ROUTES.localVideo.path;

export const LOCAL_MEDIA_PATHNAMES: ReadonlySet<string> = new Set([
  EDGE_ROUTES.localImage.path,
  EDGE_ROUTES.localVideo.path,
]);

const LOCAL_EDGE_PATHNAMES_LOWER: ReadonlySet<string> = new Set([
  EDGE_ROUTES.localImage.path,
  EDGE_ROUTES.localVideo.path,
  EDGE_ROUTES.localVisual.path,
]);

const EDGE_API_PREFIX = "/api/";

interface DaemonInfoResponse {
  address: string;
  serverMode?: ServerMode;
}

export type HostUpdateAction = "apply-now" | "when-idle" | "cancel";

export interface PendingUpdate {
  targetVersion: string;
  requestedAt: string;
  mode: "when-idle" | "now";
  state: "pending" | "applying" | "failed";
  lastError: string | null;
  terminalWorker?: WorkerTarget;
}

export interface HostUpdateStatus {
  canSelfUpdate: boolean;
  work: BlockingWork | null;
  pending: PendingUpdate | null;
}

interface LocalRestartResponse {
  ok: true;
  mode: "service";
}

interface OpenLocalRequest {
  path: string;
  reveal: boolean;
}

interface OpenLocalResponse {
  ok: true;
}

interface ReleaseCheckQuery {
  force?: boolean;
}

interface RemoteAccessActionRequest {
  action: RemoteAccessAction;
}

interface JsonRoute<Response, Body = undefined, Query = undefined> {
  response: Response;
  body: Body;
  query: Query;
}

export interface EdgeJsonRouteMap {
  daemon: JsonRoute<DaemonInfoResponse>;
  hostUpdateStatus: JsonRoute<HostUpdateStatus>;
  hostUpdateAction: JsonRoute<
    HostUpdateStatus,
    { action: HostUpdateAction; targetVersion?: string }
  >;
  localRestart: JsonRoute<LocalRestartResponse>;
  bundleManifest: JsonRoute<BundleManifest>;
  releaseCheck: JsonRoute<ReleaseCheck, undefined, ReleaseCheckQuery>;
  remoteAccessStatus: JsonRoute<RemoteAccessStatus>;
  remoteAccessAction: JsonRoute<RemoteAccessResult, RemoteAccessActionRequest>;
  voiceConfigGet: JsonRoute<DictationConfigView>;
  voiceConfigPut: JsonRoute<DictationConfigView, DictationConfigUpdate>;
  voiceConfigTest: JsonRoute<DictationTestResult, DictationTestRequest>;
  openLocal: JsonRoute<OpenLocalResponse, OpenLocalRequest>;
}

export type EdgeJsonRouteKey = keyof EdgeJsonRouteMap;

export function buildEdgeRouteUrl<K extends EdgeJsonRouteKey>(
  route: K,
  options: {
    baseUrl?: string;
    query?: EdgeJsonRouteMap[K]["query"];
  } = {},
): string {
  const base = options.baseUrl ? options.baseUrl.replace(/\/+$/, "") : "";
  const pathname = EDGE_ROUTES[route].path;
  if (route === "releaseCheck" && options.query?.force) {
    return `${base}${pathname}?force=1`;
  }
  return `${base}${pathname}`;
}

export function parseDaemonInfo(raw: unknown): DaemonInfoResponse | null {
  if (!isRecord(raw) || typeof raw.address !== "string") return null;
  const address = raw.address.trim();
  if (!address) return null;
  const serverMode = SERVER_MODES.find((known) => known === raw.serverMode);
  return serverMode ? { address, serverMode } : { address };
}

export function parseOpenLocalRequest(raw: unknown): OpenLocalRequest | null {
  if (!isRecord(raw) || typeof raw.path !== "string" || !raw.path) return null;
  return { path: raw.path, reveal: raw.reveal === true };
}

export function isEdgeRoutePathname(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return LOCAL_EDGE_PATHNAMES_LOWER.has(lower) || lower.startsWith(EDGE_API_PREFIX);
}

export function localImageUrl(filePath: string): string {
  return `${EDGE_ROUTES.localImage.path}?path=${encodeURIComponent(filePath)}`;
}

export function localVideoUrl(filePath: string): string {
  return `${EDGE_ROUTES.localVideo.path}?path=${encodeURIComponent(filePath)}`;
}

export function localVisualUrl(filePath: string, token: string): string {
  return `${EDGE_ROUTES.localVisual.path}?path=${encodeURIComponent(filePath)}&token=${encodeURIComponent(token)}`;
}

export function isLocalImageQueryUrl(src: string): boolean {
  return src.startsWith(`${EDGE_ROUTES.localImage.path}?`);
}

export function parseLocalVideoQueryPath(src: string): string | null {
  const prefix = `${EDGE_ROUTES.localVideo.path}?path=`;
  if (!src.startsWith(prefix)) return null;
  const raw = src.slice(prefix.length);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function pageLocation(): { origin?: string; href?: string } | undefined {
  return (globalThis as { location?: { origin?: string; href?: string } }).location;
}

function defaultPageOrigin(): string | null {
  const loc = pageLocation();
  if (!loc?.origin || loc.origin === "null") {
    return null;
  }
  return loc.origin;
}

function defaultPageHref(): string {
  const loc = pageLocation();
  if (loc?.href && /^https?:\/\//i.test(loc.href)) {
    return loc.href;
  }
  return "http://ren.local/";
}

function parseLocalMediaUrl(
  src: string,
  expectedPath: LocalMediaPath,
  origin?: string | null,
): { url: URL; relative: boolean } | null {
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^(?:data|blob|file|javascript|mailto):/i.test(trimmed)) return null;
  const isAbsoluteHttp = /^https?:\/\//i.test(trimmed);
  const isProtocolRelative = trimmed.startsWith("//");
  if (isAbsoluteHttp || isProtocolRelative) {
    const resolvedOrigin = origin !== undefined ? origin : defaultPageOrigin();
    if (!resolvedOrigin) return null;
    try {
      const base = resolvedOrigin.endsWith("/") ? resolvedOrigin : `${resolvedOrigin}/`;
      const url = new URL(trimmed, base);
      if (url.pathname !== expectedPath) return null;
      if (url.origin !== new URL(base).origin) return null;
      return { url, relative: false };
    } catch {
      return null;
    }
  }
  try {
    const base =
      origin && /^https?:\/\//i.test(origin)
        ? origin.endsWith("/")
          ? origin
          : `${origin}/`
        : defaultPageHref();
    const baseUrl = new URL(base);
    const url = new URL(trimmed, baseUrl);
    if (url.origin !== baseUrl.origin || url.pathname !== expectedPath) return null;
    return { url, relative: true };
  } catch {
    return null;
  }
}

export function parseLocalImageUrl(
  src: string,
  origin?: string | null,
): { url: URL; relative: boolean } | null {
  return parseLocalMediaUrl(src, EDGE_ROUTES.localImage.path, origin);
}

export function isLocalImageUrl(src: string, origin?: string | null): boolean {
  return parseLocalImageUrl(src, origin) !== null;
}

export function isLocalVideoUrl(src: string, origin?: string | null): boolean {
  return parseLocalMediaUrl(src, EDGE_ROUTES.localVideo.path, origin) !== null;
}

export const IMAGE_RETRY_PARAM = "_r";

export function stripImageRetryParam(src: string, origin?: string | null): string {
  if (!src) return src;
  const parsed = parseLocalImageUrl(src, origin);
  if (!parsed?.url.searchParams.has(IMAGE_RETRY_PARAM)) return src;
  parsed.url.searchParams.delete(IMAGE_RETRY_PARAM);
  return parsed.relative
    ? `${parsed.url.pathname}${parsed.url.search}${parsed.url.hash}`
    : parsed.url.href;
}
