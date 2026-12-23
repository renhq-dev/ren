import type { AgentStorage } from "../agent-storage.js";
export async function prepareStartup(storage: AgentStorage) {
  // Startup recovery repairs persisted running status once before agents are restored.
  for (const record of await storage.listAll()) {
    // Each upsert is an fsync'd atomic write and the daemon does not listen until this loop
    // ends, so skip records that would not change. Large histories are mostly archived agents.
    if (record.lastStatus === "running" || record.lastStatus === "initializing") {
      await storage.upsert({ ...record, lastStatus: "closed" });
    }
  }
}
