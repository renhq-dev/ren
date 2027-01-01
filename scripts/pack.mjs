import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DAEMON_PACKAGES = path.join(ROOT, "packages/daemon/packages");
const REPOSITORY = "https://github.com/renhq-dev/ren.git";
const GITHUB_BLOB = "https://github.com/renhq-dev/ren/blob/main/";
const GITHUB_RAW = "https://raw.githubusercontent.com/renhq-dev/ren/main/";
const ENGINES = { node: ">=22.18.0" };
const SHARED = { license: "Apache-2.0", homepage: "https://renhq.dev", engines: ENGINES };
const DOCS = ["LICENSE", "NOTICE", "README.md"];

const VENDORED = ["cli", "server", "client", "protocol", "plugin"];
const CLAUDE_SDK = "@anthropic-ai/claude-agent-sdk";
export const BUNDLED_THIRD_PARTY = [CLAUDE_SDK];
export const ESBUILT_THIRD_PARTY = { "@opencode/client": [".", "./service"] };
const CLI_BUNDLED = new Set(["@clack/prompts", "chalk", "commander", "mime-types"]);
const RUNTIME_ONLY = new Set(["@ren/server", CLAUDE_SDK, "@opencode-ai/sdk"]);
const SERVER_FIXTURES = new Set([
  "dist/server/server/agent/timeline/testing.js",
  "dist/server/server/ren/pr-watch/testkit.js",
  "dist/server/server/agent/providers/pi/extensions/subagent-fixture-test.js",
  "dist/server/server/agent/providers/pi/extensions/task-fixture-test.js",
  "dist/server/server/agent/providers/claude/replay-memory.fixture.js",
  "dist/server/server/agent/providers/claude/test-rewind-claude-sdk.js",
  "dist/server/server/agent/providers/opencode/test-server-manager.js",
  "dist/server/server/agent/rewind/test-rewind-session.js",
]);
const STRIPPED_FIELDS = new Set([
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "optionalDependencies",
  "overrides",
  "scripts",
  "publishConfig",
  "private",
]);

const sorted = (record) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const isInternal = (name) => name.startsWith("@ren/");

export function planDependencies(manifests, vendored = []) {
  const vendoredNames = new Set(vendored.map((manifest) => manifest.name));
  const top = {};
  const nested = [];
  const claim = (owner, name, range, nestable) => {
    if (isInternal(name) || vendoredNames.has(name)) return;
    if (top[name] === undefined) top[name] = range;
    else if (top[name] !== range) {
      if (!nestable)
        throw new Error(
          `pack: ${owner} needs ${name}@${range}, but the daemon already pins ${top[name]}`,
        );
      nested.push({ owner, name, version: range });
    }
  };
  for (const manifest of manifests) {
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
      if (manifest.name === "@ren/cli" && CLI_BUNDLED.has(name)) continue;
      claim(manifest.name, name, range, true);
    }
  }
  for (const manifest of vendored) {
    for (const [name, range] of Object.entries(manifest.dependencies ?? {}))
      claim(manifest.name, name, range, false);
  }
  return { dependencies: sorted(top), nested };
}

function keepFile(name, file) {
  if (RUNTIME_ONLY.has(name) && file.endsWith(".d.ts"))
    return name === "@ren/server" && !file.startsWith("dist/");
  if (name === "@agentclientprotocol/sdk" && file.startsWith("dist/"))
    return (
      !/\.(js\.map|test\.(js|d\.ts))$/.test(file) && !/^dist\/examples\/.*\.(js|d\.ts)$/.test(file)
    );
  if (name === "@ren/server" && file.startsWith("dist/server/"))
    return !/\/test-(utils|fixtures)\/.*\.js$/.test(file) && !SERVER_FIXTURES.has(file);
  return name !== CLAUDE_SDK || (file !== "browser-sdk.js" && file !== "bridge.mjs");
}

export function vendoredManifest(manifest, nested = [], extraFiles = []) {
  const kept = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => !STRIPPED_FIELDS.has(key)),
  );
  if (RUNTIME_ONLY.has(manifest.name)) {
    delete kept.types;
    kept.exports = {};
    for (const [subpath, conditions] of Object.entries(manifest.exports)) {
      const runtime = Object.fromEntries(
        Object.entries(conditions).filter(
          ([key, file]) =>
            key !== "types" && key !== "source" && keepFile(manifest.name, file.slice(2)),
        ),
      );
      if (Object.keys(runtime).length) kept.exports[subpath] = runtime;
    }
  }
  if (manifest.name === CLAUDE_SDK)
    kept.files = manifest.files.filter((file) => keepFile(manifest.name, file));
  if (extraFiles.length > 0) kept.files = [...(manifest.files ?? []), ...extraFiles];
  const dependencies = Object.fromEntries(nested.map(({ name, version }) => [name, version]));
  return nested.length > 0 ? { ...kept, dependencies: sorted(dependencies) } : kept;
}

export function daemonManifest({ version, dependencies, bundled }) {
  return {
    name: "@renhq/daemon",
    version,
    description: "The ren daemon: runs and supervises your AI coding agents",
    ...SHARED,
    repository: { type: "git", url: REPOSITORY, directory: "packages/daemon" },
    type: "module",
    bin: { "ren-daemon": "bin/ren-daemon.mjs" },
    files: ["bin", "NOTICE"],
    dependencies: sorted({ ...dependencies, ...bundled }),
    bundleDependencies: Object.keys(bundled).sort(),
  };
}

export function daemonPackage({ version, manifests, vendored }) {
  const plan = planDependencies(manifests, vendored);
  const bundled = Object.fromEntries(
    [...manifests, ...vendored].map((manifest) => [manifest.name, manifest.version]),
  );
  return {
    nested: plan.nested,
    manifest: daemonManifest({ version, dependencies: plan.dependencies, bundled }),
  };
}

export function appManifest({ version }) {
  return {
    name: "renhq",
    version,
    description: "ren: a web, PWA, and desktop workspace for AI coding agents",
    ...SHARED,
    repository: { type: "git", url: REPOSITORY },
    type: "module",
    bin: { ren: "bin/ren.mjs" },
    files: ["bin", "dist", "NOTICE"],
    dependencies: { "@renhq/daemon": version },
  };
}

function packReport(json) {
  const parsed = JSON.parse(json);
  return Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
}

function packedFiles(dir) {
  const json = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: dir,
    encoding: "utf8",
  });
  return packReport(json).files.map((file) => file.path);
}

function copyFiles(from, to, files) {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    copyFileSync(realpathSync(path.join(from, file)), path.join(to, file));
  }
}

function copyPackage(from, to, name) {
  const root = realpathSync(from);
  cpSync(root, to, {
    recursive: true,
    dereference: true,
    filter: (source) => {
      const file = path.relative(root, source);
      return !file.split(path.sep).includes("node_modules") && keepFile(name, file);
    },
  });
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function vendorPackage(source, target) {
  const manifest = readJson(path.join(source, "package.json"));
  copyPackage(source, target, manifest.name);
  writeJson(path.join(target, "package.json"), vendoredManifest(manifest));
  return manifest;
}

export async function esbuildPackage(source, target, subpaths) {
  const root = realpathSync(source);
  const manifest = readJson(path.join(root, "package.json"));
  const entry = (subpath) => (subpath === "." ? "index" : subpath.slice(2));
  const { build } = await import("esbuild");
  const { metafile } = await build({
    entryPoints: Object.fromEntries(
      subpaths.map((subpath) => [
        entry(subpath),
        path.join(root, manifest.exports[subpath].import),
      ]),
    ),
    absWorkingDir: root,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    splitting: true,
    treeShaking: true,
    outdir: path.join(target, "dist"),
    metafile: true,
    logLevel: "warning",
  });
  const foreign = Object.keys(metafile.inputs).filter((input) => input.startsWith(".."));
  if (foreign.length > 0)
    throw new Error(
      `pack: ${manifest.name} bundles code from outside itself: ${foreign.join(", ")}`,
    );
  const bundled = {
    name: manifest.name,
    version: manifest.version,
    type: "module",
    license: manifest.license,
    exports: Object.fromEntries(
      subpaths.map((subpath) => [subpath, `./dist/${entry(subpath)}.js`]),
    ),
  };
  writeJson(path.join(target, "package.json"), bundled);
  if (existsSync(path.join(root, "LICENSE")))
    copyFileSync(path.join(root, "LICENSE"), path.join(target, "LICENSE"));
  return bundled;
}

function pnpmConfig(key) {
  const raw = execFileSync("pnpm", ["config", "get", key, "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
  return raw && raw !== "undefined" ? JSON.parse(raw) : {};
}

export function rewriteReadmeForNpm(markdown) {
  return markdown
    .replace(
      /(<img\b[^>]*\bsrc=")(?!https?:\/\/|data:)([^"]+)(")/g,
      (_, prefix, target, suffix) =>
        `${prefix}${GITHUB_RAW}${target.replace(/^\.\//, "")}${suffix}`,
    )
    .replace(
      /(<a\b[^>]*\bhref=")(?!https?:\/\/|#|mailto:)([^"]+)(")/g,
      (_, prefix, target, suffix) =>
        `${prefix}${GITHUB_BLOB}${target.replace(/^\.\//, "")}${suffix}`,
    )
    .replace(
      /(\[[^\]]+\]\()(?!https?:\/\/|#|mailto:)([^)\s]+)(\))/g,
      (_, prefix, target, suffix) =>
        `${prefix}${GITHUB_BLOB}${target.replace(/^\.\//, "")}${suffix}`,
    );
}

function writeDocs(dir) {
  for (const doc of DOCS) {
    const source = path.join(ROOT, doc);
    const target = path.join(dir, doc);
    if (doc === "README.md") {
      writeFileSync(target, rewriteReadmeForNpm(readFileSync(source, "utf8")));
    } else {
      copyFileSync(source, target);
    }
  }
}

export async function stageDaemon(dir, version) {
  const modules = path.join(dir, "node_modules");
  const packageDirs = VENDORED.map((name) => path.join(DAEMON_PACKAGES, name));
  const manifests = packageDirs.map((pkgDir) => readJson(path.join(pkgDir, "package.json")));
  const renBuild = path.join(DAEMON_PACKAGES, "server/dist/.ren-build");
  if (!existsSync(renBuild)) throw new Error("pack: run pnpm run build:daemon first");

  const patched = Object.keys(pnpmConfig("patchedDependencies")).map((key) =>
    key.slice(0, key.lastIndexOf("@")),
  );
  const sourceOf = (name) => {
    const owner = packageDirs.find((pkgDir) =>
      existsSync(path.join(pkgDir, "node_modules", name, "package.json")),
    );
    if (!owner) throw new Error(`pack: no daemon package depends on ${name}`);
    return path.join(owner, "node_modules", name);
  };
  const vendoredSources = [...new Set([...patched, ...BUNDLED_THIRD_PARTY])].map(sourceOf);
  const vendored = vendoredSources.map((source) => readJson(path.join(source, "package.json")));
  const esbuilt = await Promise.all(
    Object.entries(ESBUILT_THIRD_PARTY).map(([name, subpaths]) =>
      esbuildPackage(sourceOf(name), path.join(modules, name), subpaths),
    ),
  );
  const daemon = daemonPackage({
    version,
    manifests,
    vendored: [...vendored, ...esbuilt],
  });

  manifests.forEach((manifest, i) => {
    const target = path.join(modules, manifest.name);
    const files = packedFiles(packageDirs[i]).filter((file) => keepFile(manifest.name, file));
    copyFiles(packageDirs[i], target, files);
    const nested = daemon.nested.filter((entry) => entry.owner === manifest.name);
    for (const entry of nested) {
      const source = path.join(packageDirs[i], "node_modules", entry.name);
      const found = readJson(path.join(source, "package.json"));
      if (found.version !== entry.version)
        throw new Error(
          `pack: ${manifest.name} resolved ${entry.name}@${found.version}, not ${entry.version}`,
        );
      if (Object.keys(found.dependencies ?? {}).length > 0)
        throw new Error(`pack: can't nest ${entry.name}, which has dependencies`);
      copyPackage(source, path.join(target, "node_modules", entry.name), entry.name);
      writeJson(
        path.join(target, "node_modules", entry.name, "package.json"),
        vendoredManifest(found),
      );
    }
    const extraFiles = manifest.name === "@ren/server" ? [`dist/${path.basename(renBuild)}`] : [];
    writeJson(path.join(target, "package.json"), vendoredManifest(manifest, nested, extraFiles));
  });
  copyFileSync(renBuild, path.join(modules, "@ren/server/dist/.ren-build"));
  vendored.forEach((manifest, i) =>
    vendorPackage(vendoredSources[i], path.join(modules, manifest.name)),
  );

  mkdirSync(path.join(dir, "bin"), { recursive: true });
  writeFileSync(
    path.join(dir, "bin/ren-daemon.mjs"),
    '#!/usr/bin/env -S node --disable-warning=DEP0040\nimport "@ren/cli/dist/index.js";\n',
    { mode: 0o755 },
  );
  writeJson(path.join(dir, "package.json"), daemon.manifest);
  writeDocs(dir);
}

export async function stageApp(dir, version, webDist) {
  const manifest = path.join(webDist, "manifest.json");
  if (!existsSync(manifest) || !existsSync(path.join(webDist, "index.html"))) {
    throw new Error(`pack: ${webDist} has no web build; run pnpm run build first`);
  }
  if (readJson(manifest).appVersion !== version)
    throw new Error(`pack: ${manifest} was built for another version`);
  const { build } = await import("esbuild");
  await build({
    stdin: {
      contents:
        'import { main } from "./server/cli.ts";\nprocess.exitCode = await main(process.argv.slice(2));\n',
      resolveDir: ROOT,
      sourcefile: "ren.ts",
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: path.join(dir, "bin/ren.mjs"),
    banner: {
      js: '#!/usr/bin/env node\nimport { createRequire as __renCreateRequire } from "node:module";\nconst require = __renCreateRequire(import.meta.url);',
    },
    define: {
      "import.meta.main": "false",
      "process.env.WS_NO_BUFFER_UTIL": '"1"',
      "process.env.WS_NO_UTF_8_VALIDATE": '"1"',
    },
    legalComments: "none",
    logLevel: "warning",
  });
  cpSync(webDist, path.join(dir, "dist"), { recursive: true });
  const protocol =
    await import("../packages/daemon/packages/server/dist/server/terminal/terminal-worker-protocol.js");
  writeJson(path.join(dir, "package.json"), {
    ...appManifest({ version }),
    terminalWorker: {
      protocolVersion: protocol.TERMINAL_WORKER_PROTOCOL_VERSION,
      renProtocolVersion: protocol.REN_TERMINAL_WORKER_PROTOCOL_VERSION,
    },
  });
  writeDocs(dir);
}

export function npmPack(dir, out) {
  const report = packReport(
    execFileSync("npm", ["pack", "--json", "--pack-destination", out], {
      cwd: dir,
      encoding: "utf8",
    }),
  );
  return {
    file: path.join(out, report.filename),
    size: report.size,
    unpackedSize: report.unpackedSize,
    entries: report.entryCount,
  };
}

export function parsePackArgs(argv) {
  const options = { out: path.join(ROOT, ".release"), dist: path.join(ROOT, "dist") };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, "");
    if (!(key in options) || argv[i + 1] === undefined)
      throw new Error(`usage: node scripts/pack.mjs [--out <dir>] [--dist <dir>]`);
    options[key] = path.resolve(argv[++i]);
  }
  return options;
}

async function main() {
  const { out, dist } = parsePackArgs(process.argv.slice(2));
  const { version } = readJson(path.join(ROOT, "package.json"));
  const work = mkdtempSync(path.join(os.tmpdir(), "ren-pack-"));
  try {
    const daemonDir = path.join(work, "daemon");
    const appDir = path.join(work, "renhq");
    await stageDaemon(daemonDir, version);
    await stageApp(appDir, version, dist);
    mkdirSync(out, { recursive: true });
    for (const packed of [npmPack(daemonDir, out), npmPack(appDir, out)]) {
      const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
      console.log(
        `pack: ${packed.file} (${mb(packed.size)} packed, ${mb(packed.unpackedSize)} unpacked, ${packed.entries} files)`,
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
