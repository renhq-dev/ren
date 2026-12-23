import { expect, test } from "vitest";
import { createTestRenDaemon, DaemonClient } from "./test-utils/index.js";

test("reports the daemon user's home directory in server info", async () => {
  const daemon = await createTestRenDaemon({ mcpEnabled: false, lazyTerminalWorker: true });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: "home-directory",
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    expect(client.getLastServerInfoMessage()?.homeDir).toBe(process.env.HOME);
  } finally {
    await client.close();
    await daemon.close();
  }
});
