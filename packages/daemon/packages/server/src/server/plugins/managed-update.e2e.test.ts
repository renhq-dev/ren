import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestRenDaemon } from "../test-utils/ren-daemon.js";

test("a plugin update that cannot save its source keeps the previous plugin running", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-managed-update-"));
  const repository = path.join(root, "repository");
  try {
    await mkdir(repository);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=ren Tests", "-c", "user.email=ren@example.test", ...args],
        {
          cwd: repository,
          encoding: "utf8",
        },
      ).trim();
    git("init", "-q", "-b", "main");
    const id = "managed-update-test";
    await writeFile(
      path.join(repository, "ren-plugin.json"),
      JSON.stringify({ id, requirements: { ren: ">=0.19.2" } }),
    );
    const writeEntry = (revision: string) =>
      writeFile(
        path.join(repository, "index.server.ts"),
        `import { defineRpc } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import { z } from "zod";
export default function contribute(server: PluginServerContext) {
  server.handle(
    defineRpc({ name: "revision", input: z.object({}), output: z.string() }),
    () => ${JSON.stringify(revision)},
  );
  return () => {};
}`,
      );
    await writeEntry("before-update");
    git("add", ".");
    git("commit", "-qm", "Initial plugin");
    const daemon = await createTestRenDaemon({
      mcpEnabled: false,
      pluginsEnabled: true,
      renHomeRoot: path.join(root, "daemon"),
    });
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    try {
      await client.connect();
      const installed = await client.installPluginSource({
        source: pathToFileURL(repository).href,
      });
      const readRevision = () => client.invokePluginRpc(id, "revision", {});
      expect(await readRevision()).toBe("before-update");

      await writeEntry("after-update");
      git("add", ".");
      git("commit", "-qm", "Update plugin");
      const [preview] = await client.previewPluginUpdates({
        pluginId: id,
        target: { kind: "git", ref: git("rev-parse", "HEAD") },
      });
      const proposal = preview?.proposal;
      if (!proposal) throw new Error(`Missing update proposal: ${JSON.stringify(preview)}`);

      const config = path.join(daemon.renHome, "config.json");
      const backup = path.join(daemon.renHome, "config.before-update.json");
      await rename(config, backup);
      try {
        await mkdir(config);
        expect(await client.applyPluginUpdates([proposal])).toMatchObject([
          {
            id,
            outcome: "error",
            error: expect.stringMatching(/EISDIR|illegal operation on a directory/i),
          },
        ]);
        expect(await client.listPlugins()).toContainEqual(
          expect.objectContaining({ id, path: installed.path, status: "running" }),
        );
        expect(await readRevision()).toBe("before-update");
        expect(await readdir(path.join(daemon.renHome, "plugins", id))).toEqual([
          path.basename(path.dirname(installed.path)),
        ]);
      } finally {
        await rm(config, { recursive: true, force: true });
        await rename(backup, config);
      }

      expect(await client.applyPluginUpdates([proposal])).toMatchObject([
        { id, outcome: "updated" },
      ]);
      expect(await readRevision()).toBe("after-update");
    } finally {
      await client.close();
      await daemon.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
