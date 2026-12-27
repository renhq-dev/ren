import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { parseSync } from "vite";
import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../src/lib/i18n/locales.ts";

const LIMIT = 3_000_000;
const BUDGET = 2_000_000;
const LAZY_ONLY_INITIAL_CHUNK_RE = /^assets\/_?whats-new-[^/]+\.js$/;
const LAZY_SURFACE_RE =
  /^assets\/(?:SettingsNav|GitWindow|HeartbeatView|RightSidebar|LocationPicker)-[^/]+\.js$/;
const NON_EN_LOCALES = [...SUPPORTED_LOCALES.filter((locale) => locale !== "en"), PSEUDO_LOCALE];
const NON_EN_LOCALE_PATTERN = [...NON_EN_LOCALES]
  .sort((a, b) => b.length - a.length)
  .map((locale) => locale.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const NON_EN_LOCALE_INITIAL_CHUNK_RE = new RegExp(
  `^assets\\/(?:_?i18n-catalog-)?(${NON_EN_LOCALE_PATTERN})-[A-Za-z0-9_-]{6,12}\\.js$`,
);

function extractStaticAssetPaths(html) {
  let entry;
  const scripts = [];
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = match[1] ?? "";
    if (!/\btype\s*=\s*["']module["']/i.test(attrs)) continue;
    const src = /\bsrc\s*=\s*["']\/?(assets\/[^"'?#]+\.js)(?:[?#][^"']*)?["']/i.exec(attrs)?.[1];
    if (!src) continue;
    if (!entry && /^assets\/index-[^/]+\.js$/.test(src)) entry = src;
    else scripts.push(src);
  }
  const preloads = [];
  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1] ?? "";
    if (!/\brel\s*=\s*["']modulepreload["']/i.test(attrs)) continue;
    const href = /\bhref\s*=\s*["']\/?(assets\/[^"'?#]+\.js)(?:[?#][^"']*)?["']/i.exec(attrs)?.[1];
    if (href) preloads.push(href);
  }
  return { entry, scripts, preloads };
}

function collectStaticImportSpecifiers(relAsset, code) {
  let result;
  try {
    result = parseSync(relAsset, code, { lang: "js" });
  } catch {
    return [];
  }
  if (result.errors.length > 0) return [];

  const specs = new Set();
  for (const item of result.module.staticImports) {
    specs.add(item.moduleRequest.value);
  }
  for (const item of result.module.staticExports) {
    for (const entry of item.entries) {
      if (entry.moduleRequest) specs.add(entry.moduleRequest.value);
    }
  }
  return [...specs];
}

function resolveRelativeAsset(fromRel, specifier) {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return null;
  const clean = specifier.split(/[?#]/)[0] ?? "";
  if (!clean.endsWith(".js") && !clean.endsWith(".mjs")) return null;
  if (clean.startsWith("/")) return clean.slice(1);
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), clean));
}

export function measureInitialStaticGraph(outDir) {
  const htmlPath = path.join(outDir, "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const { entry, scripts, preloads } = extractStaticAssetPaths(html);
  if (!entry) {
    return { ok: false, error: `check-bundle: no index-*.js entry in ${htmlPath}` };
  }

  const visited = new Map();
  let gzipBytes = 0;
  const queue = [entry, ...scripts, ...preloads];

  while (queue.length > 0) {
    const relAsset = queue.shift();
    if (!relAsset || visited.has(relAsset)) continue;
    if (LAZY_ONLY_INITIAL_CHUNK_RE.test(relAsset)) {
      return {
        ok: false,
        error: `check-bundle: lazy release-note chunk ${relAsset} leaked into initial static graph`,
      };
    }
    if (LAZY_SURFACE_RE.test(relAsset)) {
      return {
        ok: false,
        error: `check-bundle: lazy UI chunk ${relAsset} leaked into initial static graph`,
      };
    }
    const leakedLocale = NON_EN_LOCALE_INITIAL_CHUNK_RE.exec(relAsset)?.[1];
    if (leakedLocale) {
      return {
        ok: false,
        error: `check-bundle: non-English locale catalog chunk ${relAsset} (${leakedLocale}) leaked into initial static graph`,
      };
    }
    const fullPath = path.join(outDir, relAsset);
    if (!fs.existsSync(fullPath)) {
      return {
        ok: false,
        error: `check-bundle: missing static chunk ${relAsset} referenced in initial graph`,
      };
    }
    const bytes = fs.readFileSync(fullPath);
    visited.set(relAsset, bytes.length);
    gzipBytes += gzipSync(bytes).length;
    const code = bytes.toString("utf8");
    for (const spec of collectStaticImportSpecifiers(relAsset, code)) {
      const target = resolveRelativeAsset(relAsset, spec);
      if (target && !visited.has(target)) queue.push(target);
    }
  }

  let totalBytes = 0;
  for (const bytes of visited.values()) totalBytes += bytes;

  return {
    ok: true,
    entry,
    chunks: [...visited.entries()].map(([file, bytes]) => ({ file, bytes })),
    totalBytes,
    gzipBytes,
  };
}

const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const over = (bytes) => (bytes < 1000 ? `${bytes} B` : kb(bytes));

function main() {
  const outDir = path.resolve(process.argv[2] ?? "dist");
  const measurement = measureInitialStaticGraph(outDir);
  if (!measurement.ok) {
    console.error(measurement.error);
    process.exit(1);
  }

  const { entry, chunks, totalBytes, gzipBytes } = measurement;
  const label = chunks.length === 1 ? entry : `${entry} (+ ${chunks.length - 1} static chunks)`;

  if (totalBytes >= LIMIT) {
    console.error(
      `check-bundle: ${label} is ${kb(totalBytes)}, over the ${kb(LIMIT)} limit. Lazy-load dialog bodies inside LazyBoundary or move rarely used code behind a dynamic import().`,
    );
    process.exit(1);
  }

  console.log(
    `check-bundle: ${label} is ${kb(totalBytes)} (limit ${kb(LIMIT)}, budget ${kb(BUDGET)}) — ${totalBytes} B raw, ${gzipBytes} B gzip`,
  );

  if (totalBytes > BUDGET) {
    console.warn(
      `check-bundle: warning: ${label} is ${kb(totalBytes)}, ${over(totalBytes - BUDGET)} over the ${kb(BUDGET)} budget. Lazy-load dialog bodies inside LazyBoundary or move rarely used code behind a dynamic import().`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
