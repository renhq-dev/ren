import { expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStoredAgentRecord } from "../agent-storage.js";
import { TestAgentStorage as AgentStorage } from "../../test-utils/agent-storage.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { prepareStartup } from "./index.js";

test("startup recovery rewrites only records whose recovery state changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "restart-recovery-"));
  try {
    const storage = new AgentStorage(root, createTestLogger());
    for (const extra of [
      { id: "running", lastStatus: "running" },
      { id: "initializing", lastStatus: "initializing" },
      { id: "idle", lastStatus: "idle" },
      { id: "closed", lastStatus: "closed" },
      { id: "interrupted", lastStatus: "running", archivedAt: "today" },
      { id: "archived", lastStatus: "closed", archivedAt: "today" },
    ]) {
      await storage.upsert(
        parseStoredAgentRecord({
          provider: "codex",
          cwd: root,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ...extra,
        }),
      );
    }
    const written: string[] = [];
    storage.onRecordChange((change) => {
      if (change.next) written.push(change.next.id);
    });
    await prepareStartup(storage);
    expect(written.sort()).toEqual(["initializing", "interrupted", "running"]);
    expect((await storage.get("running"))?.lastStatus).toBe("closed");
    expect((await storage.get("initializing"))?.lastStatus).toBe("closed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
