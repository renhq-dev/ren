import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestRenDaemon } from "../test-utils/ren-daemon.js";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";

test("a call opens a connection for context.ren only when its handler uses it", async () => {
  const directory = await createTempDir("ren-call-scope-plugin-");
  await writeFile(
    path.join(directory, "ren-plugin.json"),
    JSON.stringify({ id: "call-scope", requirements: { ren: ">=0.8.0" } }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
    `
import { defineRpc, defineSubscription } from "@ren/plugin";
import { z } from "zod";
const input = z.object({});
export default function contribute(server) {
  // Call scopes the daemon answered: it speaks first with server_info, once per connection.
  const connected = new Set();
  const observe = message => {
    if (message.type === "ren_frame" && message.callScopeId) connected.add(message.callScopeId);
  };
  process.on("message", observe);
  server.handle(defineRpc({name:"connected", input, output:z.number()}), () => connected.size);
  server.handle(defineRpc({name:"unused", input, output:z.string()}), (_input, { ren, account }) => {
    ren.agents.ref("agent");
    return account.id;
  });
  server.handle(defineRpc({name:"used", input, output:z.number()}), async (_input, { ren }) => {
    const [agents] = await Promise.all([ren.agents.list(), ren.workspaces.list()]);
    return agents.entries.length;
  });
  server.handle(defineSubscription({name:"unused-feed", input, event:z.string()}), (_input, { push }) => {
    void push("hello");
    return () => {};
  });
  server.handle(defineSubscription({name:"used-feed", input, event:z.number()}), async (_input, { ren, push }) => {
    await push((await ren.agents.list()).entries.length);
    return () => {};
  });
  return () => process.off("message", observe);
}`,
  );
  const daemon = await createTestRenDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  const connected = () => client.invokePluginRpc("call-scope", "connected", {});
  const firstEvent = async (name: string) => {
    const events: unknown[] = [];
    const subscription = client.observePluginRpc("call-scope", name, {});
    subscription.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type === "plugin.rpc.event") events.push(message.payload.event);
      },
    });
    await subscription.ready;
    await expect.poll(() => events, { timeout: 10_000 }).toHaveLength(1);
    await subscription.release();
    return events[0];
  };
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);
    await client.createAgent({ provider: "claude", cwd: directory });

    await expect(client.invokePluginRpc("call-scope", "unused", {})).resolves.toBe("owner");
    await expect(firstEvent("unused-feed")).resolves.toBe("hello");
    await expect(connected()).resolves.toBe(0);

    await expect(client.invokePluginRpc("call-scope", "used", {})).resolves.toBe(1);
    await expect(connected()).resolves.toBe(1);
    await expect(firstEvent("used-feed")).resolves.toBe(1);
    await expect(connected()).resolves.toBe(2);
  } finally {
    await client.close();
    await daemon.close();
    await removeTempDir(directory);
  }
}, 60_000);

test("a caller evicted while its handler runs cannot open context.ren afterwards", async () => {
  const directory = await createTempDir("ren-evicted-caller-plugin-");
  await writeFile(
    path.join(directory, "ren-plugin.json"),
    JSON.stringify({ id: "evicted", requirements: { ren: ">=0.8.0" } }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
    `
import { defineRpc } from "@ren/plugin";
import { z } from "zod";
const input = z.object({});
export default function contribute(server) {
  const started = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const finished = Promise.withResolvers();
  server.handle(defineRpc({name:"late", input, output:z.null()}), async (_input, { ren, origin }) => {
    started.resolve(origin.sessionId);
    await resumed.promise;
    finished.resolve(await ren.agents.list().then(() => "listed", (error) => "failed: " + error.message));
    return null;
  });
  server.handle(defineRpc({name:"started", input, output:z.string()}), () => started.promise);
  server.handle(defineRpc({name:"resume", input, output:z.string()}), () => {
    resumed.resolve();
    return finished.promise;
  });
  return () => {};
}`,
  );
  const daemon = await createTestRenDaemon();
  const url = `ws://127.0.0.1:${daemon.port}/ws`;
  const client = new DaemonClient({ url });
  const caller = new DaemonClient({ url, reconnect: { enabled: false } });
  try {
    await client.connect();
    await caller.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);

    const late = expect(caller.invokePluginRpc("evicted", "late", {})).rejects.toThrow();
    const sessionId = z.string().parse(await client.invokePluginRpc("evicted", "started", {}));
    await client.evictAccessSessions({ sessionId });
    await late;
    await expect(client.invokePluginRpc("evicted", "resume", {})).resolves.toMatch(/^failed: /);
  } finally {
    await caller.close();
    await client.close();
    await daemon.close();
    await removeTempDir(directory);
  }
}, 60_000);
