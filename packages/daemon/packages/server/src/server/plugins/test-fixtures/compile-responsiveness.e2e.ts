import { measureMainThreadWork } from "../../../test-utils/main-thread-work.js";
import assert from "node:assert/strict";
import { open as openFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createPluginTestService } from "./plugin-service-harness.js";

// A fresh process excludes the E2E harness's transform/bootstrap garbage from
// the compiler measurement. All work and dependencies below are real.
const directory = process.argv[2];
assert.ok(directory, "Fixture directory is required");
const results: { blockingMs: number }[] = [];
await writeFile(
  path.join(directory, "ren-plugin.json"),
  JSON.stringify({ id: "responsive-build" }),
);
// Erased types stress TypeScript's AST walk without a multi-MiB runtime bundle.
// Payload transfer is a different cost from import validation.
const entryFile = await openFile(path.join(directory, "index.server.ts"), "w");
try {
  await entryFile.write("type FixtureValues = [");
  for (let offset = 0; offset < 350_000; offset += 10_000) {
    await entryFile.write(
      Array.from({ length: 10_000 }, (_, index) => offset + index).join(",") + ",",
    );
  }
  await entryFile.write(
    "]; export default function contribute() { return () => {}; }",
  );
} finally {
  await entryFile.close();
}
const service = createPluginTestService(directory, {
  "responsive-build": { source: "directory", path: directory, enabled: false },
});
await service.start();
try {
  for (const action of [
    () => service.enablePlugin("responsive-build"),
    () => service.reloadPlugin("responsive-build"),
  ]) {
    const { blockingMs } = await measureMainThreadWork("plugin compile main-thread work", action);
    assert.deepEqual(service.catalog(), [{ id: "responsive-build" }]);
    results.push({ blockingMs });
  }
} finally {
  await service.stopAllPlugins();
}
process.stdout.write(JSON.stringify(results));
