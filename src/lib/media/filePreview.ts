import { asRecord } from "@ren/protocol/ren/records";
import { createByteLru } from "../byteLru";
import {
  asHostId,
  contentHostAttr,
  contentHostId,
  type HostId,
  type HostIdInput,
} from "../daemon/hostRef";
import { type CodeToken, normalizeLanguage, type Language } from "../timeline/highlight";
import { fileBaseName } from "../links";

export const MAX_PREVIEW_BYTES = 1_000_000;
export const MAX_HIGHLIGHT_BYTES = 200_000;
export const MAX_REMOTE_VIDEO_BYTES = 25 * 1024 * 1024;
export const GRAMMAR_WAIT_MS = 150;
const MAX_PREVIEW_LINES = 5_000;

type LocalFileOrigin = { readonly kind: "local" };
type RemoteFileOrigin = { readonly kind: "remote"; readonly hostId: HostId };
type UnresolvedFileOrigin = {
  readonly kind: "unresolved";
  readonly readHostId?: HostId | null;
};

export type FileOrigin = LocalFileOrigin | RemoteFileOrigin | UnresolvedFileOrigin;

export const LOCAL_FILE_ORIGIN: LocalFileOrigin = { kind: "local" };

export interface LocalFileRef {
  readonly path: string;
  readonly origin: LocalFileOrigin;
}

function normalizeOptionalHostId(hostId: HostIdInput | null | undefined): HostId | null {
  const trimmed = hostId?.trim();
  return trimmed ? asHostId(trimmed) : null;
}

export function fileOriginFromContentHost(
  contentHost: HostId | null | undefined,
  fallbackReadHostId?: HostIdInput | null,
): FileOrigin {
  if (contentHost === null) return LOCAL_FILE_ORIGIN;
  if (contentHost !== undefined) return { kind: "remote", hostId: contentHost };
  return { kind: "unresolved", readHostId: normalizeOptionalHostId(fallbackReadHostId) };
}

export function fileOriginFromDom(
  el: Pick<Element, "closest"> | null | undefined,
  fallbackReadHostId?: HostIdInput | null,
): FileOrigin {
  return fileOriginFromContentHost(contentHostId(el), fallbackReadHostId);
}

export function fileReadHostId(origin: FileOrigin | null | undefined): HostId | null {
  if (!origin || origin.kind === "local") return null;
  return origin.kind === "remote" ? origin.hostId : (origin.readHostId ?? null);
}

export function toLocalFileRef(
  target: Readonly<Pick<FilePreviewTarget, "path" | "origin">> | null | undefined,
): LocalFileRef | null {
  if (target?.origin.kind !== "local") return null;
  return { path: target.path, origin: target.origin };
}

export interface FilePreviewTarget {
  path: string;
  line: number | null;
  endLine: number | null;
  fragment?: string | null;
  origin: FileOrigin;
  kind?: "file" | "directory";
}

export type FilePreviewMode = "preview" | "source";

export function defaultFilePreviewMode(target: Pick<FilePreviewTarget, "line">): FilePreviewMode {
  return target.line !== null ? "source" : "preview";
}

export const previewHostAttr = (
  target: Pick<FilePreviewTarget, "origin"> | null | undefined,
): string | undefined => {
  const origin = target?.origin;
  if (!origin || origin.kind === "unresolved") return undefined;
  return contentHostAttr(fileReadHostId(origin));
};

export function previewCacheKey(path: string, hostId?: string | null): string {
  return hostId ? `${hostId}\0${path}` : path;
}

export type PreviewFailure = "missing" | "too_large" | "not_file" | "error";

export function previewLanguage(filePath: string): Language | null {
  const name = fileBaseName(filePath).toLowerCase();
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile";
  if (name === "makefile" || name.endsWith(".sh") || name.endsWith(".zsh")) return "bash";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return normalizeLanguage(name.slice(dot + 1));
}

export function splitTokenLines(tokens: readonly CodeToken[]): CodeToken[][] {
  let current: CodeToken[] = [];
  const lines: CodeToken[][] = [current];
  for (const token of tokens) {
    const text = token.text;
    let nl = text.indexOf("\n");
    if (nl === -1) {
      if (text) current.push(token);
      continue;
    }
    let start = 0;
    while (nl !== -1) {
      if (nl > start) current.push({ kind: token.kind, text: text.slice(start, nl) });
      current = [];
      lines.push(current);
      start = nl + 1;
      nl = text.indexOf("\n", start);
    }
    if (start < text.length) current.push({ kind: token.kind, text: text.slice(start) });
  }
  if (lines.length > 1 && current.length === 0) lines.pop();
  return lines;
}

export function classifyReadError(err: unknown): PreviewFailure {
  const raw = asRecord(err)?.message ?? err;
  const message = typeof raw === "string" ? raw : "";
  if (/ENOENT|no such file/i.test(message)) return "missing";
  if (/too large|exceeds requested size limit/i.test(message)) return "too_large";
  if (/not a file|EISDIR|path is not a directory/i.test(message)) return "not_file";
  return "error";
}

export interface PreviewLineRange {
  start: number;
  end: number;
}

export function clampLineRange(
  target: Pick<FilePreviewTarget, "line" | "endLine">,
  lineCount: number,
): PreviewLineRange | null {
  if (!target.line || lineCount <= 0 || target.line > lineCount) return null;
  const end = Math.min(target.endLine ?? target.line, lineCount);
  return { start: target.line, end: Math.max(end, target.line) };
}

export function previewWindow(
  lineCount: number,
  target: Pick<FilePreviewTarget, "line" | "endLine">,
): { start: number; end: number } {
  const max = MAX_PREVIEW_LINES;
  if (lineCount <= max) return { start: 0, end: lineCount };
  if (!target.line || target.line > lineCount) return { start: 0, end: max };
  const first = target.line - 1;
  const last = Math.min(target.endLine ?? target.line, lineCount) - 1;
  const span = last - first + 1;
  const ideal = span > max ? first - 2 : first - Math.floor((max - span) / 2);
  const start = Math.min(Math.max(0, ideal), lineCount - max);
  return { start, end: start + max };
}

export interface CachedPreview {
  text: string;
  size: number;
}

const MAX_CACHED_PREVIEWS = 12;
export const MAX_PREVIEW_CACHE_BYTES = 6 * 1024 * 1024;

const previewCache = createByteLru<CachedPreview>({
  maxBytes: MAX_PREVIEW_CACHE_BYTES,
  maxEntries: MAX_CACHED_PREVIEWS,
  sizeOf: (preview) => Math.max(preview.text.length * 2, preview.size),
});

export function readCachedPreview(path: string): CachedPreview | undefined {
  return previewCache.get(path);
}

export function cachePreview(path: string, preview: CachedPreview): void {
  previewCache.set(path, preview);
}

export function forgetPreview(path: string): void {
  previewCache.delete(path);
}

export function clearPreviewCache(): void {
  previewCache.clear();
}

export function previewCacheStats(): { entries: number; bytes: number } {
  return { entries: previewCache.size, bytes: previewCache.bytes };
}

export const sameLineRange = (a: PreviewLineRange | null, b: PreviewLineRange | null) =>
  a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end);

export function highlightLanguage(path: string, size: number): Language | null {
  return size <= MAX_HIGHLIGHT_BYTES ? previewLanguage(path) : null;
}

export function windowLineNumber(window: { start: number }, index: number): number {
  return window.start + index + 1;
}

export function reloadOnReconnect(state: {
  failedWithError: boolean;
  refreshPending: boolean;
}): "foreground" | "background" | null {
  if (state.failedWithError) return "foreground";
  return state.refreshPending ? "background" : null;
}
