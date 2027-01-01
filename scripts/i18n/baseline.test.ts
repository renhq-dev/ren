import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it("ratchets down deterministically and refuses to approve new raw copy", ({ onTestFinished }) => {
  const root = path.resolve(import.meta.dirname, "../..");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ren-baseline-"));
  onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const file of [
    "package.json",
    "scripts/i18n/baseline.ts",
    "src/test/ast.ts",
    "src/test/contracts/copyCorpus.ts",
  ]) {
    fs.cpSync(path.join(root, file), path.join(cwd, file));
  }
  fs.symlinkSync(path.join(root, "node_modules"), path.join(cwd, "node_modules"));
  const baseline = path.join(cwd, "src/test/contracts/copyCorpusBaseline.json");
  const read = () => fs.readFileSync(baseline, "utf8");
  const update = () =>
    execFileSync("pnpm", ["run", "i18n:baseline"], { cwd, stdio: "pipe", timeout: 10_000 });
  const source = path.join(cwd, "src/view.tsx");
  fs.writeFileSync(path.join(cwd, "src/test/helper.ts"), 'const msg = "Test helper";');
  fs.writeFileSync(source, "const view = <button>Save</button>;");
  fs.writeFileSync(
    baseline,
    JSON.stringify({
      version: 1,
      files: { "src/view.tsx": { "jsx:button:jsx-text": 2 }, "src/gone.ts": { literal: 1 } },
    }),
  );
  update();
  const reduced = read();
  expect(JSON.parse(reduced)).toEqual({
    version: 1,
    files: { "src/view.tsx": { "jsx:button:jsx-text": 1 } },
  });
  update();
  expect(read()).toBe(reduced);

  fs.appendFileSync(source, "const other = <button>Undo</button>;");
  expect(update).toThrow(/src\/view.tsx/);
  expect(read()).toBe(reduced);
  fs.rmSync(source);
  fs.writeFileSync(path.join(cwd, "src/other.ts"), 'const msg = "New message";');
  expect(update).toThrow(/src\/other.ts/);
  expect(read()).toBe(reduced);
});
