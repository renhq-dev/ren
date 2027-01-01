import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { npmPack, parsePackArgs, stageApp, stageDaemon } from "./pack.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const NODE = "26.14.0";
const hashes = {
  "darwin-arm64": "1c65aaa7d4f1a86e3448f09c536ea45f6e23e2ef472390eee080e9a8deb9a1fe",
  "linux-arm64": "206121672327663b8b41d73a3a72bd412f4e5d336aad55cbdb3abe4af06787c7",
  "linux-x64": "a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c",
};
const platform = `${process.platform}-${process.arch}`;
const { version } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const archive = (target) => `ren-host-${version}-${target}.tar.gz`;
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const run = (file, args, cwd, env) =>
  execFileSync(file, args, { cwd, stdio: "inherit", ...(env ? { env } : {}) });

function installNode(root, out) {
  const name = `node-v${NODE}-${platform}`;
  const file = path.join(out, name + ".tar.gz");
  if (!existsSync(file)) {
    run("curl", [
      "-fLsS",
      "--retry",
      "3",
      "-o",
      file,
      `https://nodejs.org/dist/v${NODE}/${name}.tar.gz`,
    ]);
  }
  if (digest(file) !== hashes[platform]) {
    rmSync(file);
    throw new Error(`Invalid Node SHA256 for ${name}`);
  }
  const dir = path.join(root, "libexec");
  mkdirSync(dir);
  run("tar", ["-xzf", file, "--strip-components=1", `${name}/bin/node`, `${name}/LICENSE`], dir);
  renameSync(path.join(dir, "bin/node"), path.join(dir, "node"));
  writeFileSync(
    path.join(root, "ren"),
    `#!/bin/sh
set -eu
root=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)
exec "$root/libexec/node" "$root/bin/ren.mjs" "$@"
`,
    { mode: 0o755 },
  );
}

function prepareNative(root) {
  const modules = path.join(root, "node_modules");
  const builds = path.join(modules, "node-pty/prebuilds");
  for (const name of readdirSync(builds)) {
    if (name !== platform) rmSync(path.join(builds, name), { recursive: true });
  }
  if (process.platform === "darwin") {
    chmodSync(path.join(builds, platform, "spawn-helper"), 0o755);
  } else {
    const sherpa = path.join(modules, "sherpa-onnx-" + platform);
    for (const file of readdirSync(sherpa)) {
      if (/\.node$|\.so(\.|$)/.test(file))
        run("patchelf", ["--set-rpath", "$ORIGIN", file], sherpa);
    }
  }
}

function signMac(root, identity) {
  const entitlements = path.join(ROOT, "packaging/host-entitlements.plist");
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => /\.(node|dylib)$/.test(file) || statSync(file).mode & 0o111)
    .filter((file) =>
      execFileSync("/usr/bin/file", ["-b", file], { encoding: "utf8" }).includes("Mach-O"),
    )
    .sort((a, b) => b.length - a.length);
  const chain = process.env.REN_SIGNING_KEYCHAIN;
  for (const file of files) {
    const flags = file === path.join(root, "libexec/node") ? ["--entitlements", entitlements] : [];
    run("codesign", [
      "--force",
      ...(chain ? ["--keychain", chain] : []),
      "--timestamp",
      "--options",
      "runtime",
      "--sign",
      identity,
      ...flags,
      file,
    ]);
    run("codesign", ["--verify", "--strict", file]);
  }
}

async function pack({ out, dist }) {
  if (!hashes[platform]) throw new Error(`Unsupported host platform: ${platform}`);
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(path.join(os.tmpdir(), "ren-pack-host-"));
  try {
    const root = path.join(work, "runtime");
    const daemon = path.join(work, "daemon");
    mkdirSync(root);
    installNode(root, out);
    await stageDaemon(daemon, version);
    const { file } = npmPack(daemon, work);
    run(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--omit=dev",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        file,
      ],
      root,
    );
    await stageApp(root, version, dist);
    const pkg = path.join(root, "package.json");
    const manifest = JSON.parse(readFileSync(pkg, "utf8"));
    writeFileSync(pkg, JSON.stringify({ ...manifest, hostPlatform: platform }) + "\n");
    prepareNative(root);
    if (process.platform === "darwin" && process.env.APPLE_SIGNING_IDENTITY) {
      signMac(root, process.env.APPLE_SIGNING_IDENTITY);
      run("ditto", ["-c", "-k", "--keepParent", root, path.join(out, "notarize.zip")]);
    }
    const target = path.join(out, archive(platform));
    run(
      "tar",
      ["-czf", target, "."],
      root,
      process.platform === "darwin" ? { ...process.env, COPYFILE_DISABLE: "1" } : undefined,
    );
    console.log(`pack-host: ${target} (sha256 ${digest(target)})`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function manifest(out) {
  const protocol =
    await import("../packages/daemon/packages/server/dist/server/terminal/terminal-worker-protocol.js");
  const terminalWorker = {
    protocolVersion: protocol.TERMINAL_WORKER_PROTOCOL_VERSION,
    renProtocolVersion: protocol.REN_TERMINAL_WORKER_PROTOCOL_VERSION,
  };
  const platforms = {};
  for (const target of Object.keys(hashes)) {
    const name = archive(target);
    platforms[target] = {
      url: `https://github.com/renhq-dev/ren/releases/download/v${version}/${name}`,
      sha256: digest(path.join(out, name)),
    };
  }
  const file = path.join(out, "host-latest.json");
  writeFileSync(file, JSON.stringify({ version, terminalWorker, platforms }, null, 2) + "\n");
  run("pnpm", ["tauri", "signer", "sign", file], ROOT);
  const { verifyManifest } = await import("../server/hostRuntime.ts");
  const config = JSON.parse(readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
  verifyManifest(
    readFileSync(file),
    readFileSync(file + ".sig", "utf8"),
    config.plugins.updater.pubkey,
  );
}

const args = process.argv.slice(2);
if (args[0] === "--manifest") await manifest(parsePackArgs(args.slice(1)).out);
else await pack(parsePackArgs(args));
