import { execFile, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDeploy } from "./deploy.ts";

const repo = path.resolve(import.meta.dirname, "..");
const exec = promisify(execFile);

describe("scripts/deploy.ts", () => {
  let tmpRoot = "";
  let stubDir = "";
  let stateDir = "";
  let fixtureDir = "";

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-deploy-test-"));
    stubDir = path.join(tmpRoot, "bin");
    stateDir = path.join(tmpRoot, "state");
    fixtureDir = path.join(tmpRoot, "fixture");
    await fsp.mkdir(stubDir, { recursive: true });
    await fsp.mkdir(stateDir, { recursive: true });

    await fsp.writeFile(
      path.join(stubDir, "git"),
      `#!/bin/sh
if [ "$1" = "fetch" ] || [ "$1" = "status" ]; then exit 0; fi
if [ "$1" = "rev-parse" ]; then echo "deadbeef"; exit 0; fi
exit 0
`,
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  const testEnv = (): NodeJS.ProcessEnv => ({
    ...process.env,
    PATH: `${stubDir}:${process.env.PATH ?? ""}`,
    REN_STATE_DIR: stateDir,
  });

  const copyFixtureStep = (buildDir: string): [string, string[]] => [
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs"); fs.cpSync(${JSON.stringify(fixtureDir)}, ${JSON.stringify(buildDir)}, { recursive: true });`,
    ],
  ];

  const noopStep: [string, string[]] = [process.execPath, ["-e", ""]];

  const deploy = async (
    assets: Record<string, string>,
    html = "<html>v</html>",
    tscStep: [string, string[]] = noopStep,
  ) => {
    await fsp.rm(fixtureDir, { recursive: true, force: true });
    await fsp.mkdir(path.join(fixtureDir, "assets"), { recursive: true });
    await fsp.writeFile(path.join(fixtureDir, "index.html"), html);
    await fsp.writeFile(path.join(fixtureDir, "manifest.json"), JSON.stringify({ bundleId: html }));
    for (const [rel, content] of Object.entries(assets)) {
      const full = path.join(fixtureDir, "assets", rel);
      await fsp.mkdir(path.dirname(full), { recursive: true });
      await fsp.writeFile(full, content);
    }
    const logs: string[] = [];
    const errs: string[] = [];
    await runDeploy({
      cwd: repo,
      env: testEnv(),
      createTaskMap: (buildDir) => ({
        "build:daemon": [noopStep],
        "tsc:app": [tscStep],
        "vite:build": [copyFixtureStep(buildDir)],
      }),
      log: (line) => logs.push(line),
      err: (line) => errs.push(line),
    });
    return { logs, errs };
  };

  const exists = async (rel: string) => {
    try {
      await fsp.stat(path.join(stateDir, "app/assets", rel));
      return true;
    } catch {
      return false;
    }
  };

  it("publishes the build and keeps the assets it supersedes", async () => {
    const first = await deploy({ "lazy-v1.js": "v1", "shared.js": "shared" }, "v1");
    expect(first.logs).toContain("deployed deadbeef");
    await deploy({ "lazy-v2.js": "v2", "shared.js": "shared" }, "v2");
    expect(await fsp.readFile(path.join(stateDir, "app/index.html"), "utf8")).toBe("v2");
    for (const rel of ["lazy-v1.js", "lazy-v2.js", "shared.js"])
      expect(await exists(rel)).toBe(true);
    expect(await fsp.readFile(path.join(stateDir, ".deploy-current-assets"), "utf8")).toBe(
      "lazy-v2.js\nshared.js\n",
    );
  });

  it("aborts without publishing when parallel tsc fails", async () => {
    await expect(
      deploy({ "v1.js": "v1" }, "v1", [process.execPath, ["-e", "process.exit(2)"]]),
    ).rejects.toThrow("deploy: build failed");
    expect(await exists("v1.js")).toBe(false);
  });

  it("refuses to deploy when the checkout is dirty or HEAD moves during the build", async () => {
    await fsp.writeFile(
      path.join(stubDir, "git"),
      `#!/bin/sh
if [ "$1" = "status" ]; then echo " M package.json"; exit 0; fi
if [ "$1" = "rev-parse" ]; then echo "deadbeef"; exit 0; fi
exit 0
`,
      { mode: 0o755 },
    );
    await expect(
      exec(process.execPath, [path.join(repo, "scripts/deploy.ts")], {
        cwd: repo,
        env: testEnv(),
      }),
    ).rejects.toThrow(/checkout must be clean and at origin\/main/);

    const counterFile = path.join(tmpRoot, "rev-count");
    await fsp.writeFile(
      path.join(stubDir, "git"),
      `#!/bin/sh
if [ "$1" = "fetch" ] || [ "$1" = "status" ]; then exit 0; fi
if [ "$1" = "rev-parse" ]; then
  if [ -f "${counterFile}" ]; then echo "cafebabe"; else echo "deadbeef"; fi
  exit 0
fi
exit 0
`,
      { mode: 0o755 },
    );
    await expect(
      deploy({ "v1.js": "v1" }, "v1", [
        process.execPath,
        ["-e", `require("node:fs").writeFileSync(${JSON.stringify(counterFile)}, "1")`],
      ]),
    ).rejects.toThrow("deploy: HEAD moved during the build");
    expect(await exists("v1.js")).toBe(false);
  });

  it("terminates parallel build subprocesses on SIGINT", async () => {
    const tscPidFile = path.join(tmpRoot, "tsc.pid");
    const vitePidFile = path.join(tmpRoot, "vite.pid");
    const runner = path.join(tmpRoot, "run-deploy.ts");
    const deployModule = path.join(repo, "scripts/deploy.ts");
    await fsp.writeFile(
      runner,
      `import { runDeploy } from ${JSON.stringify(deployModule)};
const sleepStep = (pidFile) => [
  process.execPath,
  ["-e", "const child = require('node:child_process').spawn('sleep', ['15'], {stdio: 'ignore'}); require('node:fs').writeFileSync(process.argv[1], String(child.pid))", pidFile],
];
const { signal } = await runDeploy({
  cwd: ${JSON.stringify(repo)},
  createTaskMap: () => ({
    "build:daemon": [[process.execPath, ["-e", ""]]],
    "tsc:app": [sleepStep(${JSON.stringify(tscPidFile)})],
    "vite:build": [sleepStep(${JSON.stringify(vitePidFile)})],
  }),
});
if (signal) process.exit(signal === "SIGINT" ? 130 : 143);
`,
    );

    const child = spawn(process.execPath, [runner], {
      cwd: repo,
      env: testEnv(),
      stdio: "ignore",
    });

    const waitPid = async (file: string) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const raw = (await fsp.readFile(file, "utf8").catch(() => "")).trim();
        if (raw) return Number(raw);
        await new Promise((r) => setTimeout(r, 50));
      }
      return 0;
    };

    const [tscPid, vitePid] = await Promise.all([waitPid(tscPidFile), waitPid(vitePidFile)]);
    expect(tscPid).toBeGreaterThan(0);
    expect(vitePid).toBeGreaterThan(0);

    child.kill("SIGINT");
    const exitCode = await new Promise<number | null>((resolve) =>
      child.once("exit", (code) => resolve(code)),
    );
    expect(exitCode).toBe(130);

    for (const pid of [tscPid, vitePid]) {
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    }
  });

  it("terminates post-build git fetch and removes the temporary build dir on SIGINT", async () => {
    const fetchPidFile = path.join(tmpRoot, "git-fetch.pid");
    const fetchMarker = path.join(tmpRoot, "first-fetch-done");
    const buildDirFile = path.join(tmpRoot, "build-dir");
    await fsp.writeFile(
      path.join(stubDir, "git"),
      `#!/bin/sh
if [ "$1" = "fetch" ]; then
  if [ -f "${fetchMarker}" ]; then
    echo $$ > "${fetchPidFile}"
    exec sleep 30
  fi
  touch "${fetchMarker}"
  exit 0
fi
if [ "$1" = "status" ]; then exit 0; fi
if [ "$1" = "rev-parse" ]; then echo "deadbeef"; exit 0; fi
exit 0
`,
      { mode: 0o755 },
    );

    const runner = path.join(tmpRoot, "run-post-build-interrupt.ts");
    const deployModule = path.join(repo, "scripts/deploy.ts");
    await fsp.writeFile(
      runner,
      `import fs from "node:fs";
import { runDeploy } from ${JSON.stringify(deployModule)};
const { signal } = await runDeploy({
  cwd: ${JSON.stringify(repo)},
  createTaskMap: (buildDir) => {
    fs.writeFileSync(${JSON.stringify(buildDirFile)}, buildDir);
    return {
      "build:daemon": [[process.execPath, ["-e", ""]]],
      "tsc:app": [[process.execPath, ["-e", ""]]],
      "vite:build": [[process.execPath, ["-e", ""]]],
    };
  },
});
if (signal) process.exit(signal === "SIGINT" ? 130 : 143);
`,
    );

    const child = spawn(process.execPath, [runner], {
      cwd: repo,
      env: testEnv(),
      stdio: "ignore",
    });

    const waitPid = async (file: string) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const raw = (await fsp.readFile(file, "utf8").catch(() => "")).trim();
        if (raw) return Number(raw);
        await new Promise((r) => setTimeout(r, 50));
      }
      return 0;
    };

    const fetchPid = await waitPid(fetchPidFile);
    expect(fetchPid).toBeGreaterThan(0);
    const buildDir = (await fsp.readFile(buildDirFile, "utf8")).trim();
    const workDir = path.dirname(buildDir);

    child.kill("SIGINT");
    const exitCode = await new Promise<number | null>((resolve) =>
      child.once("exit", (code) => resolve(code)),
    );
    expect(exitCode).toBe(130);

    let alive = true;
    try {
      process.kill(fetchPid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
    await expect(fsp.stat(workDir)).rejects.toThrow(/ENOENT/);
  });

  it("skips launching build tasks when interrupted before runPlan starts", async () => {
    const marker = path.join(tmpRoot, "build-ran");
    const result = await runDeploy({
      cwd: repo,
      env: testEnv(),
      createTaskMap: () => {
        process.emit("SIGTERM", "SIGTERM");
        return {
          "build:daemon": [
            [
              process.execPath,
              ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "1")`],
            ],
          ],
          "tsc:app": [noopStep],
          "vite:build": [noopStep],
        };
      },
    });
    expect(result.signal).toBe("SIGTERM");
    await expect(fsp.stat(marker)).rejects.toThrow(/ENOENT/);
  });

  it("allows deploying from a linked git worktree of the owning checkout while rejecting other installs", async () => {
    const originDir = path.join(tmpRoot, "origin.git");
    const mainDir = path.join(tmpRoot, "main-checkout");
    const worktreeDir = path.join(tmpRoot, "linked-worktree");
    const otherDir = path.join(tmpRoot, "other-checkout");
    const gitEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      REN_STATE_DIR: stateDir,
    };

    await exec("git", ["init", "--bare", "--initial-branch=main", originDir], { env: gitEnv });
    await exec("git", ["clone", originDir, mainDir], { env: gitEnv });
    await fsp.mkdir(path.join(mainDir, "server"), { recursive: true });
    await fsp.writeFile(
      path.join(mainDir, "package.json"),
      JSON.stringify({ name: "ren", version: "0.6.0" }),
    );
    await fsp.writeFile(path.join(mainDir, "server/cli.ts"), "");
    await exec("git", ["-C", mainDir, "add", "."], { env: gitEnv });
    await exec("git", ["-C", mainDir, "commit", "-m", "init"], { env: gitEnv });
    await exec("git", ["-C", mainDir, "push", "-u", "origin", "main"], { env: gitEnv });
    await exec("git", ["-C", mainDir, "worktree", "add", "--detach", worktreeDir, "origin/main"], {
      env: gitEnv,
    });
    await exec("git", ["clone", originDir, otherDir], { env: gitEnv });

    await fsp.mkdir(path.join(fixtureDir, "assets"), { recursive: true });
    await fsp.writeFile(path.join(fixtureDir, "index.html"), "<html>wt</html>");
    await fsp.writeFile(path.join(fixtureDir, "manifest.json"), JSON.stringify({ bundleId: "wt" }));
    await fsp.writeFile(path.join(fixtureDir, "assets/app.js"), "wt");

    const ownerFile = path.join(stateDir, "owner.json");
    const mainCanonical = await fsp.realpath(mainDir);
    await fsp.writeFile(
      ownerFile,
      JSON.stringify({ kind: "checkout", root: mainCanonical, version: "0.6.0" }),
    );

    const runIn = (cwd: string) =>
      runDeploy({
        cwd,
        env: gitEnv,
        createTaskMap: (buildDir) => ({
          "build:daemon": [noopStep],
          "tsc:app": [noopStep],
          "vite:build": [copyFixtureStep(buildDir)],
        }),
        log: () => {},
        err: () => {},
      });

    await runIn(worktreeDir);
    expect(await fsp.readFile(path.join(stateDir, "app/index.html"), "utf8")).toBe(
      "<html>wt</html>",
    );
    const savedOwner = JSON.parse(await fsp.readFile(ownerFile, "utf8")) as {
      kind: string;
      root: string;
    };
    expect(savedOwner.kind).toBe("checkout");
    expect(savedOwner.root).toBe(mainCanonical);

    await expect(runIn(otherDir)).rejects.toThrow(/belongs to checkout/);

    await fsp.writeFile(
      ownerFile,
      JSON.stringify({ kind: "npm", root: path.join(tmpRoot, "npm/renhq"), version: "0.6.0" }),
    );
    await expect(runIn(worktreeDir)).rejects.toThrow(/belongs to npm/);
  });
});
