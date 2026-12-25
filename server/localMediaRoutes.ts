import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { injectVisualBridge, VISUAL_CSP } from "../src/lib/visuals/visualBridge.ts";
import {
  hasStrictOrigin,
  isJsonContentType,
  readJsonBody,
  sendCompressed,
  sendJson,
  sendText,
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
type OpenTarget = { real: string } | { status: number; message: string };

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

export function canonicalDir(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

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
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = "Internal error";
  for (const name of ["Content-Range", "Accept-Ranges", "Cache-Control"]) res.removeHeader(name);
  res.statusCode = 500;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(body);
}

async function sendVideo(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  file: string,
  mime: string,
): Promise<void> {
  const { size } = await fsp.stat(file);
  if (res.destroyed || res.closed || req.destroyed) return;
  res.setHeader("X-Content-Type-Options", "nosniff");
  const range = parseByteRange(req.headers.range, size);
  if (range === "unsatisfiable") {
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Range", `bytes */${size}`);
    sendText(res, 416, "Range not satisfiable");
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const writeHead = () => {
    res.statusCode = range ? 206 : 200;
    res.setHeader("Content-Type", mime);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=3600, no-transform");
    if (range) res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.setHeader("Content-Length", size === 0 ? 0 : end - start + 1);
  };
  if (req.method === "HEAD" || size === 0) {
    writeHead();
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  res.on("close", () => stream.destroy());
  stream.on("error", () => failVideo(res));
  stream.on("open", () => {
    writeHead();
    stream.pipe(res);
  });
}

async function resolveOpenTarget(
  rawPath: string,
  reveal: boolean,
  roots: readonly string[],
): Promise<OpenTarget> {
  if (!path.isAbsolute(rawPath)) return { status: 400, message: "Path must be absolute" };
  let real: string;
  try {
    real = await fsp.realpath(rawPath);
  } catch {
    return { status: 404, message: "Not found" };
  }
  if (!roots.some((root) => real === root || isInsideDir(real, root))) {
    return { status: 403, message: "Forbidden" };
  }
  const stat = await fsp.stat(real);
  if (!stat.isFile() && !(reveal && stat.isDirectory()))
    return { status: 403, message: "Forbidden" };
  if (
    !reveal &&
    ((stat.mode & 0o111) !== 0 || LAUNCHABLE_EXTENSIONS.has(path.extname(real).toLowerCase()))
  ) {
    return {
      status: 403,
      message: "This file can launch a program. Use Reveal in Finder instead.",
    };
  }
  return { real };
}

async function resolveLocalFile(
  res: http.ServerResponse,
  rawPath: string,
  isAllowed: (real: string) => boolean,
): Promise<string | null> {
  let real: string;
  try {
    real = await fsp.realpath(path.resolve(rawPath));
  } catch {
    sendText(res, 404, "Not found");
    return null;
  }
  if (!isAllowed(real) || !(await fsp.stat(real)).isFile()) {
    sendText(res, 403, "Forbidden");
    return null;
  }
  return real;
}

export function handleLocalMediaRoute(
  url: URL,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: LocalMediaContext,
): boolean {
  if (url.pathname === "/local-image") {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method not allowed");
      return true;
    }
    const rawPath = url.searchParams.get("path");
    if (!rawPath) {
      sendText(res, 403, "Forbidden");
      return true;
    }
    void (async () => {
      try {
        const real = await resolveLocalFile(
          res,
          rawPath,
          (file) =>
            Boolean(imageMime(file)) && ctx.mediaRoots.some((root) => isInsideDir(file, root)),
        );
        if (!real) return;
        const mime = imageMime(real);
        if (!mime) {
          sendText(res, 403, "Forbidden");
          return;
        }
        const data = await fsp.readFile(real);
        res.setHeader("Content-Type", mime);
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (mime === "image/svg+xml") res.setHeader("Content-Security-Policy", "sandbox");
        res.setHeader("Cache-Control", "public, max-age=3600, immutable");
        sendCompressed(res, data);
      } catch {
        sendText(res, 500, "Internal error");
      }
    })();
    return true;
  }

  if (url.pathname === "/local-video") {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method not allowed");
      return true;
    }
    const rawPath = url.searchParams.get("path");
    if (!rawPath) {
      sendText(res, 403, "Forbidden");
      return true;
    }
    void (async () => {
      try {
        const real = await resolveLocalFile(
          res,
          rawPath,
          (file) =>
            Boolean(videoMime(file)) && ctx.mediaRoots.some((root) => isInsideDir(file, root)),
        );
        if (!real) return;
        const mime = videoMime(real);
        if (!mime) {
          sendText(res, 403, "Forbidden");
          return;
        }
        await sendVideo(req, res, real, mime);
      } catch {
        failVideo(res);
      }
    })();
    return true;
  }

  if (url.pathname === "/api/open-local") {
    if (req.method !== "POST") {
      sendText(res, 405, "Method not allowed");
      return true;
    }
    if (!hasStrictOrigin(req)) {
      sendText(res, 403, "Forbidden");
      return true;
    }
    if (!isJsonContentType(req.headers["content-type"])) {
      sendText(res, 415, "Expected application/json");
      return true;
    }
    if (!ctx.openLocal) {
      sendText(res, 501, "Opening files is only available on macOS");
      return true;
    }
    const openLocal = ctx.openLocal;
    void readJsonBody(req, MAX_OPEN_BODY_BYTES).then(
      async (body) => {
        const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
        const rawPath = typeof rec.path === "string" ? rec.path : "";
        const reveal = rec.reveal === true;
        if (!rawPath) {
          sendText(res, 400, "Missing path");
          return;
        }
        try {
          const target = await resolveOpenTarget(rawPath, reveal, ctx.allowedImageRoots);
          if (!("real" in target)) {
            sendText(res, target.status, target.message);
            return;
          }
          await openLocal(reveal ? ["-R", target.real] : [target.real]);
          sendJson(res, 200, { ok: true });
        } catch {
          if (!res.headersSent) sendText(res, 500, "Couldn't open");
        }
      },
      () => {
        if (!res.writableEnded && !res.destroyed) sendText(res, 400, "Invalid payload");
      },
    );
    return true;
  }

  if (url.pathname === "/local-visual") {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method not allowed");
      return true;
    }
    const rawPath = url.searchParams.get("path");
    const token = url.searchParams.get("token") || "";
    if (!rawPath) {
      sendText(res, 403, "Forbidden");
      return true;
    }
    if (!TOKEN_RE.test(token)) {
      sendText(res, 400, "Invalid token");
      return true;
    }
    void (async () => {
      try {
        const real = await resolveLocalFile(
          res,
          rawPath,
          (file) => file.endsWith(".html") && isInsideDir(file, ctx.visualsRoot),
        );
        if (!real) return;
        const rawHtml = await fsp.readFile(real, "utf8");
        const html = injectVisualBridge(rawHtml, token);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", VISUAL_CSP);
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        sendCompressed(res, html);
      } catch {
        sendText(res, 500, "Internal error");
      }
    })();
    return true;
  }

  return false;
}
