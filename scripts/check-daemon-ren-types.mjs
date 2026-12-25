import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const TSCONFIG = "packages/daemon/tsconfig.ren.json";
const FILE_DIAGNOSTIC_RE = /^(.+?)\(\d+,\d+\):\s+(?:error|warning|message)\s+TS\d+:/;
const GLOBAL_DIAGNOSTIC_RE = /^(?:error|warning|message)\s+TS\d+:/;
const REN_DAEMON_PATH_RE = /^packages\/daemon\/packages\/[^/]+\/src\/(?:.+\/)?ren\/.+\.ts$/;
const UPSTREAM_DAEMON_SOURCE_RE = /^packages\/daemon\/packages\/[^/]+\/src\/.+\.tsx?$/;

function normalizePath(rawPath, root = ROOT) {
  const trimmed = rawPath.trim();
  const rel = path.isAbsolute(trimmed) ? path.relative(root, trimmed) : trimmed;
  return rel.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function isRenDaemonPath(rawPath, root = ROOT) {
  return REN_DAEMON_PATH_RE.test(normalizePath(rawPath, root));
}

function isSkippableUpstreamDaemonPath(rawPath, root = ROOT) {
  const normalized = normalizePath(rawPath, root);
  return UPSTREAM_DAEMON_SOURCE_RE.test(normalized) && !REN_DAEMON_PATH_RE.test(normalized);
}

export function partitionTscOutput(output, root = ROOT) {
  const renDiagnostics = [];
  const skippedUpstream = [];
  const otherLines = [];
  let currentTarget = null;

  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fileMatch = FILE_DIAGNOSTIC_RE.exec(line);
    if (fileMatch) {
      const filePath = fileMatch[1];
      if (isSkippableUpstreamDaemonPath(filePath, root)) {
        skippedUpstream.push(line);
        currentTarget = skippedUpstream;
      } else {
        renDiagnostics.push(line);
        currentTarget = renDiagnostics;
      }
      continue;
    }
    if (GLOBAL_DIAGNOSTIC_RE.test(line)) {
      renDiagnostics.push(line);
      currentTarget = renDiagnostics;
      continue;
    }
    if (/^\s+/.test(line) && currentTarget) {
      currentTarget.push(line);
      continue;
    }
    otherLines.push(line);
    currentTarget = null;
  }

  return { renDiagnostics, skippedUpstream, otherLines };
}

export function checkDaemonRenTypes(options = {}) {
  const root = options.root ?? ROOT;
  const tscBin = options.tscBin ?? path.join(root, "node_modules/.bin/tsc");
  const tsconfig = options.tsconfig ?? TSCONFIG;
  const result = spawnSync(tscBin, ["--noEmit", "--pretty", "false", "-p", tsconfig], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

  if (result.error) {
    return { ok: false, output: `check-daemon-ren-types: ${result.error.message}` };
  }
  if (result.signal) {
    return { ok: false, output: `check-daemon-ren-types: tsc terminated by ${result.signal}` };
  }

  const combined = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const { renDiagnostics, skippedUpstream, otherLines } = partitionTscOutput(combined, root);
  const failures = [...renDiagnostics, ...otherLines];

  if (failures.length > 0) {
    return { ok: false, output: failures.join("\n") };
  }
  if (result.status !== 0 && skippedUpstream.length === 0) {
    return {
      ok: false,
      output: `check-daemon-ren-types: tsc exited with code ${result.status} without diagnostics`,
    };
  }
  return { ok: true, output: "" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const outcome = checkDaemonRenTypes();
  if (!outcome.ok) {
    console.error(outcome.output);
    process.exit(1);
  }
}
