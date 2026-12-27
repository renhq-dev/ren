import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const ROOT = path.resolve(import.meta.dirname, "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("smoke-pack: failed to allocate loopback port")));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...options });
}

function checkPlugin(daemonBin, home, directory) {
  run(daemonBin, ["plugin", "init", directory, "--home", home]);
  writeFileSync(
    path.join(directory, "server/sdk.ts"),
    `import type { PluginHookContext, PluginHookWorkspace } from "@ren/plugin/server";
import type { AcpOptions } from "@ren/plugin/server/acp";

export function inspect(context: PluginHookContext, workspace: PluginHookWorkspace) {
  return { ren: context.ren, metadata: workspace.metadata };
}
export const options: AcpOptions = {
  loadReplayEndsAtResponse: (info) => Boolean(info?.name),
};
`,
  );
  run("npm", ["install", "--ignore-scripts", "--no-fund", "--no-audit"], { cwd: directory });
  const files = run("npm", ["run", "typecheck", "--", "--listFiles"], { cwd: directory });
  for (const file of [
    "@ren/plugin/dist/server/lifecycle.d.ts",
    "@ren/client/dist/index.d.ts",
    "@ren/protocol/dist/agent-types.d.ts",
    "@ren/plugin/node_modules/@agentclientprotocol/sdk/dist/acp.d.ts",
  ]) {
    assert.ok(files.includes(file), `smoke-pack: plugin typecheck missed ${file}`);
  }
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { dir: { type: "string", default: path.join(ROOT, ".release") } },
  });
  const releaseDir = path.resolve(values.dir);
  const { version } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const daemonTgz = path.join(releaseDir, `renhq-daemon-${version}.tgz`);
  const appTgz = path.join(releaseDir, `renhq-${version}.tgz`);
  for (const file of [daemonTgz, appTgz]) {
    if (!existsSync(file)) throw new Error(`smoke-pack: missing ${file}`);
  }

  const work = mkdtempSync(path.join(os.tmpdir(), "ren-npm-smoke-"));
  const prefix = path.join(work, "prefix");
  const stateDir = path.join(work, "state");
  const home = path.join(stateDir, "daemon");
  const renBin = path.join(prefix, "bin/ren");
  const daemonBin = path.join(prefix, "bin/ren-daemon");
  const smokeEnv = { ...process.env, REN_STATE_DIR: stateDir };
  delete smokeEnv.REN_DAEMON_BIN;
  delete smokeEnv.REN_DAEMON_HOME;
  delete smokeEnv.REN_DAEMON_HOST;
  let startAttempted = false;
  let stopped = false;

  try {
    run(
      "npm",
      ["install", "--global", "--prefix", prefix, "--no-fund", "--no-audit", daemonTgz, appTgz],
      { stdio: "inherit" },
    );
    const daemon = path.join(prefix, "lib/node_modules/@renhq/daemon");
    if (existsSync(path.join(daemon, "node_modules/react"))) {
      throw new Error("smoke-pack: @renhq/daemon installed react");
    }
    run(renBin, ["--version"], { stdio: "inherit" });
    run(daemonBin, ["--version"], { stdio: "inherit" });
    run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import assert from "node:assert/strict";
       import { query, forkSession } from "@anthropic-ai/claude-agent-sdk";
       import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
       import { OpenCode } from "@opencode/client";
       import { runAcpProvider } from "@ren/plugin/server/acp";
       for (const fn of [query, forkSession, createOpencodeClient, OpenCode.make, runAcpProvider])
         assert.equal(typeof fn, "function");`,
      ],
      { cwd: daemon },
    );
    run(daemonBin, ["--help"]);
    const plugin = path.join(work, "smoke-plugin");
    checkPlugin(daemonBin, home, plugin);
    const expectFailure = (args, pattern) => {
      const result = spawnSync(daemonBin, ["--home", home, "--json", ...args], {
        encoding: "utf8",
        env: smokeEnv,
        cwd: work,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stdout + result.stderr, pattern);
    };
    expectFailure(["daemon", "set-password"], /PASSWORD_TTY_REQUIRED/);

    const port = await getFreePort();
    run(daemonBin, [
      "daemon",
      "config",
      "set",
      "daemon.listen",
      `127.0.0.1:${port}`,
      "--string",
      "--home",
      home,
    ]);
    startAttempted = true;
    run(daemonBin, ["daemon", "start", "--home", home], { stdio: "inherit" });
    const raw = run(daemonBin, ["daemon", "status", "--json", "--home", home]);
    const status = JSON.parse(raw);
    if (status.localDaemon !== "running" || !/^[0-9a-f]{12}$/.test(status.renBuild ?? "")) {
      throw new Error(`smoke-pack: unexpected daemon status: ${JSON.stringify(status)}`);
    }
    expectFailure(
      ["run", "smoke", "--provider", "smoke", "--image", path.join(plugin, "package.json")],
      /application\/json/,
    );
    const agents = JSON.parse(run(renBin, ["ls", "--json"], { env: smokeEnv }));
    if (!Array.isArray(agents)) {
      throw new Error(`smoke-pack: unexpected ren ls --json output: ${JSON.stringify(agents)}`);
    }
    const providers = JSON.parse(run(renBin, ["provider", "ls", "--json"], { env: smokeEnv }));
    if (!Array.isArray(providers)) {
      throw new Error(
        `smoke-pack: unexpected ren provider ls --json output: ${JSON.stringify(providers)}`,
      );
    }
    run(daemonBin, ["daemon", "stop", "--home", home], { stdio: "inherit" });
    stopped = true;
    console.log(`smoke-pack: ok (renhq@${version}, renBuild=${status.renBuild})`);
  } finally {
    if (startAttempted && !stopped) {
      try {
        run(daemonBin, ["daemon", "stop", "--home", home]);
      } catch (error) {
        console.error(
          `smoke-pack: failed to stop daemon during cleanup: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    rmSync(work, { recursive: true, force: true });
  }
}

await main();
