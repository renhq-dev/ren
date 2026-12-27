import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import {
  EDGE_ERROR_CODE_HEADER,
  EDGE_ROUTES,
  parseOpenLocalRequest,
  type EdgeErrorCode,
} from "../src/lib/platform/edgeContract.ts";
import { injectVisualBridge, VISUAL_CSP } from "../src/lib/visuals/visualBridge.ts";
import {
  sameOriginRead,
  sendCompressed,
  sendJson,
  sendText,
  strictJsonMutation,
  type EdgeRoute,
} from "./httpUtils.ts";

const TOKEN_RE = /^[0-9a-f-]{8,64}$/i;
const MAX_OPEN_BODY_BYTES = 8192;

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};

const VIDEO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
};

const LAUNCHABLE_EXTENSIONS = new Set([
  ".command",
  ".app",
  ".workflow",
  ".action",
  ".pkg",
  ".mpkg",
  ".dmg",
  ".sh",
  ".zsh",
  ".bash",
  ".scpt",
  ".applescript",
  ".osa",
  ".terminal",
  ".inetloc",
  ".webloc",
  ".url",
  ".jar",
  ".exe",
  ".bat",
  ".cmd",
  ".msi",
]);

export type LocalOpener = (args: readonly string[]) => Promise<void>;
type ByteRange = { start: number; end: number } | "unsatisfiable" | null;
type RangeSpec = { start: number; end: number } | "invalid" | "unsatisfiable";
type OpenTarget = { real: string } | { status: number; message: string; code: EdgeErrorCode };

interface LocalMediaContext {
  allowedImageRoots: readonly string[];
  mediaRoots: readonly string[];
  visualsRoot: string;
  openLocal: LocalOpener | null;
}

export const macOpener: LocalOpener = (args) =>
  new Promise((resolve, reject) => {
    execFile("/usr/bin/open", [...args], { timeout: 10000 }, (err) =>
      err ? reject(new Error(err.message, { cause: err })) : resolve(),
    );
  });

export function isInsideDir(target: string, root: string): boolean {
  return target.startsWith(root + path.sep);
}

function parseRangeSpec(spec: string, size: number): RangeSpec {
  const match = /^(\d*)-(\d*)$/.exec(spec.trim());
  if (!match || (!match[1] && !match[2])) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (suffix <= 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Number(rawEnd) : size - 1;
  if (rawEnd && end < start) return "invalid";
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

export function parseByteRange(header: string | undefined, size: number): ByteRange {
  if (!header) return null;
  const unit = /^\s*bytes\s*=(.*)$/i.exec(header);
  const rangeList = unit?.[1];
  if (rangeList === undefined) return null;
  if (!Number.isSafeInteger(size) || size < 0) return "unsatisfiable";
  const specs = rangeList.split(",").map((spec) => parseRangeSpec(spec, size));
  if (specs.includes("invalid") || specs.every((spec) => spec === "unsatisfiable")) {
    return "unsatisfiable";
  }
  const [first] = specs;
  return specs.length === 1 && typeof first === "object" ? first : null;
}

const imageMime = (file: string) => IMAGE_MIME[path.extname(file).toLowerCase()];
const videoMime = (file: string) => VIDEO_MIME[path.extname(file).toLowerCase()];

function failVideo(res: http.ServerResponse): void {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = "Internal error";
  for (const name of ["Content-Range", "Accept-Ranges", "Cache-Control"]) res.removeHeader(name);
  res.statusCode = 500;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader(EDGE_ERROR_CODE_HEADER, "edge.internal_error");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(body);
}

function sendVideo(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  file: string,
  mime: string,
  size: number,
): void {
  if (res.destroyed || res.closed || req.destroyed) return;
  res.setHeader("X-Content-Type-Options", "nosniff");
  const range = parseByteRange(req.headers.range, size);
  if (range === "unsatisfiable") {
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Range", `bytes */${size}`);
    sendText(res, 416, "Range not satisfiable", "edge.range_not_satisfiable");
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const length = end - start + 1;
  const writeHead = () => {
    res.statusCode = range ? 206 : 200;
    res.setHeader("Content-Type", mime);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=3600, no-transform");
    if (range) res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.setHeader("Content-Length", length);
  };
  if (req.method === "HEAD" || size === 0) {
    writeHead();
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  res.on("close", () => stream.destroy());
  stream.on("error", () => failVideo(res));
  stream.on("end", () => {
    if (stream.bytesRead === length) res.end();
    else failVideo(res);
  });
  stream.on("open", () => {
    writeHead();
    stream.pipe(res, { end: false });
  });
}

async function resolveOpenTarget(
  rawPath: string,
  reveal: boolean,
  roots: readonly string[],
): Promise<OpenTarget> {
  if (!path.isAbsolute(rawPath)) {
    return {
      status: 400,
      message: "Path must be absolute",
      code: "edge.open_local.path_not_absolute",
    };
  }
  let real: string;
  try {
    real = await fsp.realpath(rawPath);
  } catch {
    return { status: 404, message: "Not found", code: "edge.not_found" };
  }
  if (!roots.some((root) => real === root || isInsideDir(real, root))) {
    return { status: 403, message: "Forbidden", code: "edge.forbidden" };
  }
  const stat = await fsp.stat(real);
  if (!stat.isFile() && !(reveal && stat.isDirectory())) {
    return { status: 403, message: "Forbidden", code: "edge.forbidden" };
  }
  if (
    !reveal &&
    ((stat.mode & 0o111) !== 0 || LAUNCHABLE_EXTENSIONS.has(path.extname(real).toLowerCase()))
  ) {
    return {
      status: 403,
      message: "This file can launch a program. Use Reveal in Finder instead.",
      code: "edge.open_local.launchable_file",
    };
  }
  return { real };
}

async function resolveLocalFile<T>(
  res: http.ServerResponse,
  rawPath: string,
  match: (real: string) => T | null | undefined,
): Promise<{ real: string; value: T; size: number } | null> {
  let real: string;
  try {
    real = await fsp.realpath(path.resolve(rawPath));
  } catch {
    sendText(res, 404, "Not found", "edge.not_found");
    return null;
  }
  const value = match(real);
  if (value != null) {
    const stat = await fsp.stat(real);
    if (stat.isFile()) return { real, value, size: stat.size };
  }
  sendText(res, 403, "Forbidden", "edge.forbidden");
  return null;
}

export function createLocalMediaRoutes(ctx: LocalMediaContext): readonly EdgeRoute[] {
  return [
    sameOriginRead({
      path: EDGE_ROUTES.localImage.path,
      methods: EDGE_ROUTES.localImage.methods,
      handle: async ({ res, url }) => {
        const rawPath = url.searchParams.get("path");
        if (!rawPath) {
          sendText(res, 403, "Forbidden", "edge.forbidden");
          return;
        }
        const found = await resolveLocalFile(res, rawPath, (file) =>
          ctx.mediaRoots.some((root) => isInsideDir(file, root)) ? imageMime(file) : null,
        );
        if (!found) return;
        const data = await fsp.readFile(found.real);
        res.setHeader("Content-Type", found.value);
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (found.value === "image/svg+xml") res.setHeader("Content-Security-Policy", "sandbox");
        res.setHeader("Cache-Control", "public, max-age=3600, immutable");
        sendCompressed(res, data);
      },
    }),
    sameOriginRead({
      path: EDGE_ROUTES.localVideo.path,
      methods: EDGE_ROUTES.localVideo.methods,
      handle: async ({ req, res, url }) => {
        const rawPath = url.searchParams.get("path");
        if (!rawPath) {
          sendText(res, 403, "Forbidden", "edge.forbidden");
          return;
        }
        try {
          const found = await resolveLocalFile(res, rawPath, (file) =>
            ctx.mediaRoots.some((root) => isInsideDir(file, root)) ? videoMime(file) : null,
          );
          if (!found) return;
          sendVideo(req, res, found.real, found.value, found.size);
        } catch {
          failVideo(res);
        }
      },
    }),
    strictJsonMutation({
      path: EDGE_ROUTES.openLocal.path,
      method: EDGE_ROUTES.openLocal.method,
      origin: "strict",
      locality: "any",
      maxBytes: MAX_OPEN_BODY_BYTES,
      parse: parseOpenLocalRequest,
      invalidMessage: "Invalid open-local request",
      invalidCode: "edge.open_local.invalid_request",
      handle: async ({ res, body }) => {
        if (!ctx.openLocal) {
          sendText(
            res,
            501,
            "Opening files is only available on macOS",
            "edge.open_local.macos_only",
          );
          return;
        }
        try {
          const target = await resolveOpenTarget(body.path, body.reveal, ctx.allowedImageRoots);
          if (!("real" in target)) {
            sendText(res, target.status, target.message, target.code);
            return;
          }
          await ctx.openLocal(body.reveal ? ["-R", target.real] : [target.real]);
          sendJson(res, 200, { ok: true });
        } catch {
          if (!res.headersSent) sendText(res, 500, "Couldn't open", "edge.open_local.failed");
        }
      },
    }),
    sameOriginRead({
      path: EDGE_ROUTES.localVisual.path,
      methods: EDGE_ROUTES.localVisual.methods,
      handle: async ({ res, url }) => {
        const rawPath = url.searchParams.get("path");
        const token = url.searchParams.get("token") || "";
        if (!rawPath) {
          sendText(res, 403, "Forbidden", "edge.forbidden");
          return;
        }
        if (!TOKEN_RE.test(token)) {
          sendText(res, 400, "Invalid token", "edge.invalid_token");
          return;
        }
        const found = await resolveLocalFile(res, rawPath, (file) =>
          file.endsWith(".html") && isInsideDir(file, ctx.visualsRoot) ? true : null,
        );
        if (!found) return;
        const rawHtml = await fsp.readFile(found.real, "utf8");
        const html = injectVisualBridge(rawHtml, token);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", VISUAL_CSP);
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        sendCompressed(res, html);
      },
    }),
  ];
}
