import { t } from "../i18n/runtime";
import { LOCAL_MEDIA_PATHNAMES } from "../platform/edgeContract";
import { isCoarsePointer } from "../platform/media";
import { hasNativeMediaSave, saveNativeMedia } from "../platform/platform";

export type MediaKind = "image" | "video";

interface SaveMediaResult {
  saved: boolean;
}

export const MAX_INLINE_MEDIA_BYTES = 32 * 1024 * 1024;

const MAX_NAME_LENGTH = 200;

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/heic": "heic",
  "image/bmp": "bmp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
};

const DEFAULT_EXTENSIONS: Record<MediaKind, string> = { image: "png", video: "mp4" };

function mimeOf(contentType: string | null | undefined): string {
  return ((contentType ?? "").split(";")[0] ?? "").trim().toLowerCase();
}

function extensionFor(kind: MediaKind, contentType: string | null | undefined): string {
  return EXTENSIONS[mimeOf(contentType)] ?? DEFAULT_EXTENSIONS[kind];
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function truncateName(name: string): string {
  if (name.length <= MAX_NAME_LENGTH) return name;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot) : "";
  if (extension.length > 1 && extension.length <= 17) {
    return `${name.slice(0, MAX_NAME_LENGTH - extension.length).replace(/[. ]+$/, "")}${extension}`;
  }
  return name.slice(0, MAX_NAME_LENGTH).replace(/[. ]+$/, "");
}

export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? "";
  const cleaned = Array.from(base)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && !(code >= 0x7f && code <= 0x9f);
    })
    .join("")
    .replace(/:/g, "-");
  const name = cleaned
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();
  return name ? truncateName(name) : "";
}

function sourceName(src: string, base: string): string {
  let url: URL;
  try {
    url = new URL(src, base);
  } catch {
    return "";
  }
  if (url.protocol === "data:" || url.protocol === "blob:") return "";
  if (LOCAL_MEDIA_PATHNAMES.has(url.pathname)) return url.searchParams.get("path") ?? "";
  const segments = url.pathname.split("/").filter(Boolean);
  return decodeSegment(segments[segments.length - 1] ?? "");
}

function dataUrlType(src: string): string | null {
  const match = /^data:([^;,]+)/i.exec(src.trim());
  return match?.[1] ?? null;
}

function pageBase(): string {
  return typeof location !== "undefined" && location.href ? location.href : "http://localhost/";
}

export function mediaFileName(
  src: string,
  kind: MediaKind,
  contentType?: string | null,
  base = pageBase(),
): string {
  const type = contentType || dataUrlType(src);
  const name = sanitizeFileName(sourceName(src, base));
  if (!name) return `${kind}.${extensionFor(kind, type)}`;
  if (/\.[a-z0-9]{1,8}$/i.test(name)) return name;
  return truncateName(`${name}.${extensionFor(kind, type)}`);
}

export function sameOriginHttpUrl(src: string, base = pageBase()): string | null {
  try {
    const page = new URL(base);
    const url = new URL(src, page);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.origin !== page.origin || url.username || url.password) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function errorName(error: unknown): string {
  return error && typeof error === "object" && "name" in error ? String(error.name) : "";
}

async function fetchOk(src: string): Promise<Response> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(t("timeline.media.hostAnswered", { status: response.status }));
  return response;
}

async function fetchMedia(src: string): Promise<Blob> {
  const response = await fetchOk(src);
  const blob = await response.blob();
  if (!blob.type) {
    const type = response.headers.get("content-type");
    if (type) return new Blob([blob], { type: mimeOf(type) });
  }
  return blob;
}

function tooLarge(): Error {
  return new Error(t("timeline.media.tooLargeToSave"));
}

export async function readCappedBlob(response: Response, limit: number): Promise<Blob> {
  const type = mimeOf(response.headers.get("content-type"));
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > limit) throw tooLarge();
    return new Blob([buffer], { type });
  }
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return new Blob(chunks, { type });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  }
  return btoa(chunks.join(""));
}

function prefersShareSheet(): boolean {
  if (typeof window === "undefined" || !window.isSecureContext) return false;
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  return isCoarsePointer();
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function savedName(src: string, kind: MediaKind, filename?: string, contentType?: string): string {
  return sanitizeFileName(filename ?? "") || mediaFileName(src, kind, contentType);
}

async function saveOnWeb(src: string, kind: MediaKind, name?: string): Promise<SaveMediaResult> {
  const blob = await fetchMedia(src);
  const filename = savedName(src, kind, name, blob.type);
  if (prefersShareSheet()) {
    const file = new File([blob], filename, { type: blob.type });
    if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return { saved: true };
      } catch (error) {
        if (errorName(error) === "AbortError") return { saved: false };
        if (errorName(error) !== "NotAllowedError") throw error;
      }
    }
  }
  downloadBlob(blob, filename);
  return { saved: true };
}

async function saveNatively(src: string, kind: MediaKind, name?: string): Promise<SaveMediaResult> {
  const url = sameOriginHttpUrl(src);
  if (url) return saveNativeMedia({ url, filename: savedName(src, kind, name) });
  const blob = await readCappedBlob(await fetchOk(src), MAX_INLINE_MEDIA_BYTES);
  return saveNativeMedia({
    dataBase64: await blobToBase64(blob),
    filename: savedName(src, kind, name, blob.type),
  });
}

export function saveMedia(src: string, kind: MediaKind, name?: string): Promise<SaveMediaResult> {
  return hasNativeMediaSave() ? saveNatively(src, kind, name) : saveOnWeb(src, kind, name);
}
