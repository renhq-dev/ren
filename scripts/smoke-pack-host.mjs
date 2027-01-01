import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  copyFileSync,
  symlinkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runtimeDirectory } from "../server/layout.ts";
import { parseArgs } from "node:util";

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const { values } = parseArgs({
  options: { dir: { type: "string", default: ".release" }, dictation: { type: "boolean" } },
});
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const platform = `${process.platform}-${process.arch}`;
const file = path.resolve(values.dir, `ren-host-${version}-${platform}.tar.gz`);
const tmp = mkdtempSync(path.join(os.tmpdir(), "ren-host-"));
const home = path.join(tmp, "home");
const env = {
  HOME: home,
  SHELL: "/bin/sh",
  PATH: path.join(tmp, "tools"),
  REN_STATE_DIR: path.join(tmp, "state"),
  PORT: String(await freePort()),
  REN_DAEMON_PORT: String(await freePort()),
  REN_SERVER_MODE: "service",
};
const dir = runtimeDirectory(env);
const root = path.join(dir, version);
const ren = path.join(dir, "current/ren");
const options = { cwd: root, env, encoding: "utf8", timeout: 60000 };
let edge;
try {
  mkdirSync(env.PATH);
  for (const tool of ["/usr/bin/dirname", "/bin/sh", "/bin/ps", "/usr/bin/git"])
    symlinkSync(tool, path.join(env.PATH, path.basename(tool)));
  mkdirSync(root, { recursive: true });
  symlinkSync(version, path.join(dir, "current"));
  execFileSync("tar", ["-xzf", file, "-C", root]);
  const daemon = path.join(root, "node_modules/@renhq/daemon/node_modules/@ren/server/dist/server");
  for (const dir of ["skills", "builtin-plugins"])
    assert.ok(readdirSync(path.join(daemon, dir)).length);
  const probe = path.join(root, "probe.mjs");
  copyFileSync(new URL("./smoke-host-native.mjs", import.meta.url), probe);
  execFileSync(
    path.join(root, "libexec/node"),
    [probe, ...(values.dictation ? ["--dictation"] : [])],
    { ...options, stdio: "inherit", timeout: 300000 },
  );
  const cli = (...args) => execFileSync(ren, args, options);
  assert.ok(cli("--version").includes(version));
  edge = spawn(ren, ["up"], { cwd: home, env, stdio: "inherit" });
  const base = "http://127.0.0.1:" + env.PORT;
  for (let i = 0; i < 120 && edge.exitCode === null; i++) {
    if ((await fetch(base + "/api/daemon").catch(() => null))?.ok) break;
    await sleep(500);
  }
  const json = async (route) => (await fetch(base + route)).json();
  assert.ok((await json("/api/daemon")).address);
  assert.equal((await json("/api/bundle-manifest")).appVersion, version);
  assert.equal((await fetch(base)).status, 200);
  const owner = JSON.parse(readFileSync(path.join(env.REN_STATE_DIR, "owner.json")));
  assert.equal(owner.kind, "managed");
  assert.equal(owner.serviceUrl, base);
  assert.equal(JSON.parse(cli("update", "--status")).canSelfUpdate, true);
  const status = JSON.parse(cli("daemon", "status", "--json"));
  assert.equal(status.localDaemon, "running");
  assert.match(status.renBuild, /^[0-9a-f]{12}$/);
  assert.ok(Array.isArray(JSON.parse(cli("ls", "--json"))));
  console.log(
    `smoke-pack-host: ok (${platform}, ${version}, ${status.renBuild}, PTY, Sherpa, QuickJS and ghostty-vt)`,
  );
} finally {
  if (edge) {
    if (edge.exitCode === null && edge.kill())
      await new Promise((resolve) => edge.once("exit", resolve));
    execFileSync(
      ren,
      ["daemon", "stop", "--home", path.join(env.REN_STATE_DIR, "daemon")],
      options,
    );
  }
  rmSync(tmp, { recursive: true, force: true });
}
