import { isMidTurn, type AgentStorage } from "../agent-storage.js";
export async function prepareStartup(storage: AgentStorage) {
  // Startup recovery repairs persisted running status once before agents are restored.
  for (const record of [...await storage.listActive(), ...await storage.listArchivedMidTurn()]) {
    if (isMidTurn(record.lastStatus)) {
      await storage.upsert({ ...record, lastStatus: "closed" });
    }
  }
}
