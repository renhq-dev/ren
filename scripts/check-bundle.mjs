import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { parseSync } from "vite";
import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../src/lib/i18n/locales.ts";

const stylelintReq = createRequire(import.meta.resolve("stylelint/package.json"));
const postcss = stylelintReq("postcss");
const selectorParser = stylelintReq("postcss-selector-parser")();
const MODULE_CLASS = /^_[\w-]{6}$/;

const LIMIT = 3_000_000;
const BUDGET = 2_000_000;
const LAZY_ONLY_INITIAL_CHUNK_RE = /^assets\/_?whats-new-[^/]+\.js$/;
const LAZY_SURFACE_RE =
  /^assets\/(?:SettingsNav|GitWindow|TerminalCanvas|TerminalView|DesignSystemPage|AddHarnessList|xterm)-[^/]+\.js$/;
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

export function measureInitialStaticGraph(outDir, extraEntries = []) {
  const htmlPath = path.join(outDir, "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const { entry, scripts, preloads } = extractStaticAssetPaths(html);
  if (!entry) {
    return { ok: false, error: `check-bundle: no index-*.js entry in ${htmlPath}` };
  }

  const visited = new Map();
  let gzipBytes = 0;
  const queue = [entry, ...scripts, ...preloads, ...extraEntries];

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

function collectModuleClasses(file, lazy) {
  const root = postcss.parse(fs.readFileSync(file, "utf8"), { from: file });
  if (lazy) root.walkAtRules("layer", (layer) => layer.remove());

  const classes = new Set();
  function collect(selector) {
    if (lazy && selector.nodes.some((node) => node.type === "combinator")) return;
    for (const node of selector.nodes) {
      if (node.type === "class" && MODULE_CLASS.test(node.value)) classes.add(node.value);
      if (node.type === "pseudo" && (!lazy || node.value === ":is" || node.value === ":where")) {
        node.nodes.forEach(collect);
      }
    }
  }
  root.walkRules((rule) => {
    if (rule.selector.includes("._")) selectorParser.astSync(rule.selector).nodes.forEach(collect);
  });
  return classes;
}

function findLazyCssCollisions(outDir) {
  const assets = path.join(outDir, "assets");
  const files = fs.readdirSync(assets).filter((file) => file.endsWith(".css"));
  const entry = files.find((file) => file.startsWith("index-"));
  if (!entry) return [];

  const entryClasses = collectModuleClasses(path.join(assets, entry), false);
  const collisions = [];
  for (const file of files) {
    if (file === entry) continue;
    for (const name of collectModuleClasses(path.join(assets, file), true)) {
      if (entryClasses.has(name)) collisions.push(`assets/${file} .${name}`);
    }
  }
  return collisions;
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

  const shell = fs
    .readdirSync(path.join(outDir, "assets"))
    .find((file) => /^AppShell-.*\.js$/.test(file));
  if (shell) {
    const workspace = measureInitialStaticGraph(outDir, ["assets/" + shell]);
    if (!workspace.ok) {
      console.error(workspace.error);
      process.exit(1);
    }
    console.log(
      "check-bundle: including workspace shell " +
        kb(workspace.totalBytes) +
        " raw, " +
        kb(workspace.gzipBytes) +
        " gzip",
    );
    if (workspace.totalBytes >= LIMIT) {
      console.error("check-bundle: workspace startup exceeds " + kb(LIMIT));
      process.exit(1);
    }
  }

  const collisions = findLazyCssCollisions(outDir);
  if (collisions.length) {
    console.error(
      `check-bundle: unlayered lazy CSS overrides entry classes: ${collisions.join(", ")}. Wrap composed primitive self-rules in @layer primitives.`,
    );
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
