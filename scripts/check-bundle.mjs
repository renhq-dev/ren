import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "vite";

const LIMIT = 3_000_000;
const BUDGET = 2_000_000;
const LAZY_ONLY_INITIAL_CHUNK_RE = /^assets\/_?whats-new-[^/]+\.js$/;

function extractStaticAssetPaths(html) {
  const entry = /<script[^>]*type="module"[^>]*src="\/?(assets\/index-[^"]+\.js)"/.exec(html)?.[1];
  const preloads = [];
  for (const match of html.matchAll(
    /<link[^>]*rel="modulepreload"[^>]*href="\/?(assets\/[^"]+\.js)"/g,
  )) {
    if (match[1]) preloads.push(match[1]);
  }
  return { entry, preloads };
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

function measureInitialStaticGraph(outDir) {
  const htmlPath = path.join(outDir, "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const { entry, preloads } = extractStaticAssetPaths(html);
  if (!entry) {
    return { ok: false, error: `check-bundle: no index-*.js entry in ${htmlPath}` };
  }

  const visited = new Map();
  const queue = [entry, ...preloads];

  while (queue.length > 0) {
    const relAsset = queue.shift();
    if (!relAsset || visited.has(relAsset)) continue;
    if (LAZY_ONLY_INITIAL_CHUNK_RE.test(relAsset)) {
      return {
        ok: false,
        error: `check-bundle: lazy release-note chunk ${relAsset} leaked into initial static graph`,
      };
    }
    const fullPath = path.join(outDir, relAsset);
    if (!fs.existsSync(fullPath)) {
      return {
        ok: false,
        error: `check-bundle: missing static chunk ${relAsset} referenced in initial graph`,
      };
    }
    const stat = fs.statSync(fullPath);
    visited.set(relAsset, stat.size);

    const code = fs.readFileSync(fullPath, "utf8");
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

  const { entry, chunks, totalBytes } = measurement;
  const label = chunks.length === 1 ? entry : `${entry} (+ ${chunks.length - 1} static chunks)`;

  if (totalBytes >= LIMIT) {
    console.error(
      `check-bundle: ${label} is ${kb(totalBytes)}, over the ${kb(LIMIT)} limit. Lazy-load dialog bodies inside LazyBoundary or move rarely used code behind a dynamic import().`,
    );
    process.exit(1);
  }

  console.log(
    `check-bundle: ${label} is ${kb(totalBytes)} (limit ${kb(LIMIT)}, budget ${kb(BUDGET)})`,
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
