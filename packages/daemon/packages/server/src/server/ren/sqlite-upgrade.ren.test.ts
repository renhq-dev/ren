import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { buildDefaultCapabilities } from "../agent/test-utils/managed-agent.js";
import { createRenDaemon } from "../bootstrap.js";
import { loadConfig } from "../config.js";
import { BuiltinPluginLoader } from "../plugins/builtin/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "../workspace-registry.js";

it("upgrading a ren home preserves asleep agents, workspaces, receipts and extra accounts across starts", async () => {
  const root = await mkdtemp(join(tmpdir(), "ren-upgrade-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const home = join(root, ".ren-daemon");
  async function seed(file: string, data: unknown) {
    await mkdir(dirname(join(home, file)), { recursive: true });
    await writeFile(join(home, file), JSON.stringify(data));
  }
  const createdAt = new Date().toISOString();
  const common = { createdAt, updatedAt: createdAt };
  const project = { ...common, projectId: "project", displayName: "Repo" };
  const account = { extends: "codex", label: "Work", env: { CODEX_HOME: join(root, "work") } };
  await seed("config.json", {
    version: 1,
    daemon: { listen: "127.0.0.1:0", mcp: { enabled: false } },
    agents: { providers: { work: account } },
  });
  await seed("projects/projects.json", [
    createPersistedProjectRecord({
      ...project,
      rootPath: root,
      kind: "non_git",
      defaultBaseBranch: "trunk",
    }),
  ]);
  await seed("projects/workspaces.json", [
    createPersistedWorkspaceRecord({
      ...project,
      workspaceId: "space",
      cwd: root,
      kind: "directory",
    }),
  ]);
  const capabilities = buildDefaultCapabilities();
  const lastUsage = { inputTokens: 1200, outputTokens: 30, totalCostUsd: 0.04 };
  await seed("agents/thread.json", {
    ...common,
    id: "thread",
    workspaceId: "space",
    cwd: root,
    provider: "work",
    lastStatus: "closed",
    capabilities,
    lastUsage,
    persistence: { provider: "work", sessionId: "asleep" },
  });
  const key = createHash("sha256")
    .update(JSON.stringify(["send", "thread", "sent"]))
    .digest("hex");
  await seed(`message-receipts/${key}.json`, {
    fingerprint: "saved",
    agentId: "thread",
    state: "completed",
  });
  const file = join(home, "ren.db");
  const previous = new DatabaseSync(file);
  previous.exec("CREATE TABLE ren_fixture (value TEXT); INSERT INTO ren_fixture VALUES ('kept')");
  previous.close();
  for (let start = 0; start < 2; start++) {
    const config = loadConfig(home, { env: {} });
    expect(config.providerOverrides?.work).toMatchObject(account);
    config.agentClients = createTestAgentClients();
    const daemon = await createRenDaemon(config, createTestLogger(), {
      builtinPlugins: new BuiltinPluginLoader(undefined, []),
      lazyTerminalWorker: true,
    });
    try {
      await daemon.start();
      expect(await daemon.agentStorage.get("thread")).toMatchObject({
        workspaceId: "space",
        lastCapabilities: capabilities,
        lastUsage,
        persistence: { sessionId: "asleep" },
      });
      expect(daemon.agentManager.getAgent("thread")).toBeNull();
    } finally {
      await daemon.stop();
    }
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      expect(db.prepare("SELECT * FROM ren_fixture").get()).toEqual({ value: "kept" });
      expect(db.prepare("SELECT workspace_id FROM workspaces").all()).toEqual([
        { workspace_id: "space" },
      ]);
      expect(
        db.prepare("SELECT state FROM message_receipts WHERE receipt_key = ?").get(key),
      ).toEqual({ state: "completed" });
    } finally {
      db.close();
    }
    const projects: unknown = JSON.parse(
      await readFile(join(home, "projects/projects.json"), "utf8"),
    );
    expect(projects).toMatchObject([{ defaultBaseBranch: "trunk" }]);
  }
});
