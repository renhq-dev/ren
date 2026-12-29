import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestRenDaemon } from "../test-utils/ren-daemon.js";

test("a plugin can call its ren API while it loads, before any hook or RPC", async () => {
  const pluginDirectory = await mkdtemp(path.join(tmpdir(), "ren-load-context-"));
  const workspaceDirectory = await mkdtemp(path.join(tmpdir(), "ren-load-workspace-"));
  await writeFile(
    path.join(pluginDirectory, "ren-plugin.json"),
    JSON.stringify({ id: "load-context", requirements: { ren: ">=0.8.0" } }),
  );
  await writeFile(
    path.join(pluginDirectory, "index.server.ts"),
    `import { defineRpc } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import { z } from "zod";

const loaded = defineRpc({
  name: "loaded",
  input: z.object({}),
  output: z.object({ projectIds: z.array(z.string()), sameApi: z.boolean() }),
});

export default function contribute(server: PluginServerContext) {
  const atLoad = server.ren.projects.list();
  server.handle(loaded, async (_input, { ren }) => ({
    projectIds: (await atLoad).projects.map((project) => project.projectId),
    sameApi: ren === server.ren,
  }));
  return () => {};
}
`,
  );
  const daemon = await createTestRenDaemon({ mcpEnabled: false });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    const opened = await client.openProject(workspaceDirectory);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginDirectory);

    expect(await client.invokePluginRpc("load-context", "loaded", {})).toEqual({
      projectIds: [opened.workspace?.projectId],
      sameApi: false,
    });
  } finally {
    await client.close();
    await daemon.close();
    await rm(pluginDirectory, { recursive: true, force: true });
    await rm(workspaceDirectory, { recursive: true, force: true });
  }
});
