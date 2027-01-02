import { errorText } from "./errorText";
import { i18n } from "./i18n/runtime";
import { callEdgeRoute } from "./platform/edgeClient";
import { localVideoUrl } from "./platform/edgeContract";
import { isStandaloneDisplay } from "./platform/media";
import { nativeShell } from "./platform/platform";

export function isAppleTouchDevice(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  platform = typeof navigator !== "undefined" ? navigator.platform : "",
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0,
): boolean {
  if (/iPad|iPhone|iPod/i.test(userAgent)) return true;
  if (platform === "MacIntel" && maxTouchPoints > 1) return true;
  return false;
}

function isAppleStandalonePwa(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!isAppleTouchDevice()) return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || isStandaloneDisplay();
}

function normalizeExternalUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

type ExternalLinkHost = "browser" | "standalone" | "native";

export function externalLinkHost(): ExternalLinkHost {
  if (nativeShell() !== null) return "native";
  return isAppleStandalonePwa() ? "standalone" : "browser";
}

export function toExternalHref(raw: string, host: ExternalLinkHost): string | null {
  const normalized = normalizeExternalUrl(raw);
  if (!normalized) return null;
  if (host === "native" || (host === "standalone" && normalized.startsWith("https:"))) {
    return `x-safari-${normalized}`;
  }
  return normalized;
}

export function opensLinksOutside(): boolean {
  return externalLinkHost() !== "browser";
}

export function openExternalUrl(raw: string): boolean {
  const target = toExternalHref(raw, externalLinkHost());
  if (!target) return false;
  if (target.startsWith("x-safari-")) {
    window.location.href = target;
  } else {
    window.open(target, "_blank", "noopener,noreferrer");
  }
  return true;
}

export const THREAD_LINK_CLASS = "ren-thread-link";

export interface ThreadLinkGlyph {
  kind: "needs_input" | "failed" | "working" | "waiting" | "finished" | "idle";
  model: string | null;
  harness: string;
}

export interface ThreadLinkInfo {
  title: string;
  detail: string;
  glyph: ThreadLinkGlyph | null;
  hostId?: string | null;
  hostLabel?: string | null;
}

export interface FileLink {
  path: string;
  line: number | null;
  endLine: number | null;
}

export const LINE_FRAGMENT_RE = /^L(\d+)(?:-L?(\d+))?$/i;
const SANDBOX_HREF_RE = /^sandbox:(\/(?!\/).*)$/i;
export const LINE_SUFFIX_RE = /:(\d+)(?:-(\d+)|:\d+)?$/;
const VIDEO_MIME = new Map([
  [".mp4", "video/mp4"],
  [".m4v", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
  [".ogv", "video/ogg"],
]);
const IMAGE_FILE_RE = /[^/]\.(png|jpe?g|gif|webp|svg)$/i;
const LOCAL_ROOT_RE = /^\/(Users|home|tmp|var\/folders|private)\//;

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function normalizePosixPath(raw: string | null | undefined): string {
  if (!raw) return "";
  const collapsed = raw.trim().replace(/\/+/g, "/");
  if (collapsed.length <= 1) return collapsed;
  return collapsed.replace(/\/+$/, "");
}

export function resolvePosixPath(baseDir: string, inputPath: string): string {
  const stack: string[] = [];
  if (!inputPath.startsWith("/")) {
    for (const part of (baseDir || "/").split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") stack.pop();
      else stack.push(part);
    }
  }
  for (const part of inputPath.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return `/${stack.join("/")}`;
}

export function parseFileHref(href: string): FileLink | null {
  const trimmed = href.trim();
  const sandboxPath = SANDBOX_HREF_RE.exec(trimmed)?.[1];
  if (!sandboxPath && !/^file:\/\//i.test(trimmed)) return null;
  const rest = sandboxPath ?? trimmed.slice("file://".length).replace(/^localhost(?=\/)/i, "");
  if (!rest.startsWith("/")) return null;
  const hashAt = rest.indexOf("#");
  const rawPath = (hashAt === -1 ? rest : rest.slice(0, hashAt)).split("?")[0] ?? "";
  const fragment = hashAt === -1 ? "" : rest.slice(hashAt + 1);
  const suffix = sandboxPath ? LINE_SUFFIX_RE.exec(rawPath) : null;
  const path = safeDecode(suffix ? rawPath.slice(0, suffix.index) : rawPath);
  if (!path || path === "/") return null;
  return fileLinkWithRange(path, fragment, suffix);
}

export function fileLinkWithRange(
  path: string,
  fragment: string,
  suffix: RegExpExecArray | null = null,
): FileLink {
  const range = LINE_FRAGMENT_RE.exec(fragment) ?? suffix;
  const start = range ? Number(range[1]) : null;
  const end = range?.[2] ? Number(range[2]) : null;
  const line = start !== null && Number.isSafeInteger(start) && start > 0 ? start : null;
  return {
    path,
    line,
    endLine: line && end !== null && Number.isSafeInteger(end) && end > line ? end : null,
  };
}

export function classifyFileLinkKind(path: string, folder = path.endsWith("/")) {
  if (folder) return "folder";
  const name = fileBaseName(path).toLowerCase();
  if (
    /\.(?:[cm]?[jt]sx?|py|go|rs|swift|html?|vue|svelte|java|kt|[ch](?:pp|xx)?|cs|rb|php|lua|dart|m|mm)$/.test(
      name,
    )
  )
    return "code";
  if (/\.(?:s?css|sass|less|jsonc?|ya?ml|toml|ini|xml|env(?:\..+)?)$/.test(name)) return "config";
  if (/\.(?:mdx?|markdown|txt|rst|pdf|rtf|docx?)$/.test(name)) return "doc";
  if (/\.(?:csv|tsv|sql|xlsx?)$/.test(name)) return "table";
  if (isImageFilePath(name) || /\.(?:avif|bmp|ico|heic|tiff?)$/.test(name)) return "image";
  if (/^(?:dockerfile|makefile)$|\.(?:sh|bash|zsh|fish|ps1|bat|cmd)$/.test(name)) return "shell";
  return "fallback";
}

export function fileBaseName(filePath: string): string {
  const parts = filePath.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

export function formatHomePath(filePath: string): string {
  return filePath.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

export function shortDisplayPath(rawPath: string): string {
  return formatHomePath(normalizePosixPath(rawPath));
}

export function fileDirName(filePath: string): string {
  const trimmed = filePath.replace(/\/+$/, "");
  const cut = trimmed.lastIndexOf("/");
  return cut <= 0 ? "/" : trimmed.slice(0, cut);
}

export function formatLineRange(link: Pick<FileLink, "line" | "endLine">): string {
  if (!link.line) return "";
  return link.endLine ? `${link.line}–${link.endLine}` : String(link.line);
}

export function videoMimeType(path: string): string | undefined {
  return VIDEO_MIME.get(path.slice(path.lastIndexOf(".")).toLowerCase());
}

export function isVideoPath(value: string): boolean {
  return videoMimeType(value) !== undefined;
}

export function isImageFilePath(value: string): boolean {
  return IMAGE_FILE_RE.test(value);
}

export function isLocalPath(value: string): boolean {
  return LOCAL_ROOT_RE.test(value);
}

export function isAbsoluteFsPath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//");
}

function safeLocalVideoUrl(filePath: string): string | null {
  try {
    return localVideoUrl(filePath);
  } catch {
    return null;
  }
}

export function resolveVideoSrc(href: string): string | null {
  const file = parseFileHref(href);
  if (file) return isVideoPath(file.path) ? safeLocalVideoUrl(file.path) : null;
  if (isLocalPath(href)) {
    return isVideoPath(href) ? safeLocalVideoUrl(href) : null;
  }
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    return isVideoPath(new URL(href).pathname) ? href : null;
  } catch {
    return null;
  }
}

export function isMacDesktop(
  platform = typeof navigator !== "undefined" ? navigator.platform : "",
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0,
): boolean {
  if (isAppleTouchDevice(userAgent, platform, maxTouchPoints)) return false;
  return /^Mac/i.test(platform) || /Macintosh/i.test(userAgent);
}

const acceptOpenLocal = () => ({ ok: true as const });

export async function openLocalPath(
  file: { readonly path: string; readonly origin: { readonly kind: "local" } },
  reveal: boolean,
): Promise<void> {
  const res = await callEdgeRoute("openLocal", {
    body: { path: file.path, reveal },
    parse: acceptOpenLocal,
  });
  if (res.ok) return;
  if (res.kind === "network") throw res.error;
  if (res.kind === "http") {
    const raw = res.errorMessage ?? res.text.trim();
    const message = res.errorCode
      ? errorText({
          code: res.errorCode,
          ...(res.errorParams ? { params: res.errorParams } : {}),
          error: raw,
        })
      : raw;
    throw new Error(
      message || i18n().t("errors.edge.openLocalStatus", { status: String(res.status) }),
    );
  }
}
