import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "check-bundle.mjs");
const dirs: string[] = [];

function createDist(files: Record<string, string | Buffer>, html: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-bundle-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), html);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

function runWithEntry(bytes: number) {
  const dir = createDist(
    { "assets/index-abc123.js": Buffer.alloc(bytes) },
    '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
  );
  return spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
}

function paddedJs(prefix: string, targetBytes: number): string {
  const padLen = Math.max(0, targetBytes - prefix.length - 4);
  return `${prefix}\n"${"a".repeat(padLen)}";`;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("check-bundle", () => {
  it("passes quietly under the 2 MB budget", () => {
    const result = runWithEntry(1_900_000);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "assets/index-abc123.js is 1900.0 kB (limit 3000.0 kB, budget 2000.0 kB)",
    );
    expect(result.stderr).toBe("");
  });

  it("warns without failing between the budget and the tripwire", () => {
    const result = runWithEntry(2_120_000);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("is 2120.0 kB (limit 3000.0 kB");
    expect(result.stderr).toContain("warning");
    expect(result.stderr).toContain("is 2120.0 kB, 120.0 kB over the 2000.0 kB budget");
    expect(result.stderr).toContain("LazyBoundary");
  });

  it("names a sub-kilobyte overage in bytes", () => {
    const result = runWithEntry(2_000_001);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("is 2000.0 kB, 1 B over the 2000.0 kB budget");
  });

  it("fails at the 3 MB tripwire", () => {
    const result = runWithEntry(3_000_000);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("over the 3000.0 kB limit");
  });

  it("sums transitive static imports and modulepreload chunks while excluding dynamic imports", () => {
    const dir = createDist(
      {
        "assets/index-abc123.js": paddedJs(
          'import "./shared-111.js";\nexport const loadJa = () => import("./ja-lazy.js");',
          1_000_000,
        ),
        "assets/shared-111.js": paddedJs('export * from "./extra-222.js";', 600_000),
        "assets/extra-222.js": paddedJs("export const x = 1;", 600_000),
        "assets/preloaded-333.js": paddedJs("export const y = 2;", 900_000),
        "assets/ja-lazy.js": paddedJs("export const catalog = {};", 2_500_000),
      },
      [
        '<link rel="modulepreload" crossorigin href="/assets/preloaded-333.js">',
        '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
      ].join("\n"),
    );

    const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("assets/index-abc123.js (+ 3 static chunks)");
    expect(result.stderr).toContain("over the 3000.0 kB limit");
  });

  it("ignores large dynamic chunks when the initial static graph is under budget", () => {
    const dir = createDist(
      {
        "assets/index-abc123.js": paddedJs(
          'export const loadJa = () => import("./ja-lazy.js");',
          500_000,
        ),
        "assets/ja-lazy.js": paddedJs("export const catalog = {};", 3_500_000),
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );

    const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("assets/index-abc123.js is");
    expect(result.stderr).toBe("");
  });

  it("still parses static imports when the entry bundle contains literal NUL bytes inside strings", () => {
    const dir = createDist(
      {
        "assets/index-abc123.js": paddedJs(
          'import "./heavy-static.js";\nexport const nul = "a\u0000b";',
          1_600_000,
        ),
        "assets/heavy-static.js": paddedJs("export const big = 1;", 1_500_000),
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );

    const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("assets/index-abc123.js (+ 1 static chunks)");
    expect(result.stderr).toContain("over the 3000.0 kB limit");
  });

  it("rejects lazy whats-new release-note chunks that leak into the initial static graph or modulepreload", () => {
    const staticLeak = createDist(
      {
        "assets/index-abc123.js": 'import "./_whats-new-en-111.js";',
        "assets/_whats-new-en-111.js": "export const notes = {};",
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );
    const staticResult = spawnSync(process.execPath, [script, staticLeak], { encoding: "utf8" });
    expect(staticResult.status).toBe(1);
    expect(staticResult.stderr).toContain("_whats-new-en-111.js leaked into initial static graph");

    const preloadLeak = createDist(
      {
        "assets/index-abc123.js": "export const meta = {};",
        "assets/whats-new-en-111.js": "export const notes = {};",
      },
      [
        '<link rel="modulepreload" crossorigin href="/assets/whats-new-en-111.js">',
        '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
      ].join("\n"),
    );
    const preloadResult = spawnSync(process.execPath, [script, preloadLeak], { encoding: "utf8" });
    expect(preloadResult.status).toBe(1);
    expect(preloadResult.stderr).toContain("whats-new-en-111.js leaked into initial static graph");

    const dynamicOk = createDist(
      {
        "assets/index-abc123.js": 'export const loadEn = () => import("./whats-new-en-111.js");',
        "assets/whats-new-en-111.js": "export const notes = {};",
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );
    const okResult = spawnSync(process.execPath, [script, dynamicOk], { encoding: "utf8" });
    expect(okResult.status).toBe(0);
  });
});
