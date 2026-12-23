import { execFile, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = path.resolve(import.meta.dirname, "..");
const exec = promisify(execFile);

describe("scripts/deploy.sh", () => {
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

    const writeStub = async (name: string, body: string) => {
      const target = path.join(stubDir, name);
      await fsp.writeFile(target, body, { mode: 0o755 });
    };

    await writeStub(
      "git",
      `#!/bin/sh
if [ "$1" = "fetch" ] || [ "$1" = "status" ]; then exit 0; fi
if [ "$1" = "rev-parse" ]; then echo "deadbeef"; exit 0; fi
exit 0
`,
    );
    await writeStub(
      "pnpm",
      `#!/bin/sh
if [ "$1" = "exec" ] && [ "$2" = "vite" ]; then
  out=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--outDir" ]; then out="$2"; shift 2; continue; fi
    shift
  done
  cp -R "$DEPLOY_FIXTURE/." "$out/"
fi
exit 0
`,
    );
    await writeStub(
      "node",
      `#!/bin/sh
if [ "$1" = "scripts/check-bundle.mjs" ]; then exit 0; fi
exec "${process.execPath}" "$@"
`,
    );
  });

  afterEach(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  const deploy = async (assets: Record<string, string>, html = "<html>v</html>") => {
    await fsp.rm(fixtureDir, { recursive: true, force: true });
    await fsp.mkdir(path.join(fixtureDir, "assets"), { recursive: true });
    await fsp.writeFile(path.join(fixtureDir, "index.html"), html);
    await fsp.writeFile(path.join(fixtureDir, "manifest.json"), JSON.stringify({ bundleId: html }));
    for (const [rel, content] of Object.entries(assets)) {
      const full = path.join(fixtureDir, "assets", rel);
      await fsp.mkdir(path.dirname(full), { recursive: true });
      await fsp.writeFile(full, content);
    }
    await exec("/bin/sh", [path.join(repo, "scripts/deploy.sh")], {
      env: {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        REN_STATE_DIR: stateDir,
        DEPLOY_FIXTURE: fixtureDir,
      },
    });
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
    await deploy({ "lazy-v1.js": "v1", "shared.js": "shared" }, "v1");
    await deploy({ "lazy-v2.js": "v2", "shared.js": "shared" }, "v2");
    expect(await fsp.readFile(path.join(stateDir, "app/index.html"), "utf8")).toBe("v2");
    for (const rel of ["lazy-v1.js", "lazy-v2.js", "shared.js"])
      expect(await exists(rel)).toBe(true);
    expect(await fsp.readFile(path.join(stateDir, ".deploy-current-assets"), "utf8")).toBe(
      "lazy-v2.js\nshared.js\n",
    );
  });

  it("aborts without publishing when parallel tsc fails", async () => {
    await fsp.writeFile(
      path.join(stubDir, "pnpm"),
      `#!/bin/sh
if [ "$1" = "exec" ] && [ "$2" = "tsc" ]; then exit 2; fi
if [ "$1" = "exec" ] && [ "$2" = "vite" ]; then
  out=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--outDir" ]; then out="$2"; shift 2; continue; fi
    shift
  done
  cp -R "$DEPLOY_FIXTURE/." "$out/"
fi
exit 0
`,
      { mode: 0o755 },
    );
    await expect(deploy({ "v1.js": "v1" }, "v1")).rejects.toThrow();
    expect(await exists("v1.js")).toBe(false);
  });

  it("terminates and reaps parallel tsc and vite processes on SIGINT", async () => {
    const tscPidFile = path.join(tmpRoot, "tsc.pid");
    const vitePidFile = path.join(tmpRoot, "vite.pid");
    await fsp.writeFile(
      path.join(stubDir, "pnpm"),
      `#!/bin/sh
if [ "$1" = "exec" ] && [ "$2" = "tsc" ]; then
  echo $$ > "${tscPidFile}"
  exec sleep 30
fi
if [ "$1" = "exec" ] && [ "$2" = "vite" ]; then
  echo $$ > "${vitePidFile}"
  exec sleep 30
fi
exit 0
`,
      { mode: 0o755 },
    );

    const child = spawn("/bin/sh", [path.join(repo, "scripts/deploy.sh")], {
      env: {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        REN_STATE_DIR: stateDir,
      },
      stdio: "ignore",
    });

    const waitPid = async (file: string) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        try {
          const raw = (await fsp.readFile(file, "utf8")).trim();
          if (raw) return Number(raw);
        } catch {}
        await new Promise((r) => setTimeout(r, 50));
      }
      return 0;
    };

    const [tscPid, vitePid] = await Promise.all([waitPid(tscPidFile), waitPid(vitePidFile)]);
    expect(tscPid).toBeGreaterThan(0);
    expect(vitePid).toBeGreaterThan(0);

    child.kill("SIGINT");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));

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
});
