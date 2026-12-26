import {
  isAbsoluteFsPath,
  isLocalPath,
  parseFileHref,
  resolvePosixPath,
  safeDecode,
} from "../links";
import {
  EDGE_ROUTES,
  isEdgeRoutePathname,
  isLocalImageUrl,
  localImageUrl,
} from "../platform/edgeContract";

export const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
export const IMAGE_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function currentAppOrigin(): string | null {
  if (typeof window === "undefined") return null;
  const loc = (window as { location?: { origin?: string } }).location;
  const origin = loc?.origin;
  return origin && origin !== "null" ? origin : null;
}

export function parseHttpUrlAgainstApp(raw: string): {
  parsed: URL;
  normalizedPath: string;
  sameOrigin: boolean;
  crossHostRelative: boolean;
} | null {
  const appOrigin = currentAppOrigin();
  const baseStr = appOrigin ? `${appOrigin.replace(/\/+$/, "")}/` : "http://ren.local/";
  let baseUrl: URL;
  let parsed: URL;
  try {
    baseUrl = new URL(baseStr);
    parsed = new URL(raw, baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const normalizedPath = resolvePosixPath("/", safeDecode(parsed.pathname));
  const sameOrigin = appOrigin !== null && parsed.origin === baseUrl.origin;
  const crossHostRelative = !/^https?:\/\//i.test(raw) && parsed.origin !== baseUrl.origin;
  return { parsed, normalizedPath, sameOrigin, crossHostRelative };
}

export function safeLocalImageUrl(filePath: string): string {
  try {
    return localImageUrl(filePath);
  } catch {
    return "";
  }
}

export interface ResolveImageUrlOptions {
  remote?: boolean;
  allowBlob?: boolean;
  allowProtocolRelative?: boolean;
  allowCrossOriginEdgePaths?: boolean;
}

export function resolveImageUrl(href: string, options: ResolveImageUrlOptions = {}): string {
  const {
    remote = false,
    allowBlob = false,
    allowProtocolRelative = true,
    allowCrossOriginEdgePaths = false,
  } = options;
  const trimmed = href.trim();
  if (!trimmed || hasControlChar(trimmed)) return "";
  const file = parseFileHref(trimmed);
  if (file) {
    if (hasControlChar(file.path)) return "";
    return remote ? "" : safeLocalImageUrl(file.path);
  }
  if (isLocalPath(trimmed)) {
    if (hasControlChar(safeDecode(trimmed))) return "";
    return remote ? "" : safeLocalImageUrl(trimmed);
  }
  if (/^data:/i.test(trimmed)) {
    return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : "";
  }
  if (/^blob:/i.test(trimmed)) {
    return allowBlob ? trimmed : "";
  }
  if (trimmed.startsWith("\\") || trimmed.startsWith("/\\")) return "";
  const isHttp = /^https?:\/\//i.test(trimmed);
  const isProtoRelative = trimmed.startsWith("//");
  if (isProtoRelative && !allowProtocolRelative) return "";
  if (!isHttp && !isProtoRelative && IMAGE_SCHEME_RE.test(trimmed.replace(/\s+/g, ""))) {
    return "";
  }
  const resolved = parseHttpUrlAgainstApp(trimmed);
  if (!resolved || hasControlChar(resolved.normalizedPath)) return "";
  const targetsAppOrigin =
    resolved.sameOrigin || (!isHttp && !isProtoRelative && !resolved.crossHostRelative);
  if (
    isEdgeRoutePathname(resolved.normalizedPath) &&
    (!allowCrossOriginEdgePaths || targetsAppOrigin)
  ) {
    if (remote) return "";
    const isExactLocalImage =
      resolved.normalizedPath.toLowerCase() === EDGE_ROUTES.localImage.path &&
      !trimmed.includes("\\") &&
      (isHttp || isProtoRelative || isLocalImageUrl(trimmed));
    return isExactLocalImage ? trimmed : "";
  }
  if (remote) {
    if (resolved.sameOrigin || isLocalImageUrl(trimmed)) return "";
    if (!isHttp && !isProtoRelative && (isAbsoluteFsPath(trimmed) || resolved.crossHostRelative)) {
      return "";
    }
    return trimmed;
  }
  const rawPath = trimmed.split(/[?#]/)[0] ?? "";
  if (hasControlChar(safeDecode(rawPath))) return "";
  return trimmed;
}
