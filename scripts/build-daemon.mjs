import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { stateDirOf } from "../server/layout.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const PACKAGES = path.join(ROOT, "packages/daemon/packages");
const STAMP = path.join(PACKAGES, "cli/dist/.source-hash");
const REN_BUILD = path.join(PACKAGES, "server/dist/.ren-build");
const STEPS = [
  { name: "protocol", script: "build" },
  { name: "client", script: "build:only" },
  { name: "plugin", script: "build" },
  { name: "server", script: "build" },
  { name: "cli", script: "build" },
];
const DISTS = STEPS.map(({ name }) => `${name}/dist`);
const OUTPUTS = [...DISTS, "protocol/src/generated/validation/message-defaults.ts"];
const SOURCES = ["packages/daemon", "pnpm-lock.yaml", "scripts/build-daemon.mjs"];
const CACHE = path.join(stateDirOf(process.env), "daemon-builds");
const CACHE_LIMIT = 24;

function readSources() {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...SOURCES],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const hash = createHash("sha256");
  let changedAt = 0;
  for (const file of [...new Set(files.split("\0"))].sort()) {
    const full = path.join(ROOT, file);
    if (!file || !existsSync(full)) continue;
    changedAt = Math.max(changedAt, statSync(full).ctimeMs);
    hash.update(file).update("\0").update(readFileSync(full)).update("\0");
  }
  return { hash: hash.digest("hex"), changedAt };
}

function readStamp(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function writeStamp(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, value);
  renameSync(temp, file);
}

function copyOutputs(from, to) {
  for (const output of OUTPUTS) {
    cpSync(path.join(from, output), path.join(to, output), {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    });
  }
}

function saveBuild(entry) {
  mkdirSync(CACHE, { recursive: true });
  const temp = mkdtempSync(path.join(CACHE, "tmp-"));
  copyOutputs(PACKAGES, temp);
  if (existsSync(entry)) rmSync(temp, { recursive: true });
  else renameSync(temp, entry);
  const newest = readdirSync(CACHE)
    .map((name) => path.join(CACHE, name))
    .map((dir) => ({ dir, used: statSync(dir).mtimeMs }))
    .sort((a, b) => b.used - a.used);
  for (const { dir } of newest.slice(CACHE_LIMIT)) {
    const evicted = `${dir}.${process.pid}`;
    renameSync(dir, evicted);
    rmSync(evicted, { recursive: true });
  }
}

const { hash, changedAt } = readSources();
const renBuild = hash.slice(0, 12);
const entry = path.join(CACHE, hash);
const force = process.argv.includes("--force");
const fresh =
  DISTS.every((dist) => existsSync(path.join(PACKAGES, dist))) &&
  readStamp(STAMP) === hash &&
  readStamp(REN_BUILD)?.split("\n")[0] === renBuild;

if (fresh && !force) {
  console.log("build-daemon: up to date");
} else {
  for (const dist of DISTS) rmSync(path.join(PACKAGES, dist), { recursive: true, force: true });
  if (!force && existsSync(entry)) {
    const now = new Date();
    utimesSync(entry, now, now);
    copyOutputs(entry, PACKAGES);
    writeStamp(STAMP, hash);
    console.log(`build-daemon: restored ${renBuild} from ${CACHE}`);
  } else {
    for (const { name, script } of STEPS) {
      execFileSync("pnpm", ["--filter", `@ren/${name}`, "run", script], {
        cwd: ROOT,
        stdio: "inherit",
      });
    }
    const after = readSources();
    if (after.hash === hash && after.changedAt === changedAt) {
      writeStamp(REN_BUILD, `${renBuild}\n${new Date().toISOString()}\n`);
      try {
        saveBuild(entry);
      } catch (error) {
        console.warn(`build-daemon: could not cache the build: ${error.message}`);
      }
      writeStamp(STAMP, hash);
    } else {
      console.warn("build-daemon: sources changed during compilation, leaving output unstamped");
    }
  }
}
