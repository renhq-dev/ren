import { spawn } from "node:child_process";
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import config from "../src-tauri/tauri.conf.json" with { type: "json" };
import { asRecord } from "../packages/daemon/packages/protocol/src/ren/records.ts";
import { WorkerTargetSchema } from "../packages/daemon/packages/protocol/src/ren/host-update.ts";
import { parseBundleManifest } from "../src/lib/platform/bundleManifest.ts";
import { EDGE_ROUTES } from "../src/lib/platform/edgeContract.ts";
import { isNewerVersion, readReleaseVersion } from "../src/lib/platform/releaseCheck.ts";
import {
  canonicalPath,
  checkOwner,
  CliError,
  daemonRelease,
  daemonStatus,
  field,
  isDaemonOutdated,
  probe,
  readJsonFile,
  resolveLayout,
  run,
  runtimeDirectory,
  type CliContext,
  sleep,
  stateDirOf,
  tryRealpath,
  type Env,
  type Layout,
} from "./layout.ts";

const releases = "https://github.com/renhq-dev/ren/releases";
const platform = `${process.platform}-${process.arch}`;

export function verifyManifest(bytes: Buffer, signature: string, publicKey: string) {
  const decode = (value = "") => Buffer.from(value, "base64");
  const lines = (value: string) => decode(value).toString().trimEnd().split(/\r?\n/);
  const key = decode(lines(publicKey)[1]);
  const [, packet, comment, global] = lines(signature);
  const signed = decode(packet);
  const prefix = "trusted comment: ";
  const invalid = new CliError("Invalid or missing host manifest signature.");
  if (
    key.length !== 42 ||
    key.toString("ascii", 0, 2) !== "Ed" ||
    signed.length !== 74 ||
    signed.toString("ascii", 0, 2) !== "ED" ||
    !signed.subarray(2, 10).equals(key.subarray(2, 10)) ||
    !comment ||
    !comment.startsWith(prefix) ||
    !global
  )
    throw invalid;
  const signer = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]),
  });
  const sig = signed.subarray(10);
  if (
    !verify(null, createHash("blake2b512").update(bytes).digest(), signer, sig) ||
    !verify(
      null,
      Buffer.concat([sig, Buffer.from(comment.slice(prefix.length))]),
      signer,
      decode(global),
    )
  )
    throw invalid;
}

async function download(url: string, fetcher: typeof fetch, timeout: number) {
  const res = await fetcher(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new CliError(`Host download failed (HTTP ${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

export async function hostRelease(target?: string, fetcher = fetch) {
  let version = target;
  if (!version) {
    const response = await download(
      "https://api.github.com/repos/renhq-dev/ren/releases",
      fetcher,
      5000,
    );
    const list: unknown = JSON.parse(response.toString());
    if (!Array.isArray(list)) throw new CliError("Invalid GitHub release list.");
    for (const item of list) {
      const release = asRecord(item);
      if (!release || !Array.isArray(release.assets)) continue;
      const candidate = readReleaseVersion(field(release, "tag_name").replace(/^v/, ""));
      if (
        candidate &&
        !release.draft &&
        !release.prerelease &&
        release.assets.some((asset: unknown) => field(asset, "name") === "host-latest.json") &&
        (!version || isNewerVersion(candidate, version))
      )
        version = candidate;
    }
    if (!version) throw new CliError("No managed host release found.");
  }
  const url = `${releases}/download/v${version}/host-latest.json`;
  const [bytes, sig] = await Promise.all([
    download(url, fetcher, 8000),
    download(url + ".sig", fetcher, 8000),
  ]);
  verifyManifest(bytes, sig.toString(), config.plugins.updater.pubkey);
  const manifest = asRecord(JSON.parse(bytes.toString()));
  const latest = readReleaseVersion(manifest?.version);
  const artifact = asRecord(asRecord(manifest?.platforms)?.[platform]);
  const artifactUrl = `${releases}/download/v${version}/ren-host-${version}-${platform}.tar.gz`;
  if (
    !latest ||
    latest !== version ||
    artifact?.url !== artifactUrl ||
    typeof artifact.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256)
  )
    throw new CliError(`Invalid signed host release for ${platform}.`);
  return {
    version: latest,
    terminalWorker: WorkerTargetSchema.parse(manifest?.terminalWorker),
    url: artifactUrl,
    sha256: artifact.sha256,
  };
}

function runtime(root: string, version: string) {
  const layout = resolveLayout(path.join(root, "bin/ren.mjs"), {});
  const bundle = parseBundleManifest(readJsonFile(path.join(root, "dist/manifest.json")));
  const daemon = daemonRelease(layout);
  if (
    layout.mode !== "managed" ||
    layout.version !== version ||
    !daemon.version ||
    !daemon.build ||
    bundle?.appVersion !== version ||
    !existsSync(layout.daemon[0]) ||
    !existsSync(layout.entry) ||
    !existsSync(path.join(root, "ren"))
  )
    throw new CliError(`Incomplete ren host runtime for ${version}.`);
  return { layout, bundle };
}

async function pointCurrent(dir: string, version: string) {
  const temp = path.join(dir, ".current-" + randomUUID());
  await fsp.symlink(version, temp);
  try {
    await fsp.rename(temp, path.join(dir, "current"));
  } finally {
    await fsp.rm(temp, { force: true });
  }
}

export async function bootstrapRuntime(layout: Layout, dir: string, stateDir: string) {
  if (!readReleaseVersion(layout.version)) throw new CliError("Invalid host version.");
  const destination = path.join(dir, layout.version);
  const installed = { ...layout, root: destination };
  checkOwner(stateDir, installed);
  const active = tryRealpath(path.join(dir, "current"));
  if (active && active !== canonicalPath(destination))
    throw new CliError("Use ren update to change the managed host version.");
  if (!existsSync(destination)) {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = await fsp.mkdtemp(path.join(dir, ".install-"));
    try {
      await fsp.cp(layout.root, temp, { recursive: true, verbatimSymlinks: true });
      runtime(temp, layout.version);
      await fsp.rename(temp, destination);
    } finally {
      await fsp.rm(temp, { recursive: true, force: true });
    }
  }
  const result = runtime(destination, layout.version);
  if (!active) await pointCurrent(dir, layout.version);
  return result.layout;
}

export async function unpackRuntime(
  dir: string,
  release: Awaited<ReturnType<typeof hostRelease>>,
  bytes: Buffer,
) {
  if (createHash("sha256").update(bytes).digest("hex") !== release.sha256)
    throw new CliError("Host archive SHA256 mismatch.");
  const destination = path.join(dir, release.version);
  if (existsSync(destination)) {
    if ((await fsp.readFile(path.join(destination, ".sha256"), "utf8")) !== release.sha256)
      throw new CliError("A different runtime already occupies this version.");
    runtime(destination, release.version);
    return;
  }
  const temp = await fsp.mkdtemp(path.join(dir, ".stage-"));
  try {
    const file = path.join(temp, "host.tar.gz");
    const root = path.join(temp, "runtime");
    await fsp.writeFile(file, bytes);
    await fsp.mkdir(root);
    const result = await run(["/usr/bin/tar", "-xzf", file, "-C", root], { timeoutMs: 120000 });
    if (result.code) throw new CliError(`Could not unpack ren host: ${result.stderr}`);
    runtime(root, release.version);
    await fsp.writeFile(path.join(root, ".sha256"), release.sha256);
    await fsp.rename(root, destination);
  } finally {
    await fsp.rm(temp, { recursive: true, force: true });
  }
}

export async function stageRuntime(layout: Layout, env: Env, version: string) {
  if (!checkOwner(stateDirOf(env), layout)) throw new CliError("Missing managed host owner.");
  const release = await hostRelease(version);
  const bytes = await download(release.url, fetch, 300000);
  await unpackRuntime(path.dirname(layout.root), release, bytes);
}

export async function managedEnvironment({
  env,
  layout,
  platform,
}: Pick<CliContext, "env" | "layout" | "platform">) {
  const dir = runtimeDirectory(env, platform);
  if (
    env.REN_SERVER_MODE?.trim() === "service" &&
    (tryRealpath(path.join(dir, "current")) !== canonicalPath(layout.root) ||
      path.basename(layout.root) !== layout.version)
  )
    throw new CliError("Start the managed service from runtimes/current/ren.");
  const home = env.HOME || os.homedir();
  const shell = env.SHELL || os.userInfo().shell || "/bin/sh";
  const login = await run([shell, "-lc", 'printf "\\n%s\\n" "$PATH"'], { env, timeoutMs: 3000 });
  const versions = async (location: string, suffix: string) => {
    const base = path.join(home, location);
    const entries = await fsp.readdir(base).catch(() => []);
    return entries
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
      .map((name) => path.join(base, name, suffix));
  };
  const dirs = [
    ...(login.code ? [] : (login.stdout.trim().split("\n").at(-1) ?? "").split(":")),
    ...(env.PATH ?? "").split(":"),
    ...[
      ".local/bin",
      ".local/share/mise/shims",
      ".volta/bin",
      ".cargo/bin",
      ".local/share/fnm",
    ].map((dir) => path.join(home, dir)),
    ...(await versions(".nvm/versions/node", "bin")),
    ...(await versions(".local/share/fnm/node-versions", "installation/bin")),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  const privateBin = canonicalPath(path.join(layout.root, "libexec"));
  const PATH = [
    ...new Set(dirs.filter((dir) => path.isAbsolute(dir) && canonicalPath(dir) !== privateBin)),
  ].join(":");
  return { ...env, PATH };
}

function schemaFloors(home: string) {
  const db = path.join(home, "ren.db");
  if (!existsSync(db)) return new Map<string, number>();
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const connection = new DatabaseSync(db, { readOnly: true });
  try {
    const rows = connection.prepare("SELECT module, min_reader_version FROM schema_versions").all();
    return new Map(rows.map((row) => [String(row.module), Number(row.min_reader_version)]));
  } finally {
    connection.close();
  }
}

export async function runtimeHealthy(layout: Layout, env: Env, local: string) {
  const [daemon, manifest] = await Promise.all([
    probe(local + EDGE_ROUTES.daemon.path, "application/json"),
    probe(local + EDGE_ROUTES.bundleManifest.path, "application/json"),
  ]);
  if (!daemon || !manifest || !field(JSON.parse(daemon.body), "address")) return false;
  const expected = runtime(layout.root, layout.version);
  const bundle = parseBundleManifest(JSON.parse(manifest.body));
  if (bundle?.bundleId !== expected.bundle.bundleId || bundle.appVersion !== layout.version)
    return false;
  const status = await daemonStatus(layout, env, path.join(stateDirOf(env), "daemon"), 5000);
  return status.state === "running" && !isDaemonOutdated(status, daemonRelease(layout));
}

async function bootCandidate(layout: Layout, env: Env, local: string) {
  const edge = spawn(path.join(layout.root, "ren"), ["up"], {
    env: { ...env, REN_HOST_TRIAL: "1" },
    stdio: "inherit",
  });
  const exited = new Promise<void>((resolve) => {
    edge.once("close", () => resolve());
    edge.once("error", () => resolve());
  });
  try {
    const deadline = Date.now() + 60000;
    while (
      edge.pid &&
      edge.exitCode === null &&
      edge.signalCode === null &&
      Date.now() < deadline
    ) {
      if (await runtimeHealthy(layout, env, local)) return;
      await sleep(500);
    }
    throw new CliError(`ren host ${layout.version} failed startup health checks.`);
  } finally {
    if (edge.pid && edge.exitCode === null && edge.signalCode === null) {
      edge.kill("SIGTERM");
      const kill = setTimeout(() => edge.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(kill);
    }
  }
}

export class RecoveryRequired extends CliError {}

async function rollback(previous: Layout, env: Env, home: string, before: Map<string, number>) {
  const stopped = await run(
    [...previous.daemon, "daemon", "stop", "--keep-terminals", "--home", home],
    { env, timeoutMs: 30000 },
  );
  if (stopped.code && (await daemonStatus(previous, env, home, 5000)).state !== "stopped")
    throw new Error("Could not confirm that the new daemon stopped.");
  for (const [name, floor] of schemaFloors(home)) {
    const old = before.get(name);
    if (old !== undefined && floor > old)
      throw new Error(`Irreversible SQLite migration in ${name}.`);
  }
  await pointCurrent(path.dirname(previous.root), previous.version);
}

export async function activateRuntime(
  previous: Layout,
  version: string,
  env: Env,
  local: string,
  boot = bootCandidate,
) {
  const dir = path.dirname(previous.root);
  const home = path.join(stateDirOf(env), "daemon");
  if (tryRealpath(path.join(dir, "current")) !== canonicalPath(previous.root))
    throw new CliError("The active runtime changed. Check the managed service before retrying.");
  const { layout } = runtime(path.join(dir, version), version);
  const before = schemaFloors(home);
  await pointCurrent(dir, version);
  try {
    await boot(layout, env, local);
  } catch (error) {
    try {
      await rollback(previous, env, home, before);
    } catch (reason) {
      throw new RecoveryRequired(
        `${String(reason)} Automatic rollback is unsafe. Service halted. Repair ren ${version} or restore ${home} from backup before restarting.`,
      );
    }
    throw error;
  }
}
