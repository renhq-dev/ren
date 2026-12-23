import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "check-bundle.mjs");
const dirs: string[] = [];

function runWithEntry(bytes: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-bundle-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(
    path.join(dir, "index.html"),
    '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
  );
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.js"), Buffer.alloc(bytes));
  return spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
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
});
