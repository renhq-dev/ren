import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO = path.resolve(import.meta.dirname, "..");
const PACKAGES = "packages/daemon/packages";
const NAMES = ["protocol", "client", "plugin", "server", "cli"];
const SOURCE = `${PACKAGES}/protocol/src/index.ts`;
const GENERATED = `${PACKAGES}/protocol/src/generated/validation/message-defaults.ts`;
const PNPM = `#!/bin/sh
set -eu
echo "$*" >> "$PNPM_LOG"
cd ${PACKAGES}
if [ -n "\${ASSERT_DIST_PRESENT:-}" ]; then
  test -f server/dist/index.js
  test -f cli/dist/index.js
  test -f cli/dist/run.js
  test "\${REN_BUILD_NO_CLEAN:-}" = "1"
fi
if [ -n "\${EDIT_AND_REVERT:-}" ]; then
  cp protocol/src/index.ts "$PNPM_LOG.source"
  echo transient > protocol/src/index.ts
fi
while [ "$1" = --filter ]; do
  name="\${2#@ren/}"
  if [ "\${FAIL_ON_STEP:-}" = "$name" ]; then
    exit 1
  fi
  mkdir -p "$name/dist"
  cat protocol/src/index.ts > "$name/dist/index.js"
  if [ "$name" = cli ]; then
    cat protocol/src/index.ts > "$name/dist/run.js"
  fi
  if [ "$name" = protocol ]; then
    mkdir -p protocol/src/generated/validation
    echo generated > protocol/src/generated/validation/message-defaults.ts
  fi
  shift 2
done
if [ -n "\${ASSERT_DIST_PRESENT:-}" ]; then
  test -f server/dist/index.js
fi
if [ -n "\${EDIT_AND_REVERT:-}" ]; then cat "$PNPM_LOG.source" > protocol/src/index.ts; fi
`;

describe("build-daemon", () => {
  let root = "";
  let cache = "";
  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-build-daemon-"));
    cache = path.join(root, "state/daemon-builds");
    await fsp.mkdir(path.join(root, "bin"));
    await fsp.writeFile(path.join(root, "bin/pnpm"), PNPM, { mode: 0o755 });
  });
  afterEach(() => fsp.rm(root, { recursive: true, force: true }));

  const checkout = async (name: string, source: string) => {
    const dir = path.join(root, name);
    for (const file of [
      "scripts/build-daemon.mjs",
      "server/layout.ts",
      "server/json.ts",
      ".gitignore",
    ]) {
      await fsp.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await fsp.copyFile(path.join(REPO, file), path.join(dir, file));
    }
    await fsp.mkdir(path.dirname(path.join(dir, SOURCE)), { recursive: true });
    await fsp.writeFile(path.join(dir, SOURCE), source);
    await fsp.writeFile(path.join(dir, "package.json"), '{"type":"module"}');
    execFileSync("git", ["init", "-q"], { cwd: dir });
    return dir;
  };

  const build = (dir: string, env: Record<string, string> = {}, args: string[] = []) => {
    const log = path.join(root, "pnpm.log");
    const before = existsSync(log) ? readFileSync(log, "utf8").length : 0;
    execFileSync(process.execPath, ["scripts/build-daemon.mjs", ...args], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
        PNPM_LOG: log,
        REN_STATE_DIR: path.join(root, "state"),
        ...env,
      },
      stdio: "pipe",
    });
    return existsSync(log) && readFileSync(log, "utf8").length > before;
  };
  const output = (dir: string, name = "server") =>
    readFileSync(path.join(dir, PACKAGES, name, "dist/index.js"), "utf8");
  const stamp = (dir: string) =>
    readFileSync(path.join(dir, PACKAGES, "server/dist/.ren-build"), "utf8");

  it("restores an identical build into a new checkout without compiling", async () => {
    const first = await checkout("first", "one");
    const second = await checkout("second", "one");
    expect(build(first)).toBe(true);
    expect(readFileSync(path.join(root, "pnpm.log"), "utf8").trim().split("\n")).toEqual([
      "--filter @ren/protocol run build",
      "--filter @ren/client run build:only",
      "--filter @ren/plugin run build",
      "--filter @ren/server run build",
      "--filter @ren/cli run build",
    ]);
    expect(build(second)).toBe(false);
    for (const name of NAMES) {
      expect(output(second, name)).toBe("one");
    }
    expect(readFileSync(path.join(second, GENERATED), "utf8")).toBe("generated\n");
    expect(stamp(second)).toBe(stamp(first));
    expect(build(second)).toBe(false);
    expect(build(second, {}, ["--force"])).toBe(true);
  });

  it("stamps the build time under the hash and preserves it on cache restore", async () => {
    const first = await checkout("first", "one");
    build(first);
    expect(stamp(first)).toMatch(/^[0-9a-f]{12}\n\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\n$/);
    const [hash = ""] = stamp(first).split("\n");
    const [entry = ""] = readdirSync(cache);
    const cached = path.join(cache, entry, "server/dist/.ren-build");
    expect(readFileSync(cached, "utf8")).toBe(stamp(first));

    const old = "2025-12-22T10:42:00.000Z";
    writeFileSync(cached, `${hash}\n${old}\n`);
    const second = await checkout("valid", "one");
    expect(build(second)).toBe(false);
    expect(stamp(second)).toBe(`${hash}\n${old}\n`);
  });

  it("compiles when the daemon source differs", async () => {
    expect(build(await checkout("first", "one"))).toBe(true);
    const second = await checkout("second", "two");
    expect(build(second)).toBe(true);
    expect(output(second)).toBe("two");
  });

  it("never caches or reuses output from an edit reverted while recompiling", async () => {
    const first = await checkout("first", "old");
    build(first);
    await fsp.writeFile(path.join(first, SOURCE), "one");
    build(first, { EDIT_AND_REVERT: "1" });
    expect(output(first)).toBe("transient\n");
    expect(readFileSync(path.join(first, SOURCE), "utf8")).toBe("one");
    const second = await checkout("second", "one");
    expect(build(second)).toBe(true);
    expect(output(second)).toBe("one");
    expect(build(first)).toBe(false);
    expect(output(first)).toBe("one");
  });

  it("restores over older output without merging stale files from any package", async () => {
    const first = await checkout("first", "one");
    build(first);
    const second = await checkout("second", "two");
    build(second);
    const stale = NAMES.map((name) => path.join(second, PACKAGES, name, "dist/removed.js"));
    for (const file of stale) writeFileSync(file, "stale");
    writeFileSync(path.join(second, GENERATED), "outdated");
    writeFileSync(path.join(second, SOURCE), "one");
    expect(build(second)).toBe(false);
    for (const file of stale) expect(existsSync(file)).toBe(false);
    for (const name of NAMES) expect(output(second, name)).toBe("one");
    expect(readFileSync(path.join(second, GENERATED), "utf8")).toBe("generated\n");
    expect(stamp(second)).toBe(stamp(first));
  });

  it("keeps existing dist and cli entrypoints readable while compiling over an older dist and removes stale files afterward", async () => {
    const first = await checkout("first", "one");
    build(first);
    const stale = path.join(PACKAGES, "server/dist/server/loop/service.js");
    const staleCliChunk = path.join(PACKAGES, "cli/dist/chunks/old-chunk.js");
    await fsp.mkdir(path.dirname(path.join(first, stale)), { recursive: true });
    await fsp.mkdir(path.dirname(path.join(first, staleCliChunk)), { recursive: true });
    await fsp.writeFile(path.join(first, stale), "stale");
    await fsp.writeFile(path.join(first, staleCliChunk), "stale");
    await fsp.writeFile(path.join(first, SOURCE), "two");
    expect(build(first, { ASSERT_DIST_PRESENT: "1" })).toBe(true);
    expect(existsSync(path.join(first, stale))).toBe(false);
    expect(existsSync(path.join(first, staleCliChunk))).toBe(false);
    expect(output(first)).toBe("two");
    expect(output(first, "cli")).toBe("two");
    const second = await checkout("second", "two");
    expect(build(second)).toBe(false);
    expect(output(second)).toBe("two");
    expect(existsSync(path.join(second, stale))).toBe(false);
  });

  it("invalidates freshness stamps before compiling so a failed build followed by a revert restores clean output", async () => {
    const first = await checkout("first", "one");
    build(first);
    await fsp.writeFile(path.join(first, SOURCE), "two");
    expect(() => build(first, { FAIL_ON_STEP: "client" })).toThrow(/Command failed/);
    expect(output(first, "protocol")).toBe("two");
    expect(output(first, "server")).toBe("one");

    await fsp.writeFile(path.join(first, SOURCE), "one");
    expect(build(first)).toBe(false);
    expect(output(first, "protocol")).toBe("one");
    expect(output(first, "server")).toBe("one");
  });

  it("keeps cli entrypoints intact when buildCli runs with REN_BUILD_NO_CLEAN=1", async () => {
    const cliBuildPath = path.join(REPO, PACKAGES, "cli/scripts/build.mjs");
    const outDir = path.join(root, "cli-dist");
    await fsp.mkdir(outDir, { recursive: true });
    const sentinel = path.join(outDir, "stale-sentinel.js");
    await fsp.writeFile(sentinel, "keep-until-pruned");
    const { buildCli } = (await import(cliBuildPath)) as {
      buildCli: (opts?: { outDir?: string; clean?: boolean }) => Promise<unknown>;
    };
    await buildCli({ outDir, clean: false });
    expect(existsSync(sentinel)).toBe(true);
    expect(existsSync(path.join(outDir, "index.js"))).toBe(true);
    expect(existsSync(path.join(outDir, "run.js"))).toBe(true);
  });

  it("evicts the least recently used build beyond 6", async () => {
    build(await checkout("first", "one"));
    const [used = ""] = await fsp.readdir(cache);
    const age = async (name: string, minutes: number) => {
      const at = new Date(Date.now() - minutes * 60_000);
      await fsp.mkdir(path.join(cache, name), { recursive: true });
      await fsp.utimes(path.join(cache, name), at, at);
    };
    await age(used, 60);
    for (let i = 1; i < 6; i += 1) await age(`other-${i}`, i);
    expect(build(await checkout("second", "one"))).toBe(false);
    build(await checkout("third", "two"));
    const kept = await fsp.readdir(cache);
    expect(kept).toHaveLength(6);
    expect(kept).toContain(used);
    expect(kept).not.toContain("other-5");
  });
});
