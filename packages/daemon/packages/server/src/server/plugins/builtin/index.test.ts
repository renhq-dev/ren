import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { compilePlugin } from "../compiler.js";
import { readPluginManifest } from "../manifest.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestRenDaemon } from "../../test-utils/ren-daemon.js";
import { BuiltinPluginLoader, builtinPlugins, resolveBuiltinPluginsRoot } from "./index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(root: string, id: string): Promise<string> {
  const directory = path.join(root, id);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "ren-plugin.json"),
    JSON.stringify({ id, requirements: { ren: ">=0.9.2" } }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
    "export default function contribute() { return () => {}; }",
  );
  return directory;
}

test("starts every built-in at once and hands out publish turns in list order", async () => {
  const ids = ["first", "second", "third"];
  const gates = new Map(ids.map((id) => [id, Promise.withResolvers<void>()]));
  const begun: string[] = [];
  const published: string[] = [];
  const loading = new BuiltinPluginLoader("/builtin", ids).load(async ({ id }, publishTurn) => {
    begun.push(id);
    await gates.get(id)!.promise;
    await publishTurn;
    published.push(id);
  });

  expect(begun).toEqual(ids);
  gates.get("third")!.resolve();
  gates.get("second")!.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  expect(published).toEqual([]);
  gates.get("first")!.resolve();
  await loading;
  expect(published).toEqual(ids);
});

test("listed built-ins resolve to matching manifests and compile", async () => {
  const root = resolveBuiltinPluginsRoot();
  for (const id of builtinPlugins) {
    const directory = path.join(root, id);
    expect((await readPluginManifest(directory)).id).toBe(id);
    expect(await compilePlugin(path.join(directory, "index.server.ts"))).toBeTruthy();
  }
});

test("directory, Git, and npm installs reject a reserved ID", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ren-builtin-install-"));
  roots.push(root);
  const directory = await fixture(root, "reserved");
  const gitDirectory = await fixture(root, "git-source");
  await writeFile(
    path.join(gitDirectory, "ren-plugin.json"),
    JSON.stringify({ id: "reserved", requirements: { ren: ">=0.9.2" } }),
  );
  execFileSync("git", ["init", "-q", gitDirectory]);
  execFileSync("git", [
    "-C",
    gitDirectory,
    "-c",
    "user.name=ren Tests",
    "-c",
    "user.email=ren@example.test",
    "add",
    ".",
  ]);
  execFileSync("git", [
    "-C",
    gitDirectory,
    "-c",
    "user.name=ren Tests",
    "-c",
    "user.email=ren@example.test",
    "commit",
    "-qm",
    "fixture",
  ]);
  const daemon = await createTestRenDaemon({
    daemonVersion: "0.9.2",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(root, ["reserved"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.9.2" });
  try {
    await client.connect();
    await expect(client.installDirectoryPlugin(directory)).rejects.toThrow(
      /reserved for a built-in/,
    );
    await expect(
      client.installPluginSource({ source: pathToFileURL(gitDirectory).href }),
    ).rejects.toThrow(/reserved for a built-in/);
    await expect(
      client.installPluginSource({ source: "npm:unused-fixture", id: "reserved" }),
    ).rejects.toThrow(/reserved for a built-in/);
    // "ren/<panel>" names ren's own panels, so no plugin can take the id.
    await expect(client.installDirectoryPlugin(gitDirectory, "ren")).rejects.toThrow(
      /reserved for ren/,
    );
    await expect(
      client.installPluginSource({ source: "npm:unused-fixture", id: "ren" }),
    ).rejects.toThrow(/reserved for ren/);
    expect(await client.listPlugins()).toEqual([]);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);
