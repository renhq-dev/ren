import path from "node:path";
import { contents, tree } from "./git.mjs";

const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const PACKAGE = /^packages\/daemon\/packages\/([^/]+)\/package\.json$/;
const FROM = /\b(import|export)\s+(?:type\s+)?([\w\s{},*$]*?)\s*from\s*["']([^"']+)["']/g;
const LOAD = /\b(?:import|mock|require)\s*\(\s*["']([^"']+)["']|\bimport\s+["']([^"']+)["']/g;
const DECLARED =
  /\bexport\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|const\s+enum|const|let|var|class|interface|type|enum|namespace)\s+([\w$]+)/g;
const DESTRUCTURED = /\bexport\s+(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g;
const LISTED = /\bexport\s+(?:type\s+)?\{([^}]*)\}/g;

const names = (clause, side) =>
  clause
    .split(",")
    .map((part) =>
      part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+|\s*:\s*/)
        .at(side),
    )
    .filter(Boolean);

function parse(text) {
  const parsed = { imports: [], exports: new Set(), stars: [] };
  for (const [, keyword, clause, from] of text.matchAll(FROM)) {
    const [, listed = ""] = clause.match(/\{([^}]*)\}/) ?? [];
    const wanted = names(listed, 0);
    if (keyword === "import" && /^[\w$]/.test(clause)) wanted.push("default");
    if (keyword === "export" && clause.trim() === "*") parsed.stars.push(from);
    const [, namespace] = clause.match(/^\*\s+as\s+([\w$]+)/) ?? [];
    if (keyword === "export" && namespace) parsed.exports.add(namespace);
    parsed.imports.push({ from, wanted });
  }
  for (const [, called, bare] of text.matchAll(LOAD))
    parsed.imports.push({ from: called ?? bare, wanted: [] });
  for (const [, name] of text.matchAll(DECLARED)) parsed.exports.add(name);
  for (const [, clause] of text.matchAll(DESTRUCTURED))
    for (const name of names(clause, -1)) parsed.exports.add(name);
  for (const [, clause] of text.matchAll(LISTED))
    for (const name of names(clause, -1)) parsed.exports.add(name);
  if (/\bexport\s+default\b/.test(text)) parsed.exports.add("default");
  return parsed;
}

const parsedBlobs = new Map();

function exportsOf(text) {
  try {
    return JSON.parse(text).exports ?? {};
  } catch {
    return null;
  }
}

function load(rev) {
  const files = new Map([...tree(rev)].filter(([, { mode }]) => mode.startsWith("100")));
  const wanted = [...files].filter(([file]) => SOURCE.test(file) || PACKAGE.test(file));
  const missing = wanted.map(([, { blob }]) => blob).filter((blob) => !parsedBlobs.has(blob));
  const data = missing.length ? contents(missing) : new Map();
  const sources = new Map();
  const manifests = new Map();
  for (const [file, { blob }] of wanted) {
    if (!parsedBlobs.has(blob)) {
      const text = data.get(blob).toString();
      parsedBlobs.set(blob, SOURCE.test(file) ? parse(text) : exportsOf(text));
    }
    if (SOURCE.test(file)) sources.set(file, parsedBlobs.get(blob));
    else manifests.set(PACKAGE.exec(file)[1], parsedBlobs.get(blob));
  }
  return { files, sources, manifests };
}

function locate(files, target) {
  const stem = target.replace(/\.[cm]?jsx?$/, "");
  const ends = [
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".d.ts",
    ".js",
    ".mjs",
    "/index.ts",
    "/index.tsx",
    "/index.js",
  ];
  return (
    [target, ...ends.map((end) => stem + end), ...ends.map((end) => target + end)].find((file) =>
      files.has(file),
    ) ?? null
  );
}

function resolve({ files, manifests }, importer, from) {
  const spec = from.replace(/\?.*$/, "");
  if (spec.startsWith("."))
    return locate(files, path.posix.join(path.posix.dirname(importer), spec));
  const [, name, rest] = spec.match(/^@ren\/([^/]+)(\/.*)?$/) ?? [];
  if (spec.startsWith("@server/"))
    return locate(files, spec.replace("@server/", "packages/daemon/packages/server/src/"));
  if (!name || manifests.get(name) === null) return undefined;
  if (!manifests.has(name)) return null;
  const entry = `.${rest ?? ""}`;
  const known = manifests.get(name);
  const key =
    Object.keys(known).find((item) => item === entry) ??
    Object.keys(known).find((item) => item.endsWith("*") && entry.startsWith(item.slice(0, -1)));
  if (!key) return null;
  const file = known[key].source ?? known[key].default ?? known[key];
  if (typeof file !== "string") return undefined;
  const source = file
    .replace("*", entry.slice(key.length - 1))
    .replace(/^\.\/dist\/(?:server\/(?=(?:server|terminal|utils)\/))?/, "./src/");
  return locate(files, path.posix.join(`packages/daemon/packages/${name}`, source));
}

function broken(rev) {
  const repo = load(rev);
  const exported = new Map();
  const namesIn = (file) => {
    if (exported.has(file)) return exported.get(file);
    const { exports, stars } = repo.sources.get(file);
    const all = new Set(exports);
    exported.set(file, all);
    for (const star of stars) {
      const target = resolve(repo, file, star);
      if (target === undefined || (target && !repo.sources.has(target))) all.add("*");
      else if (target) for (const name of namesIn(target)) if (name !== "default") all.add(name);
    }
    return all;
  };
  const problems = new Set();
  for (const [file, { imports }] of repo.sources) {
    for (const { from, wanted } of imports) {
      const target = resolve(repo, file, from);
      if (target === null) problems.add(`${file} imports ${from}, which doesn't exist`);
      if (!target || !repo.sources.has(target)) continue;
      const available = namesIn(target);
      if (available.has("*")) continue;
      for (const name of wanted)
        if (!available.has(name))
          problems.add(`${file} imports ${name} from ${from}, which doesn't export it`);
    }
  }
  return problems;
}

export function newlyBroken(before, after) {
  const old = broken(before);
  return [...broken(after)].filter((problem) => !old.has(problem));
}
