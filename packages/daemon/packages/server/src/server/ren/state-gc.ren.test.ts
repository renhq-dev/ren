import {
  chmodSync,
  existsSync,
  mkdirSync,
  opendirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { ToolCallTimelineItemPayloadSchema } from "@ren/protocol/messages";
import type { ToolCallTimelineItem } from "../agent/agent-sdk-types.js";
import {
  AgentStorage,
  agentStorageSchema,
  type StoredAgentRecord,
} from "../agent/agent-storage.js";
import {
  agentMessageQueueSchema,
  createSqliteAgentMessageQueueStore,
} from "../agent/agent-messages/internal/sqlite-store.js";
import {
  SqliteTimelineBackend,
  timelineSchema,
} from "../agent/timeline/internal/sqlite-backend.js";
import { createUploadId, providerImagesRoot, uploadDirectory } from "../attachment-files.js";
import {
  openDaemonDatabase,
  type DaemonDatabase,
  type ReadSql,
  type SqlValue,
} from "../database/index.js";
import { SwarmStore } from "./swarm/store.js";
import { WorkflowStore } from "./workflows/store.js";
import { storeVisual } from "./visuals/store.js";
import {
  collectActiveArtifactReferences,
  compactArchivedToolCallRow,
  createStateGc,
  daemonOwnsStateDir,
  pruneArchivedTimelineToolCalls,
  pruneUnreferencedArtifacts,
  resolveVisualsDirForHome,
  runStateGcPass,
  type StateGcCursorState,
  type StateGcOptions,
  type TimelineCompactionCursor,
} from "./state-gc.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
const BASE_NOW = Date.parse("2027-01-15T12:00:00.000Z");
const silentLogger = pino({ level: "silent" });

const tempDirs: string[] = [];
const openDbs: DaemonDatabase[] = [];
const openStores: Array<{ close(): void }> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function openTestDb(filePath: string): DaemonDatabase {
  const db = openDaemonDatabase({
    path: filePath,
    modules: [agentStorageSchema, timelineSchema, agentMessageQueueSchema],
    logger: silentLogger,
  });
  openDbs.push(db);
  return db;
}

function makeCursorState(): StateGcCursorState {
  return {
    timelineCursor: null,
    swarmAfterRowId: 0,
    workflowAfterRowId: 0,
    referenceScan: null,
    artifactDirs: {
      providerImages: null,
      uploads: null,
      visuals: null,
    },
    artifactRootOffset: 0,
  };
}

function makeAgentRecord(input: {
  id: string;
  archivedAt: string | null;
  updatedAt?: string;
  cwd?: string;
  title?: string;
}): StoredAgentRecord {
  const ts = "2026-12-01T00:00:00.000Z";
  return {
    id: input.id,
    provider: "codex",
    cwd: input.cwd ?? "/tmp/project",
    workspaceId: "wks_test",
    createdAt: ts,
    updatedAt: input.updatedAt ?? ts,
    title: input.title ?? input.id,
    labels: {},
    metadata: {},
    lastStatus: "idle",
    archivedAt: input.archivedAt,
  };
}

function setMtime(targetPath: string, ms: number): void {
  const d = new Date(ms);
  utimesSync(targetPath, d, d);
}

afterEach(async () => {
  while (openStores.length > 0) {
    openStores.pop()?.close();
  }
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("compactArchivedToolCallRow", () => {
  it("compacts every ToolCallDetail variant under 4 KB while staying schema-valid", () => {
    const big = "x".repeat(12_000);
    const variants: ToolCallTimelineItem[] = [
      {
        type: "tool_call",
        callId: "c1",
        name: "shell",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "npm test", output: big, exitCode: 0 },
      },
      {
        type: "tool_call",
        callId: "c2",
        name: "read",
        status: "completed",
        error: null,
        detail: { type: "read", filePath: "/repo/a.ts", content: big },
      },
      {
        type: "tool_call",
        callId: "c3",
        name: "edit",
        status: "completed",
        error: null,
        detail: {
          type: "edit",
          filePath: "/repo/a.ts",
          oldString: big,
          newString: big,
          unifiedDiff: big,
        },
      },
      {
        type: "tool_call",
        callId: "c4",
        name: "write",
        status: "completed",
        error: null,
        detail: { type: "write", filePath: "/repo/b.ts", content: big },
      },
      {
        type: "tool_call",
        callId: "c5",
        name: "search",
        status: "completed",
        error: null,
        detail: {
          type: "search",
          query: "stateGc",
          content: big,
          filePaths: Array.from({ length: 100 }, (_, i) => `/repo/file-${i}.ts`),
          webResults: Array.from({ length: 30 }, (_, i) => ({
            title: `Result ${i} ${"t".repeat(100)}`,
            url: `https://example.com/${i}`,
          })),
          annotations: Array.from({ length: 30 }, (_, i) => `note ${i} ${"n".repeat(100)}`),
        },
      },
      {
        type: "tool_call",
        callId: "c6",
        name: "fetch",
        status: "completed",
        error: null,
        detail: { type: "fetch", url: "https://example.com", prompt: big, result: big, code: 200 },
      },
      {
        type: "tool_call",
        callId: "c7",
        name: "worktree_setup",
        status: "completed",
        error: null,
        detail: {
          type: "worktree_setup",
          worktreePath: "/repo/wt",
          branchName: "feat/gc",
          log: big,
          commands: Array.from({ length: 12 }, (_, i) => ({
            index: i + 1,
            command: `cmd ${i + 1}`,
            cwd: "/repo/wt",
            log: big,
            status: "completed" as const,
            exitCode: 0,
          })),
        },
      },
      {
        type: "tool_call",
        callId: "c8",
        name: "sub_agent",
        status: "completed",
        error: null,
        detail: {
          type: "sub_agent",
          subAgentType: "research",
          description: big,
          log: big,
          actions: Array.from({ length: 20 }, (_, i) => ({
            index: i + 1,
            toolName: "read",
            summary: big,
          })),
        },
      },
      {
        type: "tool_call",
        callId: "c9",
        name: "plain",
        status: "completed",
        error: null,
        detail: { type: "plain_text", label: "summary", text: big },
      },
      {
        type: "tool_call",
        callId: "c10",
        name: "plan",
        status: "completed",
        error: null,
        detail: { type: "plan", text: big },
      },
      {
        type: "tool_call",
        callId: "c11",
        name: "custom_mcp",
        status: "failed",
        error: { message: big, stack: big },
        detail: { type: "unknown", input: { data: big }, output: { result: big } },
        metadata: { extra: big },
      },
    ];

    for (const item of variants) {
      const raw = JSON.stringify({
        item,
        timestamp: "2026-12-01T00:00:00.000Z",
        seqStart: 1,
        seqEnd: 1,
        sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
        collapsed: [],
      });
      const compacted = compactArchivedToolCallRow(raw, 4096);
      expect(compacted, item.detail.type).not.toBeNull();
      expect(Buffer.byteLength(compacted!, "utf8"), item.detail.type).toBeLessThanOrEqual(4096);
      const parsed = JSON.parse(compacted!) as { item: unknown };
      expect(() => ToolCallTimelineItemPayloadSchema.parse(parsed.item)).not.toThrow();
    }
  });
});

describe("pruneArchivedTimelineToolCalls", () => {
  it("compacts only aged archived tool_call rows while preserving active/recent agents and user/assistant text", async () => {
    const dir = await makeTempDir("ren-state-gc-timeline-");
    const db = openTestDb(path.join(dir, "ren.db"));
    const storage = new AgentStorage(path.join(dir, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const activeId = "agent-active";
    const recentArchivedId = "agent-recent-archived";
    const agedArchivedId = "agent-aged-archived";

    await storage.upsert(makeAgentRecord({ id: activeId, archivedAt: null }));
    await storage.upsert(
      makeAgentRecord({
        id: recentArchivedId,
        archivedAt: new Date(BASE_NOW - 5 * DAY_MS).toISOString(),
      }),
    );
    await storage.upsert(
      makeAgentRecord({
        id: agedArchivedId,
        archivedAt: new Date(BASE_NOW - 20 * DAY_MS).toISOString(),
      }),
    );

    const bigOutput = "line\n".repeat(4000);
    const bigAssistantText = "Detailed assistant answer. ".repeat(500);
    const bigUserText = "Detailed user prompt. ".repeat(400);

    for (const agentId of [activeId, recentArchivedId, agedArchivedId]) {
      timeline.create({ agentId }, { epoch: `e-${agentId}` });
      timeline.append({ agentId }, [
        { item: { type: "user_message", text: bigUserText } },
        {
          item: {
            type: "tool_call",
            callId: `call-${agentId}`,
            name: "shell",
            status: "completed",
            error: null,
            detail: { type: "shell", command: "pnpm test", output: bigOutput, exitCode: 0 },
          },
        },
        { item: { type: "assistant_message", text: bigAssistantText } },
      ]);
    }

    const first = pruneArchivedTimelineToolCalls(db, { nowMs: BASE_NOW, limit: 1 });
    expect(first.compactedRows).toBe(1);
    expect(first.reclaimedBytes).toBeGreaterThan(10_000);
    expect(first.checkpoint).toMatchObject({ busy: 0 });

    const second = pruneArchivedTimelineToolCalls(db, { nowMs: BASE_NOW });
    expect(second.compactedRows).toBe(0);
    expect(second.reclaimedBytes).toBe(0);

    const activePage = timeline.fetch({ agentId: activeId }, { direction: "tail", limit: 10 });
    const recentPage = timeline.fetch(
      { agentId: recentArchivedId },
      { direction: "tail", limit: 10 },
    );
    const agedPage = timeline.fetch({ agentId: agedArchivedId }, { direction: "tail", limit: 10 });

    const activeTool = activePage.rows.find((e) => e.item.type === "tool_call");
    const recentTool = recentPage.rows.find((e) => e.item.type === "tool_call");
    const agedTool = agedPage.rows.find((e) => e.item.type === "tool_call");

    expect(
      activeTool?.item.type === "tool_call" &&
        activeTool.item.detail.type === "shell" &&
        activeTool.item.detail.output,
    ).toBe(bigOutput);
    expect(
      recentTool?.item.type === "tool_call" &&
        recentTool.item.detail.type === "shell" &&
        recentTool.item.detail.output,
    ).toBe(bigOutput);
    const agedShellDetail =
      agedTool?.item.type === "tool_call" && agedTool.item.detail.type === "shell"
        ? agedTool.item.detail
        : null;
    expect(agedShellDetail).not.toBeNull();
    expect(agedShellDetail?.command).toBe("pnpm test");
    expect(agedShellDetail?.exitCode).toBe(0);
    expect(agedShellDetail?.output).toContain("…[truncated");
    expect(Buffer.byteLength(agedShellDetail?.output ?? "", "utf8")).toBeLessThan(4096);

    const agedUser = agedPage.rows.find((e) => e.item.type === "user_message");
    const agedAssistant = agedPage.rows.find((e) => e.item.type === "assistant_message");
    expect(agedUser?.item.type === "user_message" && agedUser.item.text).toBe(bigUserText);
    expect(agedAssistant?.item.type === "assistant_message" && agedAssistant.item.text).toBe(
      bigAssistantText,
    );
  });

  it("advances a resumable cursor past oversized preserved agentMessage rows with limit 1", async () => {
    const dir = await makeTempDir("ren-state-gc-cursor-");
    const renHome = path.join(dir, "daemon");
    mkdirSync(renHome, { recursive: true });
    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const agedId = "agent-aged-peer-msg";
    await storage.upsert(
      makeAgentRecord({
        id: agedId,
        archivedAt: new Date(BASE_NOW - 20 * DAY_MS).toISOString(),
      }),
    );

    const longPeerText = "Peer update body. ".repeat(400);
    const bigShellOutput = "output line\n".repeat(3000);
    timeline.create({ agentId: agedId }, { epoch: "e-peer" });
    timeline.append({ agentId: agedId }, [
      {
        item: {
          type: "tool_call",
          callId: "call-peer-msg",
          name: "send_agent_message",
          status: "completed",
          error: null,
          agentMessage: {
            event: "message",
            sender: { id: "peer-1", title: "peer" },
            text: longPeerText,
          },
          detail: { type: "plain_text", text: "delivered" },
        },
      },
      {
        item: {
          type: "tool_call",
          callId: "call-shell-after",
          name: "shell",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "pnpm check", output: bigShellOutput, exitCode: 0 },
        },
      },
    ]);

    const gc = createStateGc({
      database: db,
      renHome,
      logger: silentLogger,
      now: () => BASE_NOW,
      timelineBatchLimit: 1,
    });

    const pass1 = gc.runNow();
    expect(pass1?.timeline.scannedRows).toBe(1);
    expect(pass1?.timeline.nextCursor).not.toBeNull();

    const pass2 = gc.runNow();
    expect(pass2?.timeline.scannedRows).toBe(1);
    expect(pass2?.timeline.compactedRows).toBe(1);

    const page = timeline.fetch({ agentId: agedId }, { direction: "tail", limit: 10 });
    const peerRow = page.rows.find(
      (r) => r.item.type === "tool_call" && r.item.callId === "call-peer-msg",
    );
    const shellRow = page.rows.find(
      (r) => r.item.type === "tool_call" && r.item.callId === "call-shell-after",
    );
    expect(peerRow?.item.type === "tool_call" && peerRow.item.agentMessage?.text).toBe(
      longPeerText,
    );
    const shellDetail =
      shellRow?.item.type === "tool_call" && shellRow.item.detail.type === "shell"
        ? shellRow.item.detail
        : null;
    expect(shellDetail?.output).toContain("…[truncated");
    gc.stop();
  });

  it("pages fixed source keys by indexed seek across long ineligible prefixes and empty sweeps", async () => {
    const dir = await makeTempDir("ren-state-gc-timeline-bounded-");
    const db = openTestDb(path.join(dir, "ren.db"));
    const storage = new AgentStorage(path.join(dir, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    for (let i = 0; i < 40; i += 1) {
      const id = `active-prefix-${i}`;
      await storage.upsert(makeAgentRecord({ id, archivedAt: null }));
      timeline.create({ agentId: id }, { epoch: `e-${id}` });
      timeline.append({ agentId: id }, [
        {
          item: {
            type: "tool_call",
            callId: `c-active-${i}`,
            name: "shell",
            status: "completed",
            error: null,
            detail: { type: "shell", command: "echo hi", output: "ok", exitCode: 0 },
          },
        },
      ]);
    }

    const agedId = "agent-aged-many-small";
    await storage.upsert(
      makeAgentRecord({
        id: agedId,
        archivedAt: new Date(BASE_NOW - 20 * DAY_MS).toISOString(),
      }),
    );
    timeline.create({ agentId: agedId }, { epoch: "e-many" });
    const smallItems: Array<{ item: ToolCallTimelineItem }> = [];
    for (let i = 0; i < 200; i += 1) {
      smallItems.push({
        item: {
          type: "tool_call",
          callId: `small-${i}`,
          name: "shell",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "true", output: "ok", exitCode: 0 },
        },
      });
    }
    smallItems.push({
      item: {
        type: "tool_call",
        callId: "oversized-tail",
        name: "shell",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "cat log", output: "x".repeat(12_000), exitCode: 0 },
      },
    });
    timeline.append({ agentId: agedId }, smallItems);

    const plans = db.read((sql) => [
      sql
        .all<{ detail: string }>(
          "EXPLAIN QUERY PLAN SELECT id, agent_id FROM timeline_scopes WHERE id > ? ORDER BY id ASC LIMIT ?",
          1,
          25,
        )
        .map((r) => r.detail)
        .join("; "),
      sql
        .all<{ detail: string }>(
          "EXPLAIN QUERY PLAN SELECT seq_start, item_type, CASE WHEN item_type = 'tool_call' THEN octet_length(row) ELSE 0 END AS row_bytes FROM timeline_rows WHERE scope_id = ? AND seq_start > ? ORDER BY seq_start ASC LIMIT ?",
          41,
          1,
          25,
        )
        .map((r) => r.detail)
        .join("; "),
    ]);
    expect(plans[0]).toMatch(/SEARCH timeline_scopes USING INTEGER PRIMARY KEY/i);
    expect(plans[1]).toMatch(/SEARCH timeline_rows USING/i);
    expect(plans[1]).not.toMatch(/SCAN timeline_rows/i);

    let examinedTimelineRows = 0;
    let examinedScopes = 0;
    const checkpointWal = db.checkpointWal?.bind(db);
    const incrementalVacuum = db.incrementalVacuum?.bind(db);
    const countedDb: DaemonDatabase = {
      write: (fn) => db.write(fn),
      close: () => db.close(),
      ...(checkpointWal ? { checkpointWal } : {}),
      ...(incrementalVacuum ? { incrementalVacuum } : {}),
      read: (fn) =>
        db.read((sql) => {
          const countedSql: ReadSql = {
            get: sql.get,
            iterate: sql.iterate,
            all: new Proxy(sql.all, {
              apply(target, thisArg, argArray: [string, ...SqlValue[]]) {
                const rows: unknown = Reflect.apply(target, thisArg, argArray);
                if (Array.isArray(rows)) {
                  if (argArray[0].includes("FROM timeline_rows")) {
                    examinedTimelineRows += rows.length;
                  }
                  if (argArray[0].includes("FROM timeline_scopes")) {
                    examinedScopes += rows.length;
                  }
                }
                return rows;
              },
            }),
          };
          return fn(countedSql);
        }),
    };

    let cursor: TimelineCompactionCursor | null = null;
    let passes = 0;
    let compacted = 0;
    let zeroMatchCursorAdvances = 0;
    while (passes < 40) {
      const beforeRows = examinedTimelineRows;
      const beforeScopes = examinedScopes;
      const res = pruneArchivedTimelineToolCalls(countedDb, {
        nowMs: BASE_NOW,
        limit: 1,
        scanLimit: 25,
        after: cursor,
      });
      passes += 1;
      expect(examinedTimelineRows - beforeRows).toBeLessThanOrEqual(25);
      expect(examinedScopes - beforeScopes).toBeLessThanOrEqual(25);
      expect(res.scannedRows).toBeLessThanOrEqual(25);
      if (res.compactedRows === 0 && res.nextCursor !== null) {
        zeroMatchCursorAdvances += 1;
      }
      compacted += res.compactedRows;
      cursor = res.nextCursor;
      if (cursor === null) break;
    }
    expect(compacted).toBe(1);
    expect(zeroMatchCursorAdvances).toBeGreaterThanOrEqual(8);
    expect(cursor).toBeNull();

    let emptySweepPasses = 0;
    let emptySweepCursor: TimelineCompactionCursor | null = null;
    while (emptySweepPasses < 40) {
      const beforeRows = examinedTimelineRows;
      const res = pruneArchivedTimelineToolCalls(countedDb, {
        nowMs: BASE_NOW,
        limit: 1,
        scanLimit: 25,
        after: emptySweepCursor,
      });
      emptySweepPasses += 1;
      expect(res.compactedRows).toBe(0);
      expect(examinedTimelineRows - beforeRows).toBeLessThanOrEqual(25);
      emptySweepCursor = res.nextCursor;
      if (emptySweepCursor === null) break;
    }
    expect(emptySweepPasses).toBeGreaterThanOrEqual(9);
    expect(emptySweepCursor).toBeNull();
  });
});

describe("SwarmStore & WorkflowStore retention GC", () => {
  it("prunes swarm scratch/attachments (including dangling symlinks) only for aged archived terminal runs and keeps metadata", async () => {
    const dir = await makeTempDir("ren-state-gc-swarms-");
    const store = new SwarmStore(path.join(dir, "swarms"));
    openStores.push(store);

    const makeRun = (id: string, originAgentId: string, status: "active" | "finished") => ({
      id,
      name: `swarm-${id}`,
      originAgentId,
      workspaceId: "wks_1",
      worktree: "/tmp/wt",
      branch: "main",
      baseCommit: "0".repeat(40),
      startedAt: "2026-12-01T00:00:00.000Z",
      ...(status === "finished" ? { finishedAt: "2026-12-01T00:10:00.000Z" } : {}),
      status,
      claims: [],
      signedOffCount: status === "finished" ? 2 : 0,
      messageCount: 0,
      commitCount: 0,
      recentCommits: [],
      peers: [],
    });

    store.create(makeRun("active-run", "origin-aged", "active"), "active goal");
    store.create(makeRun("recent-run", "origin-recent", "finished"), "recent goal");
    store.create(makeRun("aged-run", "origin-aged", "finished"), "aged goal");

    for (const id of ["active-run", "recent-run", "aged-run"]) {
      writeFileSync(path.join(dir, "swarms", id, "scratch", "report.md"), "big data");
      writeFileSync(path.join(dir, "swarms", id, "attachments", "shot.png"), "pngdata");
    }
    symlinkSync(
      path.join(dir, "does-not-exist"),
      path.join(dir, "swarms", "aged-run", "scratch", "dangling-link"),
    );

    const result = store.pruneArtifacts(
      (run) => run.owner.kind === "local" && run.owner.agentId === "origin-aged",
    );
    expect(result.prunedRuns).toBe(1);
    expect(result.removedPaths).toBe(2);
    expect(result.checkpoint.busy).toBe(0);

    expect(existsSync(path.join(dir, "swarms", "aged-run", "scratch"))).toBe(false);
    expect(existsSync(path.join(dir, "swarms", "aged-run", "attachments"))).toBe(false);
    expect(existsSync(path.join(dir, "swarms", "aged-run"))).toBe(false);

    expect(existsSync(path.join(dir, "swarms", "active-run", "scratch", "report.md"))).toBe(true);
    expect(existsSync(path.join(dir, "swarms", "recent-run", "scratch", "report.md"))).toBe(true);

    expect(store.get("aged-run").name).toBe("swarm-aged-run");
    expect(store.getGoal("aged-run")).toBe("aged goal");

    const second = store.pruneArtifacts(
      (run) => run.owner.kind === "local" && run.owner.agentId === "origin-aged",
    );
    expect(second.prunedRuns).toBe(0);
  });

  it("budgets nested swarm scratch tree traversal and removal across passes and rechecks eligibility before resuming", async () => {
    const dir = await makeTempDir("ren-state-gc-swarm-bounded-");
    const store = new SwarmStore(path.join(dir, "swarms"));
    openStores.push(store);

    const makeFinished = (id: string, originAgentId: string) => ({
      id,
      name: `swarm-${id}`,
      originAgentId,
      workspaceId: "wks_1",
      worktree: "/tmp/wt",
      branch: "main",
      baseCommit: "0".repeat(40),
      startedAt: "2026-12-01T00:00:00.000Z",
      finishedAt: "2026-12-01T00:10:00.000Z",
      status: "finished" as const,
      claims: [],
      signedOffCount: 1,
      messageCount: 0,
      commitCount: 0,
      recentCommits: [],
      peers: [],
    });

    store.create(makeFinished("nested-run", "origin-aged"), "nested goal");
    const deepDir = path.join(dir, "swarms", "nested-run", "scratch", "a", "b", "c", "d", "e");
    mkdirSync(deepDir, { recursive: true });
    for (let i = 0; i < 12; i += 1) {
      writeFileSync(path.join(deepDir, `file-${i}.txt`), `payload-${i}`);
    }
    const siblingDir = path.join(dir, "swarms", "nested-run", "scratch", "s1", "s2");
    mkdirSync(siblingDir, { recursive: true });
    for (let i = 0; i < 6; i += 1) {
      writeFileSync(path.join(siblingDir, `sib-${i}.txt`), `sib-${i}`);
    }
    writeFileSync(path.join(dir, "swarms", "nested-run", "attachments", "img.png"), "png");

    let afterRowId = 0;
    let passes = 0;
    let totalRemovedEntries = 0;
    let totalPrunedRuns = 0;
    for (let i = 0; i < 40; i += 1) {
      const res = store.pruneArtifacts(
        (run) => run.owner.kind === "local" && run.owner.agentId === "origin-aged",
        {
          limit: 1,
          entryLimit: 4,
          afterRowId,
        },
      );
      expect(res.removedEntries).toBeLessThanOrEqual(4);
      totalRemovedEntries += res.removedEntries;
      totalPrunedRuns += res.prunedRuns;
      passes += 1;
      afterRowId = res.done ? 0 : res.nextAfterRowId;
      if (res.done) break;
    }
    expect(passes).toBeGreaterThan(4);
    expect(totalPrunedRuns).toBe(1);
    expect(totalRemovedEntries).toBeGreaterThanOrEqual(19);
    expect(existsSync(path.join(dir, "swarms", "nested-run"))).toBe(false);

    store.create(makeFinished("rechecked-run", "origin-aged"), "recheck goal");
    const recheckDir = path.join(dir, "swarms", "rechecked-run", "scratch", "sub");
    mkdirSync(recheckDir, { recursive: true });
    for (let i = 0; i < 10; i += 1) {
      writeFileSync(path.join(recheckDir, `keep-${i}.txt`), `data-${i}`);
    }

    let eligible = true;
    const firstPartial = store.pruneArtifacts(() => eligible, {
      limit: 1,
      entryLimit: 3,
      afterRowId: 0,
    });
    expect(firstPartial.done).toBe(false);
    expect(firstPartial.prunedRuns).toBe(0);
    expect(existsSync(recheckDir)).toBe(true);

    eligible = false;
    const afterFlip = store.pruneArtifacts(() => eligible, {
      limit: 1,
      entryLimit: 50,
      afterRowId: firstPartial.nextAfterRowId,
    });
    expect(afterFlip.removedEntries).toBe(0);
    expect(afterFlip.prunedRuns).toBe(0);
    expect(existsSync(recheckDir)).toBe(true);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "defers a run with an unremovable nested file, advances to later eligible runs, and retries on a later sweep",
    async () => {
      const dir = await makeTempDir("ren-state-gc-swarm-eacces-");
      const store = new SwarmStore(path.join(dir, "swarms"));
      openStores.push(store);

      const makeFinished = (id: string) => ({
        id,
        name: `swarm-${id}`,
        originAgentId: "origin-aged",
        workspaceId: "wks_1",
        worktree: "/tmp/wt",
        branch: "main",
        baseCommit: "0".repeat(40),
        startedAt: "2026-12-01T00:00:00.000Z",
        finishedAt: "2026-12-01T00:10:00.000Z",
        status: "finished" as const,
        claims: [],
        signedOffCount: 1,
        messageCount: 0,
        commitCount: 0,
        recentCommits: [],
        peers: [],
      });

      store.create(makeFinished("blocked-run"), "blocked goal");
      const blockedSubDir = path.join(dir, "swarms", "blocked-run", "scratch", "sub");
      mkdirSync(blockedSubDir, { recursive: true });
      const blockedFile = path.join(blockedSubDir, "locked.txt");
      writeFileSync(blockedFile, "locked");

      store.create(makeFinished("removable-run"), "removable goal");
      writeFileSync(path.join(dir, "swarms", "removable-run", "scratch", "ok.txt"), "ok");
      writeFileSync(path.join(dir, "swarms", "removable-run", "attachments", "ok.png"), "png");

      chmodSync(blockedSubDir, 0o500);
      try {
        const firstSweep = store.pruneArtifacts(() => true, { limit: 10, entryLimit: 500 });
        expect(firstSweep.done).toBe(true);
        expect(firstSweep.nextAfterRowId).toBeGreaterThan(1);
        expect(firstSweep.prunedRuns).toBe(1);
        expect(existsSync(blockedFile)).toBe(true);
        expect(existsSync(path.join(dir, "swarms", "removable-run"))).toBe(false);
      } finally {
        chmodSync(blockedSubDir, 0o700);
      }

      let checkedBlocked = false;
      const secondSweep = store.pruneArtifacts(
        (run) => {
          if (run.id === "blocked-run") checkedBlocked = true;
          return true;
        },
        { limit: 10, entryLimit: 500, afterRowId: 0 },
      );
      expect(checkedBlocked).toBe(true);
      expect(secondSweep.done).toBe(true);
      expect(secondSweep.prunedRuns).toBe(1);
      expect(existsSync(path.join(dir, "swarms", "blocked-run"))).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "does not starve later runs when a blocked directory has at least entryLimit unremovable files and preserves failure accounting across attachment continuations",
    async () => {
      const dir = await makeTempDir("ren-state-gc-swarm-eacces-budget-");
      const store = new SwarmStore(path.join(dir, "swarms"));
      openStores.push(store);

      const makeFinished = (id: string) => ({
        id,
        name: `swarm-${id}`,
        originAgentId: "origin-aged",
        workspaceId: "wks_1",
        worktree: "/tmp/wt",
        branch: "main",
        baseCommit: "0".repeat(40),
        startedAt: "2026-12-01T00:00:00.000Z",
        finishedAt: "2026-12-01T00:10:00.000Z",
        status: "finished" as const,
        claims: [],
        signedOffCount: 1,
        messageCount: 0,
        commitCount: 0,
        recentCommits: [],
        peers: [],
      });

      store.create(makeFinished("blocked-many"), "blocked many goal");
      const blockedSubDir = path.join(dir, "swarms", "blocked-many", "scratch", "sub");
      mkdirSync(blockedSubDir, { recursive: true });
      for (let i = 0; i < 500; i += 1) {
        writeFileSync(path.join(blockedSubDir, `locked-${i}.txt`), "locked");
      }

      store.create(makeFinished("removable-after-many"), "removable goal");
      writeFileSync(path.join(dir, "swarms", "removable-after-many", "scratch", "ok.txt"), "ok");
      writeFileSync(
        path.join(dir, "swarms", "removable-after-many", "attachments", "ok.png"),
        "png",
      );

      chmodSync(blockedSubDir, 0o500);
      try {
        const firstSweep = store.pruneArtifacts(() => true, { limit: 10, entryLimit: 500 });
        expect(firstSweep.done).toBe(true);
        expect(firstSweep.nextAfterRowId).toBeGreaterThan(1);
        expect(firstSweep.prunedRuns).toBe(1);
        expect(existsSync(path.join(blockedSubDir, "locked-0.txt"))).toBe(true);
        expect(existsSync(path.join(dir, "swarms", "removable-after-many"))).toBe(false);
      } finally {
        chmodSync(blockedSubDir, 0o700);
      }

      let afterRowId = 0;
      let retryPrunedRuns = 0;
      for (let i = 0; i < 10; i += 1) {
        const res = store.pruneArtifacts(() => true, {
          limit: 10,
          entryLimit: 500,
          afterRowId,
        });
        retryPrunedRuns += res.prunedRuns;
        afterRowId = res.done ? 0 : res.nextAfterRowId;
        if (res.done) break;
      }
      expect(retryPrunedRuns).toBe(1);
      expect(existsSync(path.join(dir, "swarms", "blocked-many"))).toBe(false);

      store.create(makeFinished("blocked-attachments-cont"), "blocked attachments goal");
      const blockedContSubDir = path.join(
        dir,
        "swarms",
        "blocked-attachments-cont",
        "scratch",
        "sub",
      );
      mkdirSync(blockedContSubDir, { recursive: true });
      writeFileSync(path.join(blockedContSubDir, "locked.txt"), "locked");
      for (let i = 0; i < 6; i += 1) {
        writeFileSync(
          path.join(dir, "swarms", "blocked-attachments-cont", "attachments", `att-${i}.png`),
          "png",
        );
      }

      store.create(makeFinished("removable-after-cont"), "removable after cont goal");
      writeFileSync(path.join(dir, "swarms", "removable-after-cont", "scratch", "ok.txt"), "ok");

      chmodSync(blockedContSubDir, 0o500);
      try {
        let contAfterRowId = 0;
        let contPrunedRuns = 0;
        let contDone = false;
        let passes = 0;
        for (let i = 0; i < 15; i += 1) {
          const res = store.pruneArtifacts(() => true, {
            limit: 10,
            entryLimit: 3,
            afterRowId: contAfterRowId,
          });
          passes += 1;
          contPrunedRuns += res.prunedRuns;
          contAfterRowId = res.done ? 0 : res.nextAfterRowId;
          if (res.done) {
            contDone = true;
            break;
          }
        }
        expect(passes).toBeGreaterThan(2);
        expect(contDone).toBe(true);
        expect(contPrunedRuns).toBe(1);
        expect(existsSync(path.join(blockedContSubDir, "locked.txt"))).toBe(true);
        expect(
          existsSync(path.join(dir, "swarms", "blocked-attachments-cont", "attachments")),
        ).toBe(false);
        expect(existsSync(path.join(dir, "swarms", "removable-after-cont"))).toBe(false);
      } finally {
        chmodSync(blockedContSubDir, 0o700);
      }

      const finalSweep = store.pruneArtifacts(() => true, {
        limit: 10,
        entryLimit: 500,
        afterRowId: 0,
      });
      expect(finalSweep.done).toBe(true);
      expect(finalSweep.prunedRuns).toBe(1);
      expect(existsSync(path.join(dir, "swarms", "blocked-attachments-cont"))).toBe(false);
    },
  );

  it("protects finished swarms referenced by another active thread, with an active peer, or when reference scan is incomplete", async () => {
    const dir = await makeTempDir("ren-state-gc-swarm-protect-");
    const renHome = path.join(dir, "daemon");
    mkdirSync(renHome, { recursive: true });
    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const agedIso = new Date(BASE_NOW - 10 * DAY_MS).toISOString();
    await storage.upsert(makeAgentRecord({ id: "aged-origin", archivedAt: agedIso }));
    await storage.upsert(makeAgentRecord({ id: "archived-peer", archivedAt: agedIso }));
    await storage.upsert(makeAgentRecord({ id: "active-peer", archivedAt: null }));
    await storage.upsert(makeAgentRecord({ id: "active-reader", archivedAt: null }));

    const swarmStore = new SwarmStore(path.join(dir, "swarms"));
    openStores.push(swarmStore);
    const makeFinished = (id: string, peerId: string) => ({
      id,
      name: `swarm-${id}`,
      originAgentId: "aged-origin",
      workspaceId: "wks_1",
      worktree: "/tmp/wt",
      branch: "main",
      baseCommit: "0".repeat(40),
      startedAt: "2026-12-01T00:00:00.000Z",
      finishedAt: "2026-12-01T00:10:00.000Z",
      status: "finished" as const,
      claims: [],
      signedOffCount: 1,
      messageCount: 0,
      commitCount: 0,
      recentCommits: [],
      peers: [
        {
          name: "oak",
          provider: "codex",
          model: "gpt-6.3-astra",
          agentId: peerId,
          status: "signed_off" as const,
          lastReadId: 0,
          lastReadAt: "2026-12-01T00:10:00.000Z",
          unreadCount: 0,
          commitCount: 0,
        },
      ],
    });

    swarmStore.create(makeFinished("run-active-peer", "active-peer"), "goal");
    swarmStore.create(makeFinished("run-referenced", "archived-peer"), "goal");
    swarmStore.create(makeFinished("run-eligible", "archived-peer"), "goal");
    for (const id of ["run-active-peer", "run-referenced", "run-eligible"]) {
      writeFileSync(path.join(dir, "swarms", id, "scratch", "report.md"), "report");
    }

    timeline.create({ agentId: "active-reader" }, { epoch: "e-reader" });
    timeline.append({ agentId: "active-reader" }, [
      {
        item: {
          type: "user_message",
          text: `Read ${path.join(dir, "swarms", "run-referenced", "scratch", "report.md")}`,
        },
      },
    ]);

    const remote = (id: string, peer = "archived-peer") => ({
      ...makeFinished(id, peer),
      originAgentId: "active-reader",
      originServerId: "remote",
    });
    swarmStore.create(remote("remote-eligible"), "goal");
    swarmStore.create(remote("remote-peer", "active-peer"), "goal");
    swarmStore.create({ ...remote("remote-active"), status: "active" }, "goal");
    swarmStore.create(
      {
        ...remote("remote-fresh"),
        originAgentId: "aged-origin",
        finishedAt: new Date(BASE_NOW - DAY_MS).toISOString(),
      },
      "goal",
    );
    swarmStore.delete("active-reader");
    const remotePath = (id: string) => path.join(dir, "swarms", id, "attachments", "shot.png");
    for (const id of ["remote-eligible", "remote-peer", "remote-active", "remote-fresh"])
      writeFileSync(remotePath(id), "png");

    const deferred = runStateGcPass({
      database: db,
      renHome,
      pruneSwarms: (canPrune, opts) => swarmStore.pruneArtifacts(canPrune, opts),
      logger: silentLogger,
      now: () => BASE_NOW,
      referenceBudget: { maxRows: 1 },
    });
    expect(deferred.referenceScanComplete).toBe(false);
    expect(deferred.swarms?.prunedRuns).toBe(0);
    expect(existsSync(path.join(dir, "swarms", "run-eligible", "scratch", "report.md"))).toBe(true);

    const completed = runStateGcPass({
      database: db,
      renHome,
      pruneSwarms: (canPrune, opts) => swarmStore.pruneArtifacts(canPrune, opts),
      logger: silentLogger,
      now: () => BASE_NOW,
    });
    expect(completed.referenceScanComplete).toBe(true);
    expect(completed.swarms?.prunedRuns).toBe(2);
    expect(existsSync(remotePath("remote-eligible"))).toBe(false);
    expect(swarmStore.get("remote-eligible").originServerId).toBe("remote");
    for (const id of ["remote-peer", "remote-active", "remote-fresh"])
      expect(existsSync(remotePath(id))).toBe(true);
    expect(existsSync(path.join(dir, "swarms", "run-active-peer", "scratch", "report.md"))).toBe(
      true,
    );
    expect(existsSync(path.join(dir, "swarms", "run-referenced", "scratch", "report.md"))).toBe(
      true,
    );
    expect(existsSync(path.join(dir, "swarms", "run-eligible", "scratch"))).toBe(false);
  });

  it("prunes workflow history blobs only for aged archived terminal runs and keeps run snapshots", async () => {
    const dir = await makeTempDir("ren-state-gc-workflows-");
    const store = new WorkflowStore(path.join(dir, "workflows"));
    openStores.push(store);

    const makeWorkflow = (id: string, originAgentId: string, status: "running" | "succeeded") => ({
      id,
      originAgentId,
      name: "build",
      description: "build workflow",
      status,
      startedAt: "2026-12-01T00:00:00.000Z",
      ...(status === "succeeded" ? { finishedAt: "2026-12-01T00:05:00.000Z" } : {}),
      phases: [{ title: "Implement", status: "succeeded" as const }],
      completedCalls: 1,
      totalCalls: 1,
      cachedCallCount: 0,
      calls: [],
    });

    const program = { script: "export const meta = {};", hash: "h1", args: {} };
    for (const [id, origin, status] of [
      ["wf-running", "origin-aged", "running"],
      ["wf-recent", "origin-recent", "succeeded"],
      ["wf-aged", "origin-aged", "succeeded"],
    ] as const) {
      const run = makeWorkflow(id, origin, status);
      store.create(run, program);
      store.save(run, { kind: "log", message: `log for ${id}`, at: "2026-12-01T00:01:00.000Z" });
    }

    const result = store.pruneHistory(
      (origins) => new Set(origins.filter((origin) => origin === "origin-aged")),
    );
    expect(result.prunedRuns).toBe(1);
    expect(result.removedHistoryRows).toBe(1);
    expect(result.checkpoint.busy).toBe(0);

    expect(store.get("wf-aged").status).toBe("succeeded");
    expect(store.history(store.get("wf-aged")).entries).toEqual([]);
    expect(store.history(store.get("wf-running")).entries).toHaveLength(1);
    expect(store.history(store.get("wf-recent")).entries).toHaveLength(1);

    const second = store.pruneHistory(
      (origins) => new Set(origins.filter((origin) => origin === "origin-aged")),
    );
    expect(second.prunedRuns).toBe(0);
    expect(second.removedHistoryRows).toBe(0);
  });

  async function workflowUploads(origin: "local" | "remote") {
    const dir = await makeTempDir("ren-state-gc-uploads-");
    const renHome = path.join(dir, "daemon");
    mkdirSync(renHome);
    const database = openTestDb(path.join(renHome, "ren.db"));
    const store = new WorkflowStore(path.join(dir, "workflows"));
    openStores.push(store);
    const old = BASE_NOW - 20 * DAY_MS;
    const startedAt = new Date(old).toISOString();
    const add = (id: string, status: WorkflowRun["status"], age: number) => {
      const folder = uploadDirectory(renHome, createUploadId());
      mkdirSync(folder, { recursive: true });
      const file = path.join(folder, "brief.txt");
      writeFileSync(file, "brief");
      setMtime(file, old);
      setMtime(folder, old);
      const run = {
        id,
        status,
        ...(origin === "remote" ? { originServerId: "remote" } : {}),
        originAgentId: "twin",
        name: "build",
        description: "test",
        files: [{ path: file, fileName: "brief.txt", mimeType: "text/plain", size: 5 }],
        phases: [],
        startedAt,
        ...(status === "running"
          ? {}
          : { finishedAt: new Date(BASE_NOW - age * DAY_MS).toISOString() }),
        completedCalls: 0,
        totalCalls: 0,
        cachedCallCount: 0,
        calls: [],
      };
      store.create(run, { script: "test", hash: "h", args: {} });
      store.save(run, { kind: "log", message: id, at: startedAt });
      return file;
    };
    const options: StateGcOptions = {
      database,
      renHome,
      logger: silentLogger,
      now: () => BASE_NOW,
      workflowFiles: store.fileReferences.bind(store),
      pruneWorkflows: (lookup, opts) => store.pruneHistory(lookup, opts),
    };
    return { options, store, add };
  }

  it("releases aged local workflow uploads when their origin is archived", async () => {
    const { options, add } = await workflowUploads("local");
    const { database, renHome } = options;
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database });
    await storage.initialize();
    const agentId = "twin";
    await storage.upsert(makeAgentRecord({ id: agentId, archivedAt: null }));
    const timeline = new SqliteTimelineBackend(database);
    timeline.create({ agentId }, { epoch: "local" });
    const files = [
      add("failed", "failed", 19),
      add("stopped", "stopped", 19),
      add("interrupted", "interrupted", 19),
    ];
    timeline.append({ agentId }, [
      { item: { type: "assistant_message", text: JSON.stringify(files) } },
    ]);
    expect(runStateGcPass(options).artifacts.removedUploads).toBe(0);
    expect(files.every(existsSync)).toBe(true);
    await storage.upsert(
      makeAgentRecord({
        id: agentId,
        archivedAt: new Date(BASE_NOW - 15 * DAY_MS).toISOString(),
      }),
    );
    await storage.flush();
    const result = runStateGcPass(options);
    expect(result.workflows?.prunedRuns).toBe(3);
    expect(result.artifacts.removedUploads).toBe(3);
    for (const file of files) expect(existsSync(path.dirname(file))).toBe(false);
  });

  it("expires remote replay by finish time and scans uploads across reference slices", async () => {
    const { options, store, add } = await workflowUploads("remote");
    const stale = add("stale", "failed", 15);
    const completed = add("done", "succeeded", 15);
    const keep = [
      add("running", "running", 20),
      add("failed", "failed", 1),
      add("interrupted", "interrupted", 1),
      add("stopped", "stopped", 1),
    ];
    store.delete("twin");
    const cursor = makeCursorState();
    const pass = () =>
      runStateGcPass({ ...options, referenceBudget: { maxRows: 1 }, workflowScanLimit: 1 }, cursor);
    expect(pass().referenceScanComplete).toBe(false);
    expect(existsSync(completed)).toBe(true);
    let complete = false;
    for (let i = 0; i < 15 && !complete; i++) {
      complete = pass().referenceScanComplete;
      expect(keep.every(existsSync)).toBe(true);
    }
    expect(complete).toBe(true);
    expect(keep.every(existsSync)).toBe(true);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(completed)).toBe(false);
    for (const id of ["stale", "done"]) expect(store.history(store.get(id)).entries).toEqual([]);
    for (const id of ["running", "failed", "interrupted", "stopped"])
      expect(store.history(store.get(id)).entries).toHaveLength(1);
    expect(() => store.program("stale")).toThrow(/NOT_RESUMABLE/);
  });

  it("prunes workflow history across many distinct origins in one daemon read through production GC", async () => {
    const dir = await makeTempDir("ren-state-gc-wf-bulk-");
    const renHome = path.join(dir, "home");
    const visualsDir = path.join(dir, "visuals");
    await fsp.mkdir(renHome, { recursive: true });
    await fsp.mkdir(visualsDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    const workflowStore = new WorkflowStore(path.join(dir, "workflows"));
    openStores.push(workflowStore);

    const oldIso = new Date(BASE_NOW - 20 * 86_400_000).toISOString();
    const recentIso = new Date(BASE_NOW - 2 * 86_400_000).toISOString();
    const program = { script: "export const meta = {};", hash: "h-bulk", args: {} };

    for (let i = 0; i < 60; i += 1) {
      const originId = `origin-bulk-${i}`;
      const archivedAt = i % 3 === 0 ? oldIso : i % 3 === 1 ? recentIso : null;
      await storage.upsert(
        makeAgentRecord({
          id: originId,
          archivedAt,
          updatedAt: archivedAt ?? new Date(BASE_NOW).toISOString(),
        }),
      );
      const run = {
        id: `wf-bulk-${i}`,
        originAgentId: originId,
        name: "build",
        description: "bulk",
        status: "succeeded" as const,
        startedAt: "2026-12-01T00:00:00.000Z",
        finishedAt: "2026-12-01T00:05:00.000Z",
        phases: [{ title: "Run", status: "succeeded" as const }],
        completedCalls: 1,
        totalCalls: 1,
        cachedCallCount: 0,
        calls: [],
      };
      workflowStore.create(run, program);
      workflowStore.save(run, { kind: "log", message: `log-${i}`, at: "2026-12-01T00:01:00.000Z" });
    }
    await storage.flush();

    let workflowReadCount = 0;
    let inWorkflowPrune = false;
    const countedDb: DaemonDatabase = {
      write: (fn) => db.write(fn),
      read: (fn) => {
        if (inWorkflowPrune) workflowReadCount += 1;
        return db.read(fn);
      },
      incrementalVacuum: (pages) => db.incrementalVacuum?.(pages),
      checkpointWal: () => db.checkpointWal?.() ?? null,
      close: () => db.close(),
    };

    const cursorState = makeCursorState();
    const firstPass = runStateGcPass(
      {
        database: countedDb,
        renHome,
        visualsDir,
        pruneWorkflows: (lookup, opts) => {
          inWorkflowPrune = true;
          try {
            return workflowStore.pruneHistory(lookup, opts);
          } finally {
            inWorkflowPrune = false;
          }
        },
        workflowRunLimit: 5,
        workflowScanLimit: 60,
        logger: silentLogger,
        now: () => BASE_NOW,
      },
      cursorState,
    );
    expect(workflowReadCount).toBe(1);
    expect(firstPass.workflows?.prunedRuns).toBe(5);
    expect(firstPass.workflows?.removedHistoryRows).toBe(5);
    expect(firstPass.workflows?.done).toBe(false);
    expect(cursorState.workflowAfterRowId).toBeGreaterThan(0);
    for (let i = 0; i < 60; i += 1) {
      const remaining = workflowStore.history(workflowStore.get(`wf-bulk-${i}`)).entries.length;
      const shouldBePruned = i % 3 === 0 && i < 15;
      expect(remaining).toBe(shouldBePruned ? 0 : 1);
    }

    workflowReadCount = 0;
    const secondPass = runStateGcPass(
      {
        database: countedDb,
        renHome,
        visualsDir,
        pruneWorkflows: (lookup, opts) => {
          inWorkflowPrune = true;
          try {
            return workflowStore.pruneHistory(lookup, opts);
          } finally {
            inWorkflowPrune = false;
          }
        },
        workflowRunLimit: 20,
        workflowScanLimit: 60,
        logger: silentLogger,
        now: () => BASE_NOW,
      },
      cursorState,
    );
    expect(workflowReadCount).toBe(1);
    expect(secondPass.workflows?.prunedRuns).toBe(15);
    expect(secondPass.workflows?.done).toBe(true);
    expect(cursorState.workflowAfterRowId).toBe(0);
    for (let i = 0; i < 60; i += 1) {
      const remaining = workflowStore.history(workflowStore.get(`wf-bulk-${i}`)).entries.length;
      expect(remaining).toBe(i % 3 === 0 ? 0 : 1);
    }
  });

  it("bounds workflow and swarm row scans across long ineligible prefixes and empty sweeps", async () => {
    const dir = await makeTempDir("ren-state-gc-store-bounded-");
    const wfStore = new WorkflowStore(path.join(dir, "workflows"));
    const swStore = new SwarmStore(path.join(dir, "swarms"));
    openStores.push(wfStore, swStore);

    const program = { script: "export const meta = {};", hash: "hb", args: {} };
    for (let i = 0; i < 65; i += 1) {
      const status = i < 15 ? ("running" as const) : ("succeeded" as const);
      const run = {
        id: `wf-prefix-${i}`,
        originAgentId: "origin-aged",
        name: "build",
        description: "prefix",
        status,
        startedAt: "2026-12-01T00:00:00.000Z",
        ...(status === "succeeded" ? { finishedAt: "2026-12-01T00:05:00.000Z" } : {}),
        phases: [{ title: "Run", status: "succeeded" as const }],
        completedCalls: 1,
        totalCalls: 1,
        cachedCallCount: 0,
        calls: [],
      };
      wfStore.create(run, program);
      if (status === "running") {
        wfStore.save(run, { kind: "log", message: "running", at: "2026-12-01T00:01:00.000Z" });
      }
    }
    const wfTail = {
      id: "wf-tail-eligible",
      originAgentId: "origin-aged",
      name: "build",
      description: "tail",
      status: "succeeded" as const,
      startedAt: "2026-12-01T00:00:00.000Z",
      finishedAt: "2026-12-01T00:05:00.000Z",
      phases: [{ title: "Run", status: "succeeded" as const }],
      completedCalls: 1,
      totalCalls: 1,
      cachedCallCount: 0,
      calls: [],
    };
    wfStore.create(wfTail, program);
    wfStore.save(wfTail, { kind: "log", message: "tail log", at: "2026-12-01T00:01:00.000Z" });

    let wfPredicateCalls = 0;
    let wfAfterRowId = 0;
    let wfPasses = 0;
    let wfZeroMatchPages = 0;
    let wfCursorStalled = false;
    let wfTotalPruned = 0;
    while (wfPasses < 20) {
      const res = wfStore.pruneHistory(
        (origins) => {
          wfPredicateCalls += 1;
          return new Set(origins.filter((origin) => origin === "origin-aged"));
        },
        { limit: 1, scanLimit: 20, afterRowId: wfAfterRowId },
      );
      wfPasses += 1;
      expect(res.scannedRuns).toBeLessThanOrEqual(20);
      if (res.prunedRuns === 0 && !res.done) {
        if (res.nextAfterRowId <= wfAfterRowId) wfCursorStalled = true;
        wfZeroMatchPages += 1;
      }
      wfTotalPruned += res.prunedRuns;
      wfAfterRowId = res.nextAfterRowId;
      if (res.done) break;
    }
    expect(wfTotalPruned).toBe(1);
    expect(wfZeroMatchPages).toBe(3);
    expect(wfCursorStalled).toBe(false);
    expect(wfPredicateCalls).toBe(1);

    let wfEmptyPasses = 0;
    wfAfterRowId = 0;
    while (wfEmptyPasses < 20) {
      const res = wfStore.pruneHistory((origins) => new Set(origins), {
        limit: 1,
        scanLimit: 20,
        afterRowId: wfAfterRowId,
      });
      wfEmptyPasses += 1;
      expect(res.prunedRuns).toBe(0);
      expect(res.scannedRuns).toBeLessThanOrEqual(20);
      wfAfterRowId = res.nextAfterRowId;
      if (res.done) break;
    }
    expect(wfEmptyPasses).toBe(4);

    for (let i = 0; i < 65; i += 1) {
      swStore.create(
        {
          id: `sw-active-${i}`,
          name: `sw-${i}`,
          originAgentId: "origin-aged",
          workspaceId: "wks_1",
          worktree: "/tmp/wt",
          branch: "main",
          baseCommit: "0".repeat(40),
          startedAt: "2026-12-01T00:00:00.000Z",
          status: "active",
          claims: [],
          signedOffCount: 0,
          messageCount: 0,
          commitCount: 0,
          recentCommits: [],
          peers: [],
        },
        "active goal",
      );
    }
    swStore.create(
      {
        id: "sw-tail-eligible",
        name: "sw-tail",
        originAgentId: "origin-aged",
        workspaceId: "wks_1",
        worktree: "/tmp/wt",
        branch: "main",
        baseCommit: "0".repeat(40),
        startedAt: "2026-12-01T00:00:00.000Z",
        finishedAt: "2026-12-01T00:05:00.000Z",
        status: "finished",
        claims: [],
        signedOffCount: 1,
        messageCount: 0,
        commitCount: 0,
        recentCommits: [],
        peers: [],
      },
      "tail goal",
    );
    writeFileSync(path.join(dir, "swarms", "sw-tail-eligible", "scratch", "shot.png"), "png");

    let swPredicateCalls = 0;
    let swAfterRowId = 0;
    let swPasses = 0;
    let swZeroMatchPages = 0;
    let swCursorStalled = false;
    let swTotalPruned = 0;
    while (swPasses < 20) {
      const res = swStore.pruneArtifacts(
        (run) => {
          swPredicateCalls += 1;
          return run.owner.kind === "local" && run.owner.agentId === "origin-aged";
        },
        { limit: 1, scanLimit: 20, afterRowId: swAfterRowId },
      );
      swPasses += 1;
      expect(res.scannedRuns).toBeLessThanOrEqual(20);
      if (res.prunedRuns === 0 && !res.done) {
        if (res.nextAfterRowId <= swAfterRowId) swCursorStalled = true;
        swZeroMatchPages += 1;
      }
      swTotalPruned += res.prunedRuns;
      swAfterRowId = res.nextAfterRowId;
      if (res.done) break;
    }
    expect(swTotalPruned).toBe(1);
    expect(swZeroMatchPages).toBe(3);
    expect(swCursorStalled).toBe(false);
    expect(swPredicateCalls).toBe(1);
    expect(existsSync(path.join(dir, "swarms", "sw-tail-eligible", "scratch"))).toBe(false);

    let swEmptyPasses = 0;
    swAfterRowId = 0;
    while (swEmptyPasses < 20) {
      const res = swStore.pruneArtifacts(() => true, {
        limit: 1,
        scanLimit: 20,
        afterRowId: swAfterRowId,
      });
      swEmptyPasses += 1;
      expect(res.prunedRuns).toBe(0);
      expect(res.scannedRuns).toBeLessThanOrEqual(20);
      swAfterRowId = res.nextAfterRowId;
      if (res.done) break;
    }
    expect(swEmptyPasses).toBe(4);
  });
});

describe("pruneUnreferencedArtifacts", () => {
  it("protects files within TTL, files referenced by active timelines/chunks/queues, and symlinks while pruning expired unreferenced files", async () => {
    const dir = await makeTempDir("ren-state-gc-artifacts-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    const outsideDir = path.join(dir, "outside");
    mkdirSync(providerImagesRoot(renHome), { recursive: true });
    mkdirSync(visualsDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);
    const queue = createSqliteAgentMessageQueueStore(db);

    await storage.upsert(makeAgentRecord({ id: "active-thread", archivedAt: null }));
    await storage.upsert(
      makeAgentRecord({
        id: "archived-thread",
        archivedAt: new Date(BASE_NOW - 20 * DAY_MS).toISOString(),
      }),
    );

    const oldMs = BASE_NOW - 20 * DAY_MS;
    const recentMs = BASE_NOW - 2 * DAY_MS;

    const imgActive = `${"a".repeat(64)}.png`;
    const imgQueued = `${"b".repeat(64)}.png`;
    const imgRecent = `${"c".repeat(64)}.png`;
    const imgOrphan = `${"d".repeat(64)}.png`;
    const imgArchivedOnly = `${"e".repeat(64)}.png`;

    for (const [name, mtime] of [
      [imgActive, oldMs],
      [imgQueued, oldMs],
      [imgRecent, recentMs],
      [imgOrphan, oldMs],
      [imgArchivedOnly, oldMs],
    ] as const) {
      const full = path.join(providerImagesRoot(renHome), name);
      writeFileSync(full, "img");
      setMtime(full, mtime);
    }

    const upActiveId = "upload_11111111-1111-1111-1111-111111111111";
    const upRecentId = "upload_22222222-2222-2222-2222-222222222222";
    const upOrphanId = "upload_33333333-3333-3333-3333-333333333333";

    for (const [id, mtime] of [
      [upActiveId, oldMs],
      [upRecentId, recentMs],
      [upOrphanId, oldMs],
    ] as const) {
      const upDir = uploadDirectory(renHome, id);
      mkdirSync(upDir, { recursive: true });
      const file = path.join(upDir, "doc.txt");
      writeFileSync(file, "payload");
      setMtime(file, mtime);
      setMtime(upDir, mtime);
    }

    const visActiveChunked = "chart-0123456789abcdef.html";
    const visActivePngOnly = "shot-0123456789abcdef.png";
    const visUnrefHtmlForPng = "shot-0123456789abcdef.html";
    const visUnrefPngForHtml = "chart-0123456789abcdef.png";
    const visRecent = "recent-0123456789abcdef.html";
    const visOrphan = "orphan-0123456789abcdef.html";
    const visOrphanPng = "orphan-0123456789abcdef.png";
    for (const [name, mtime] of [
      [visActiveChunked, oldMs],
      [visActivePngOnly, oldMs],
      [visUnrefHtmlForPng, oldMs],
      [visUnrefPngForHtml, oldMs],
      [visRecent, recentMs],
      [visOrphan, oldMs],
      [visOrphanPng, oldMs],
    ] as const) {
      const full = path.join(visualsDir, name);
      writeFileSync(full, "data");
      setMtime(full, mtime);
    }

    const outsideSecret = path.join(outsideDir, "secret.html");
    writeFileSync(outsideSecret, "keep");
    setMtime(outsideSecret, oldMs);
    const symlinkVisual = path.join(visualsDir, "linked-0123456789abcdef.html");
    symlinkSync(outsideSecret, symlinkVisual);

    timeline.create({ agentId: "active-thread" }, { epoch: "e-active" });
    timeline.append({ agentId: "active-thread" }, [
      {
        item: {
          type: "user_message",
          text: `See ${path.join(providerImagesRoot(renHome), imgActive)} and ${path.join(uploadDirectory(renHome, upActiveId), "doc.txt")}`,
        },
      },
      {
        item: {
          type: "assistant_message",
          text: `Visual: file://${visualsDir}/chart-012345`,
        },
      },
      {
        item: {
          type: "assistant_message",
          text: `6789abcdef.html and ${path.join(visualsDir, visActivePngOnly)} done`,
        },
      },
    ]);

    timeline.create({ agentId: "archived-thread" }, { epoch: "e-archived" });
    timeline.append({ agentId: "archived-thread" }, [
      {
        item: {
          type: "user_message",
          text: `Old ${path.join(providerImagesRoot(renHome), imgArchivedOnly)}`,
        },
      },
    ]);

    await queue.enqueue({
      recipientId: "active-thread",
      id: "msg-1",
      text: `queued ${path.join(providerImagesRoot(renHome), imgQueued)}`,
      attachments: [],
      source: null,
      unarchive: false,
      clearPendingPermissions: false,
      urgency: null,
      held: false,
      enqueuedAt: new Date(BASE_NOW).toISOString(),
    });

    const deferredResult = pruneUnreferencedArtifacts({
      database: db,
      renHome,
      visualsDir,
      nowMs: BASE_NOW,
      referenceBudget: { maxRows: 1 },
    });
    expect(deferredResult).toEqual({
      removedProviderImages: 0,
      removedUploads: 0,
      removedVisuals: 0,
      deferred: true,
    });
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(true);

    const result = pruneUnreferencedArtifacts({
      database: db,
      renHome,
      visualsDir,
      nowMs: BASE_NOW,
    });
    expect(result).toEqual({
      removedProviderImages: 2,
      removedUploads: 1,
      removedVisuals: 4,
      deferred: false,
    });

    expect(existsSync(path.join(providerImagesRoot(renHome), imgActive))).toBe(true);
    expect(existsSync(path.join(providerImagesRoot(renHome), imgQueued))).toBe(true);
    expect(existsSync(path.join(providerImagesRoot(renHome), imgRecent))).toBe(true);
    expect(existsSync(path.join(providerImagesRoot(renHome), imgOrphan))).toBe(false);
    expect(existsSync(path.join(providerImagesRoot(renHome), imgArchivedOnly))).toBe(false);

    expect(existsSync(uploadDirectory(renHome, upActiveId))).toBe(true);
    expect(existsSync(uploadDirectory(renHome, upRecentId))).toBe(true);
    expect(existsSync(uploadDirectory(renHome, upOrphanId))).toBe(false);

    expect(existsSync(path.join(visualsDir, visActiveChunked))).toBe(true);
    expect(existsSync(path.join(visualsDir, visActivePngOnly))).toBe(true);
    expect(existsSync(path.join(visualsDir, visUnrefHtmlForPng))).toBe(false);
    expect(existsSync(path.join(visualsDir, visUnrefPngForHtml))).toBe(false);
    expect(existsSync(path.join(visualsDir, visRecent))).toBe(true);
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(false);
    expect(existsSync(path.join(visualsDir, visOrphanPng))).toBe(false);
    expect(existsSync(outsideSecret)).toBe(true);
  });

  it("isolates visual storage and GC bidirectionally between primary and secondary homes", async () => {
    const dir = await makeTempDir("ren-state-gc-ownership-");
    const stateDir = path.join(dir, "state");
    const primaryHome = path.join(stateDir, "daemon");
    const scratchHome = path.join(dir, "scratch-daemon");
    mkdirSync(primaryHome, { recursive: true });
    mkdirSync(scratchHome, { recursive: true });

    expect(daemonOwnsStateDir(primaryHome, stateDir)).toBe(true);
    expect(daemonOwnsStateDir(scratchHome, stateDir)).toBe(false);

    const primaryVisualsDir = resolveVisualsDirForHome(primaryHome, stateDir);
    const scratchVisualsDir = resolveVisualsDirForHome(scratchHome, stateDir);
    const stateDirHomeVisualsDir = resolveVisualsDirForHome(stateDir, stateDir);
    const legacyVisualsDir = path.join(stateDir, "visuals");
    expect(primaryVisualsDir).toBe(path.join(stateDir, "visuals", "primary"));
    expect(scratchVisualsDir).toContain(path.join(stateDir, "visuals", "homes"));
    expect(stateDirHomeVisualsDir).toContain(path.join(stateDir, "visuals", "homes"));
    expect(scratchVisualsDir).not.toBe(legacyVisualsDir);
    expect(stateDirHomeVisualsDir).not.toBe(legacyVisualsDir);
    expect(stateDirHomeVisualsDir).not.toBe(primaryVisualsDir);
    expect(stateDirHomeVisualsDir).not.toBe(scratchVisualsDir);

    const primaryDb = openTestDb(path.join(primaryHome, "ren.db"));
    const primaryStorage = new AgentStorage(path.join(primaryHome, "agents"), silentLogger, {
      database: primaryDb,
    });
    await primaryStorage.initialize();
    await primaryStorage.upsert(makeAgentRecord({ id: "primary-active", archivedAt: null }));

    const scratchDb = openTestDb(path.join(scratchHome, "ren.db"));
    const scratchStorage = new AgentStorage(path.join(scratchHome, "agents"), silentLogger, {
      database: scratchDb,
    });
    await scratchStorage.initialize();
    await scratchStorage.upsert(makeAgentRecord({ id: "scratch-active", archivedAt: null }));

    const stateDirHomeDb = openTestDb(path.join(stateDir, "ren.db"));
    const stateDirHomeStorage = new AgentStorage(path.join(stateDir, "agents"), silentLogger, {
      database: stateDirHomeDb,
    });
    await stateDirHomeStorage.initialize();
    await stateDirHomeStorage.upsert(makeAgentRecord({ id: "statedir-active", archivedAt: null }));

    const primaryVisual = await storeVisual("Primary figure", "<p>p</p>", primaryVisualsDir);
    const primaryOrphan = await storeVisual("Primary orphan", "<p>po</p>", primaryVisualsDir);
    const scratchVisual = await storeVisual("Scratch figure", "<p>s</p>", scratchVisualsDir);
    const scratchOrphan = await storeVisual("Scratch orphan", "<p>so</p>", scratchVisualsDir);
    const legacySharedVisual = await storeVisual(
      "Shared figure",
      "<p>legacy-shared</p>",
      legacyVisualsDir,
    );
    const primaryReusedNameVisual = await storeVisual(
      "Shared figure",
      "<p>legacy-shared</p>",
      primaryVisualsDir,
    );
    const stateDirReusedNameVisual = await storeVisual(
      "Shared figure",
      "<p>legacy-shared</p>",
      stateDirHomeVisualsDir,
    );
    expect(path.basename(primaryReusedNameVisual.path)).toBe(
      path.basename(legacySharedVisual.path),
    );
    expect(path.basename(stateDirReusedNameVisual.path)).toBe(
      path.basename(legacySharedVisual.path),
    );
    expect(primaryReusedNameVisual.path).not.toBe(legacySharedVisual.path);
    expect(stateDirReusedNameVisual.path).not.toBe(legacySharedVisual.path);
    for (const file of [
      primaryVisual.path,
      primaryOrphan.path,
      scratchVisual.path,
      scratchOrphan.path,
      legacySharedVisual.path,
      primaryReusedNameVisual.path,
      stateDirReusedNameVisual.path,
    ]) {
      setMtime(file, BASE_NOW - 20 * DAY_MS);
    }

    const primaryTimeline = new SqliteTimelineBackend(primaryDb);
    primaryTimeline.create({ agentId: "primary-active" }, { epoch: "e-p" });
    primaryTimeline.append({ agentId: "primary-active" }, [
      {
        item: {
          type: "tool_call",
          callId: "c-long",
          name: "shell",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "cat", output: "a".repeat(32_768), exitCode: 0 },
        },
      },
      {
        item: {
          type: "user_message",
          text: `Keep ${primaryVisual.markdown}`,
        },
      },
    ]);

    const scratchTimeline = new SqliteTimelineBackend(scratchDb);
    scratchTimeline.create({ agentId: "scratch-active" }, { epoch: "e-s" });
    scratchTimeline.append({ agentId: "scratch-active" }, [
      {
        item: {
          type: "user_message",
          text: `Keep ${scratchVisual.markdown} and ${legacySharedVisual.markdown}`,
        },
      },
    ]);

    const t0 = performance.now();
    const scan = collectActiveArtifactReferences(primaryDb);
    const elapsedMs = performance.now() - t0;
    expect(scan.complete).toBe(true);
    expect(scan.refs.visuals.has(path.basename(primaryVisual.path).toLowerCase())).toBe(true);
    expect(elapsedMs).toBeLessThan(100);

    const primaryPass = runStateGcPass({
      database: primaryDb,
      renHome: primaryHome,
      visualsDir: primaryVisualsDir,
      logger: silentLogger,
      now: () => BASE_NOW,
    });
    expect(primaryPass.artifacts.removedVisuals).toBe(2);
    expect(existsSync(primaryVisual.path)).toBe(true);
    expect(existsSync(primaryOrphan.path)).toBe(false);
    expect(existsSync(primaryReusedNameVisual.path)).toBe(false);
    expect(existsSync(legacySharedVisual.path)).toBe(true);
    expect(existsSync(scratchVisual.path)).toBe(true);
    expect(existsSync(scratchOrphan.path)).toBe(true);

    const stateDirHomePass = runStateGcPass({
      database: stateDirHomeDb,
      renHome: stateDir,
      visualsDir: stateDirHomeVisualsDir,
      logger: silentLogger,
      now: () => BASE_NOW,
    });
    expect(stateDirHomePass.artifacts.removedVisuals).toBe(1);
    expect(existsSync(stateDirReusedNameVisual.path)).toBe(false);
    expect(existsSync(legacySharedVisual.path)).toBe(true);

    const scratchPass = runStateGcPass({
      database: scratchDb,
      renHome: scratchHome,
      visualsDir: scratchVisualsDir,
      logger: silentLogger,
      now: () => BASE_NOW,
    });
    expect(scratchPass.artifacts.removedVisuals).toBe(1);
    expect(existsSync(scratchVisual.path)).toBe(true);
    expect(existsSync(scratchOrphan.path)).toBe(false);
    expect(existsSync(legacySharedVisual.path)).toBe(true);
    expect(existsSync(primaryVisual.path)).toBe(true);
  });

  it("resumes budgeted active-reference scans across passes and preserves references added or unarchived mid-scan", async () => {
    const dir = await makeTempDir("ren-state-gc-resumable-refs-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    mkdirSync(providerImagesRoot(renHome), { recursive: true });
    mkdirSync(visualsDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);
    const queue = createSqliteAgentMessageQueueStore(db);

    const oldMs = BASE_NOW - 20 * DAY_MS;
    await storage.upsert(makeAgentRecord({ id: "a-active-1", archivedAt: null }));
    await storage.upsert(makeAgentRecord({ id: "b-active-2", archivedAt: null }));
    await storage.upsert(
      makeAgentRecord({
        id: "c-unarchived-mid-scan",
        archivedAt: new Date(oldMs).toISOString(),
      }),
    );

    const visInitial = "initial-0123456789abcdef.html";
    const visAddedMidScan = "midscan-0123456789abcdef.html";
    const visUnarchivedMidScan = "unarchived-0123456789abcdef.html";
    const visOrphan = "orphan-0123456789abcdef.html";
    for (const name of [visInitial, visAddedMidScan, visUnarchivedMidScan, visOrphan]) {
      const full = path.join(visualsDir, name);
      writeFileSync(full, "<html></html>");
      setMtime(full, oldMs);
    }

    const imgQueuedMidScan = `${"9".repeat(64)}.png`;
    const imgQueuedPath = path.join(providerImagesRoot(renHome), imgQueuedMidScan);
    writeFileSync(imgQueuedPath, "png");
    setMtime(imgQueuedPath, oldMs);

    timeline.create({ agentId: "a-active-1" }, { epoch: "e-1" });
    timeline.append({ agentId: "a-active-1" }, [
      { item: { type: "user_message", text: `First ${path.join(visualsDir, visInitial)}` } },
      { item: { type: "user_message", text: "Filler message 1" } },
      { item: { type: "user_message", text: "Filler message 2" } },
    ]);
    timeline.create({ agentId: "b-active-2" }, { epoch: "e-2" });
    timeline.append({ agentId: "b-active-2" }, [
      { item: { type: "user_message", text: "Filler message 3" } },
      { item: { type: "user_message", text: "Filler message 4" } },
    ]);
    timeline.create({ agentId: "c-unarchived-mid-scan" }, { epoch: "e-3" });
    timeline.append({ agentId: "c-unarchived-mid-scan" }, [
      {
        item: {
          type: "user_message",
          text: `Restored ${path.join(visualsDir, visUnarchivedMidScan)}`,
        },
      },
    ]);

    const gc = createStateGc({
      database: db,
      renHome,
      visualsDir,
      logger: silentLogger,
      now: () => BASE_NOW,
      referenceBudget: { maxRows: 2 },
    });

    const first = gc.runNow();
    expect(first?.referenceScanComplete).toBe(false);
    expect(first?.artifacts.deferred).toBe(true);
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(true);

    timeline.append({ agentId: "a-active-1" }, [
      {
        item: {
          type: "assistant_message",
          text: `Added mid-scan ${path.join(visualsDir, visAddedMidScan)}`,
        },
      },
    ]);
    await storage.upsert(makeAgentRecord({ id: "c-unarchived-mid-scan", archivedAt: null }));
    await queue.enqueue({
      recipientId: "a-active-1",
      id: "mid-scan-q",
      text: `Queued ${imgQueuedPath}`,
      attachments: [],
      source: null,
      unarchive: false,
      clearPendingPermissions: false,
      urgency: null,
      held: false,
      enqueuedAt: new Date(BASE_NOW).toISOString(),
    });

    let completedPass = null;
    for (let i = 0; i < 20; i += 1) {
      const pass = gc.runNow();
      if (pass?.referenceScanComplete) {
        completedPass = pass;
        break;
      }
    }
    expect(completedPass).not.toBeNull();
    expect(completedPass?.artifacts.removedVisuals).toBe(1);
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(false);
    expect(existsSync(path.join(visualsDir, visInitial))).toBe(true);
    expect(existsSync(path.join(visualsDir, visAddedMidScan))).toBe(true);
    expect(existsSync(path.join(visualsDir, visUnarchivedMidScan))).toBe(true);
    expect(existsSync(imgQueuedPath)).toBe(true);
    gc.stop();
  });

  it("preserves visuals of a thread archived while the timeline cursor passes its scope and restored without new messages", async () => {
    const dir = await makeTempDir("ren-state-gc-archive-restore-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    mkdirSync(renHome, { recursive: true });
    mkdirSync(visualsDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const oldMs = BASE_NOW - 20 * DAY_MS;
    await storage.upsert(makeAgentRecord({ id: "a-first", archivedAt: null }));
    await storage.upsert(makeAgentRecord({ id: "b-toggled", archivedAt: null }));
    await storage.upsert(makeAgentRecord({ id: "c-after", archivedAt: null }));

    const visRow = "toggled-row-0123456789abcdef.html";
    const visText = "toggled-text-0123456789abcdef.html";
    const visOrphan = "toggled-orphan-0123456789abcdef.html";
    for (const name of [visRow, visText, visOrphan]) {
      const full = path.join(visualsDir, name);
      writeFileSync(full, "<html></html>");
      setMtime(full, oldMs);
    }

    timeline.create({ agentId: "a-first" }, { epoch: "e-first" });
    timeline.append({ agentId: "a-first" }, [
      { item: { type: "user_message", text: "Filler 1" } },
      { item: { type: "user_message", text: "Filler 2" } },
    ]);
    timeline.create({ agentId: "b-toggled" }, { epoch: "e-toggled" });
    timeline.append({ agentId: "b-toggled" }, [
      { item: { type: "user_message", text: `Row ref ${path.join(visualsDir, visRow)}` } },
      { item: { type: "assistant_message", text: `Text ref ${visualsDir}/toggled-text-012345` } },
      { item: { type: "assistant_message", text: "6789abcdef.html end" } },
    ]);
    timeline.create({ agentId: "c-after" }, { epoch: "e-after" });
    timeline.append({ agentId: "c-after" }, [
      { item: { type: "user_message", text: "After 1" } },
      { item: { type: "assistant_message", text: "After chunk 1 " } },
      { item: { type: "assistant_message", text: "After chunk 2" } },
      { item: { type: "user_message", text: "After 2" } },
      { item: { type: "assistant_message", text: "After chunk 3 " } },
      { item: { type: "assistant_message", text: "After chunk 4" } },
    ]);

    const cursorState = makeCursorState();
    const runPass = () =>
      runStateGcPass(
        {
          database: db,
          renHome,
          visualsDir,
          logger: silentLogger,
          now: () => BASE_NOW,
          referenceBudget: { maxRows: 2 },
        },
        cursorState,
      );

    const pass1 = runPass();
    expect(pass1.referenceScanComplete).toBe(false);
    expect(cursorState.referenceScan?.stage).toBe("agents");

    await storage.upsert(
      makeAgentRecord({
        id: "b-toggled",
        archivedAt: new Date(BASE_NOW).toISOString(),
        updatedAt: new Date(BASE_NOW).toISOString(),
      }),
    );

    let passedScopeWhileArchived = false;
    for (let i = 0; i < 15; i += 1) {
      const pass = runPass();
      expect(pass.referenceScanComplete).toBe(false);
      const scan = cursorState.referenceScan;
      if (scan?.stage === "agents" && scan.lastAgentId === "c-after") {
        passedScopeWhileArchived = true;
        break;
      }
    }
    expect(passedScopeWhileArchived).toBe(true);
    expect(cursorState.referenceScan?.stage).not.toBe("catchup");

    await storage.upsert(
      makeAgentRecord({
        id: "b-toggled",
        archivedAt: null,
        updatedAt: new Date(BASE_NOW + 1_000).toISOString(),
      }),
    );

    let completedPass = null;
    for (let i = 0; i < 40; i += 1) {
      const pass = runPass();
      if (pass.referenceScanComplete) {
        completedPass = pass;
        break;
      }
    }
    expect(completedPass).not.toBeNull();
    expect(completedPass?.artifacts.removedVisuals).toBe(1);
    expect(existsSync(path.join(visualsDir, visRow))).toBe(true);
    expect(existsSync(path.join(visualsDir, visText))).toBe(true);
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(false);
  });

  it("allows AgentStorage title update, archive, and restore during a paused scan without trigger conflicts while protecting references", async () => {
    const dir = await makeTempDir("ren-state-gc-upsert-trigger-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    mkdirSync(renHome, { recursive: true });
    mkdirSync(visualsDir, { recursive: true });

    const db = openTestDb(":memory:");
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const oldMs = BASE_NOW - 20 * DAY_MS;
    await storage.upsert(makeAgentRecord({ id: "a-first", archivedAt: null }));
    await storage.upsert(
      makeAgentRecord({ id: "b-toggled", archivedAt: null, title: "Original title" }),
    );
    await storage.upsert(makeAgentRecord({ id: "c-after", archivedAt: null }));

    const visProtected = "upsert-restored-0123456789abcdef.html";
    const visOrphan = "upsert-orphan-0123456789abcdef.html";
    for (const name of [visProtected, visOrphan]) {
      const full = path.join(visualsDir, name);
      writeFileSync(full, "<html></html>");
      setMtime(full, oldMs);
    }

    timeline.create({ agentId: "a-first" }, { epoch: "e-a" });
    timeline.append({ agentId: "a-first" }, [{ item: { type: "user_message", text: "first" } }]);
    timeline.create({ agentId: "b-toggled" }, { epoch: "e-b" });
    timeline.append({ agentId: "b-toggled" }, [
      { item: { type: "user_message", text: `Keep ${path.join(visualsDir, visProtected)}` } },
    ]);
    timeline.create({ agentId: "c-after" }, { epoch: "e-c" });
    timeline.append({ agentId: "c-after" }, [
      { item: { type: "user_message", text: "after 1" } },
      { item: { type: "user_message", text: "after 2" } },
    ]);

    const cursorState = makeCursorState();
    const runPass = () =>
      runStateGcPass(
        {
          database: db,
          renHome,
          visualsDir,
          logger: silentLogger,
          now: () => BASE_NOW,
          referenceBudget: { maxRows: 1 },
        },
        cursorState,
      );

    const pass1 = runPass();
    expect(pass1.referenceScanComplete).toBe(false);

    await storage.upsert(
      makeAgentRecord({
        id: "b-toggled",
        archivedAt: null,
        title: "Renamed title",
        updatedAt: new Date(BASE_NOW + 1_000).toISOString(),
      }),
    );
    await storage.upsert(
      makeAgentRecord({
        id: "b-toggled",
        archivedAt: new Date(BASE_NOW + 2_000).toISOString(),
        title: "Renamed title",
        updatedAt: new Date(BASE_NOW + 2_000).toISOString(),
      }),
    );

    let passedWhileArchived = false;
    for (let i = 0; i < 10; i += 1) {
      const pass = runPass();
      expect(pass.referenceScanComplete).toBe(false);
      if (cursorState.referenceScan?.lastAgentId === "c-after") {
        passedWhileArchived = true;
        break;
      }
    }
    expect(passedWhileArchived).toBe(true);

    await storage.upsert(
      makeAgentRecord({
        id: "b-toggled",
        archivedAt: null,
        title: "Renamed title",
        updatedAt: new Date(BASE_NOW + 3_000).toISOString(),
      }),
    );

    const restored = await storage.get("b-toggled");
    expect(restored?.archivedAt).toBeNull();
    expect(restored?.title).toBe("Renamed title");
    const storedRow = db.read((sql) =>
      sql.get<{ archived_at: string | null; title: string | null }>(
        "SELECT archived_at, title FROM agents WHERE id = ?",
        "b-toggled",
      ),
    );
    expect(storedRow).toEqual({ archived_at: null, title: "Renamed title" });

    let completedPass = null;
    for (let i = 0; i < 30; i += 1) {
      const pass = runPass();
      if (pass.referenceScanComplete) {
        completedPass = pass;
        break;
      }
    }
    expect(completedPass).not.toBeNull();
    expect(completedPass?.artifacts.removedVisuals).toBe(1);
    expect(existsSync(path.join(visualsDir, visProtected))).toBe(true);
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(false);
  });

  it("discards partial reference coverage when dirty tracker installation fails or its table disappears and protects same-connection writes", async () => {
    const dir = await makeTempDir("ren-state-gc-tracker-fail-");
    const renHome = path.join(dir, "daemon");
    mkdirSync(renHome, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const agedIso = new Date(BASE_NOW - 10 * DAY_MS).toISOString();
    await storage.upsert(makeAgentRecord({ id: "active-reader", archivedAt: null }));
    await storage.upsert(makeAgentRecord({ id: "z-after-reader", archivedAt: null }));
    await storage.upsert(makeAgentRecord({ id: "aged-origin", archivedAt: agedIso }));

    timeline.create({ agentId: "active-reader" }, { epoch: "e-reader" });
    timeline.append({ agentId: "active-reader" }, [
      { item: { type: "user_message", text: "initial row" } },
      { item: { type: "user_message", text: "second row" } },
    ]);
    timeline.create({ agentId: "z-after-reader" }, { epoch: "e-after" });
    timeline.append({ agentId: "z-after-reader" }, [
      { item: { type: "user_message", text: "after reader row" } },
    ]);

    const swarmStore = new SwarmStore(path.join(dir, "swarms"));
    openStores.push(swarmStore);
    const makeFinished = (id: string) => ({
      id,
      name: `swarm-${id}`,
      originAgentId: "aged-origin",
      workspaceId: "wks_1",
      worktree: "/tmp/wt",
      branch: "main",
      baseCommit: "0".repeat(40),
      startedAt: "2026-12-01T00:00:00.000Z",
      finishedAt: "2026-12-01T00:10:00.000Z",
      status: "finished" as const,
      claims: [],
      signedOffCount: 1,
      messageCount: 0,
      commitCount: 0,
      recentCommits: [],
      peers: [],
    });

    swarmStore.create(makeFinished("run-linked-fail"), "linked fail goal");
    swarmStore.create(makeFinished("run-unreferenced"), "unreferenced goal");
    const linkedFailScratch = path.join(dir, "swarms", "run-linked-fail", "scratch", "report.md");
    const unreferencedScratch = path.join(
      dir,
      "swarms",
      "run-unreferenced",
      "scratch",
      "report.md",
    );
    writeFileSync(linkedFailScratch, "keep after query_only");
    writeFileSync(unreferencedScratch, "prune");

    const gc = createStateGc({
      database: db,
      renHome,
      pruneSwarms: (canPrune, opts) => swarmStore.pruneArtifacts(canPrune, opts),
      logger: silentLogger,
      now: () => BASE_NOW,
      referenceBudget: { maxRows: 5 },
    });

    db.read((sql) => sql.get("PRAGMA query_only = ON"));
    const pass1 = gc.runNow();
    expect(pass1?.referenceScanComplete).toBe(false);
    expect(pass1?.swarms?.prunedRuns).toBe(0);
    expect(existsSync(linkedFailScratch)).toBe(true);
    expect(existsSync(unreferencedScratch)).toBe(true);

    db.read((sql) => sql.get("PRAGMA query_only = OFF"));
    timeline.append({ agentId: "active-reader" }, [
      { item: { type: "user_message", text: `Reference ${linkedFailScratch}` } },
    ]);

    const pass2 = gc.runNow();
    expect(pass2?.referenceScanComplete).toBe(false);
    expect(pass2?.swarms?.prunedRuns).toBe(0);

    let completed = null;
    for (let i = 0; i < 20; i += 1) {
      const pass = gc.runNow();
      if (pass?.referenceScanComplete) {
        completed = pass;
        break;
      }
    }
    expect(completed).not.toBeNull();
    expect(completed?.swarms?.prunedRuns).toBe(1);
    expect(existsSync(linkedFailScratch)).toBe(true);
    expect(existsSync(unreferencedScratch)).toBe(false);
    gc.stop();

    swarmStore.create(makeFinished("run-linked-drop"), "linked drop goal");
    const linkedDropScratch = path.join(dir, "swarms", "run-linked-drop", "scratch", "report.md");
    writeFileSync(linkedDropScratch, "keep after temp drop");

    const gc2 = createStateGc({
      database: db,
      renHome,
      pruneSwarms: (canPrune, opts) => swarmStore.pruneArtifacts(canPrune, opts),
      logger: silentLogger,
      now: () => BASE_NOW,
      referenceBudget: { maxRows: 6 },
    });

    const dropPass1 = gc2.runNow();
    expect(dropPass1?.referenceScanComplete).toBe(false);
    expect(
      db.read((sql) =>
        sql.get("SELECT 1 FROM sqlite_temp_master WHERE type = 'table' AND name = '_ren_gc_dirty'"),
      ),
    ).toBeDefined();

    db.write((sql) => {
      for (const trigger of [
        "_ren_gc_tr_agents_ins",
        "_ren_gc_tr_agents_upd",
        "_ren_gc_tr_scopes_ins",
        "_ren_gc_tr_scopes_upd",
        "_ren_gc_tr_rows_ins",
        "_ren_gc_tr_rows_upd",
        "_ren_gc_tr_text_ins",
        "_ren_gc_tr_text_upd",
        "_ren_gc_tr_queue_ins",
        "_ren_gc_tr_queue_upd",
      ]) {
        sql.exec(`DROP TRIGGER IF EXISTS temp.${trigger};`);
      }
      sql.exec("DROP TABLE IF EXISTS temp._ren_gc_dirty;");
    });

    timeline.append({ agentId: "active-reader" }, [
      { item: { type: "user_message", text: `Reference ${linkedDropScratch}` } },
    ]);

    const dropPass2 = gc2.runNow();
    expect(dropPass2?.referenceScanComplete).toBe(false);
    expect(dropPass2?.swarms?.prunedRuns).toBe(0);

    let dropCompleted = null;
    for (let i = 0; i < 25; i += 1) {
      const pass = gc2.runNow();
      if (pass?.referenceScanComplete) {
        dropCompleted = pass;
        break;
      }
    }
    expect(dropCompleted).not.toBeNull();
    expect(dropCompleted?.swarms?.prunedRuns).toBe(0);
    expect(existsSync(linkedDropScratch)).toBe(true);
    gc2.stop();
  });

  it("protects aged provider images, visual PNGs, and finished swarm scratch files referenced only via encoded /local-image URLs including roots with parentheses and apostrophes", async () => {
    const baseDir = await makeTempDir("ren-state-gc-local-image-");
    const oldMs = BASE_NOW - 20 * DAY_MS;

    for (const rootName of ["standard", "Ren (QA)", "O'Neil"]) {
      const dir = path.join(baseDir, rootName);
      const renHome = path.join(dir, "daemon");
      const visualsDir = path.join(dir, "visuals");
      const imgDir = providerImagesRoot(renHome);
      mkdirSync(imgDir, { recursive: true });
      mkdirSync(visualsDir, { recursive: true });

      const db = openTestDb(path.join(renHome, "ren.db"));
      const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, {
        database: db,
      });
      await storage.initialize();
      const timeline = new SqliteTimelineBackend(db);

      await storage.upsert(makeAgentRecord({ id: "active-encoded", archivedAt: null }));
      await storage.upsert(
        makeAgentRecord({ id: "aged-origin", archivedAt: new Date(oldMs).toISOString() }),
      );

      const imgProtectedPath = path.join(imgDir, `${"a".repeat(64)}.png`);
      const imgControlPath = path.join(imgDir, `${"b".repeat(64)}.png`);
      const visProtectedPath = path.join(visualsDir, "encoded-shot-0123456789abcdef.png");
      const visControlPath = path.join(visualsDir, "encoded-orphan-0123456789abcdef.png");
      for (const file of [imgProtectedPath, imgControlPath, visProtectedPath, visControlPath]) {
        writeFileSync(file, "png");
        setMtime(file, oldMs);
      }

      const swarmStore = new SwarmStore(path.join(dir, "swarms"));
      openStores.push(swarmStore);
      const makeFinished = (id: string) => ({
        id,
        name: `swarm-${id}`,
        originAgentId: "aged-origin",
        workspaceId: "wks_1",
        worktree: "/tmp/wt",
        branch: "main",
        baseCommit: "0".repeat(40),
        startedAt: "2026-12-01T00:00:00.000Z",
        finishedAt: "2026-12-01T00:10:00.000Z",
        status: "finished" as const,
        claims: [],
        signedOffCount: 1,
        messageCount: 0,
        commitCount: 0,
        recentCommits: [],
        peers: [],
      });

      swarmStore.create(makeFinished("run-encoded-keep"), "keep goal");
      swarmStore.create(makeFinished("run-encoded-prune"), "prune goal");
      const swarmProtectedPath = path.join(
        dir,
        "swarms",
        "run-encoded-keep",
        "scratch",
        "shot.png",
      );
      const swarmControlPath = path.join(dir, "swarms", "run-encoded-prune", "scratch", "shot.png");
      writeFileSync(swarmProtectedPath, "png");
      writeFileSync(swarmControlPath, "png");

      timeline.create({ agentId: "active-encoded" }, { epoch: "e-enc" });
      timeline.append({ agentId: "active-encoded" }, [
        {
          item: {
            type: "assistant_message",
            text:
              `![provider](/local-image?path=${encodeURIComponent(imgProtectedPath)})` +
              `![visual](/local-image?path=${encodeURIComponent(visProtectedPath)}&_r=1)\n` +
              `![swarm](/local-image?path=${encodeURIComponent(swarmProtectedPath)})`,
          },
        },
      ]);

      const pass = runStateGcPass({
        database: db,
        renHome,
        visualsDir,
        pruneSwarms: (canPrune, opts) => swarmStore.pruneArtifacts(canPrune, opts),
        logger: silentLogger,
        now: () => BASE_NOW,
      });

      expect(pass.referenceScanComplete, rootName).toBe(true);
      expect(pass.artifacts.removedProviderImages, rootName).toBe(1);
      expect(pass.artifacts.removedVisuals, rootName).toBe(1);
      expect(pass.swarms?.prunedRuns, rootName).toBe(1);
      expect(existsSync(imgProtectedPath), rootName).toBe(true);
      expect(existsSync(imgControlPath), rootName).toBe(false);
      expect(existsSync(visProtectedPath), rootName).toBe(true);
      expect(existsSync(visControlPath), rootName).toBe(false);
      expect(existsSync(swarmProtectedPath), rootName).toBe(true);
      expect(existsSync(swarmControlPath), rootName).toBe(false);
    }
  });

  it("protects swarm scratch images and artifacts linked via percent-encoded file: and sandbox: URLs while pruning unreferenced controls", async () => {
    const dir = await makeTempDir("ren-state-gc-file-sandbox-links-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    const imgDir = providerImagesRoot(renHome);
    mkdirSync(imgDir, { recursive: true });
    mkdirSync(visualsDir, { recursive: true });

    const oldMs = BASE_NOW - 20 * DAY_MS;
    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    await storage.upsert(makeAgentRecord({ id: "active-linker", archivedAt: null }));
    await storage.upsert(
      makeAgentRecord({ id: "aged-origin", archivedAt: new Date(oldMs).toISOString() }),
    );

    const imgFileKeep = path.join(imgDir, `${"c".repeat(64)}.png`);
    const imgControl = path.join(imgDir, `${"d".repeat(64)}.png`);
    const visSandboxKeep = path.join(visualsDir, "sandbox-shot-0123456789abcdef.png");
    const visControl = path.join(visualsDir, "sandbox-orphan-0123456789abcdef.png");
    for (const file of [imgFileKeep, imgControl, visSandboxKeep, visControl]) {
      writeFileSync(file, "png");
      setMtime(file, oldMs);
    }

    const swarmStore = new SwarmStore(path.join(dir, "swarms"));
    openStores.push(swarmStore);
    const makeFinished = (id: string) => ({
      id,
      name: `swarm-${id}`,
      originAgentId: "aged-origin",
      workspaceId: "wks_1",
      worktree: "/tmp/wt",
      branch: "main",
      baseCommit: "0".repeat(40),
      startedAt: "2026-12-01T00:00:00.000Z",
      finishedAt: "2026-12-01T00:10:00.000Z",
      status: "finished" as const,
      claims: [],
      signedOffCount: 1,
      messageCount: 0,
      commitCount: 0,
      recentCommits: [],
      peers: [],
    });

    const fileSwarmId = "11111111-2222-3333-4444-555555555555";
    const sandboxSwarmId = "66666666-7777-8888-9999-aaaaaaaaaaaa";
    const controlSwarmId = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
    swarmStore.create(makeFinished(fileSwarmId), "file link goal");
    swarmStore.create(makeFinished(sandboxSwarmId), "sandbox link goal");
    swarmStore.create(makeFinished(controlSwarmId), "control goal");

    const fileSwarmShot = path.join(dir, "swarms", fileSwarmId, "scratch", "shot.png");
    const sandboxSwarmShot = path.join(dir, "swarms", sandboxSwarmId, "scratch", "shot.png");
    const controlSwarmShot = path.join(dir, "swarms", controlSwarmId, "scratch", "shot.png");
    writeFileSync(fileSwarmShot, "png");
    writeFileSync(sandboxSwarmShot, "png");
    writeFileSync(controlSwarmShot, "png");

    timeline.create({ agentId: "active-linker" }, { epoch: "e-links" });
    timeline.append({ agentId: "active-linker" }, [
      {
        item: {
          type: "assistant_message",
          text:
            `![art](file:///tmp/state/swarms%2F${fileSwarmId}%2Fscratch%2Fshot.png)\n` +
            `![sand](sandbox:/tmp/state/swarms%2F${sandboxSwarmId}%2Fscratch%2Fshot.png:10-20)\n` +
            `[img](file://localhost/tmp/state/paseo-attachments%2F${"c".repeat(64)}.png?v=1)\n` +
            `[vis](sandbox:/tmp/state/visuals%2Fsandbox-shot-0123456789abcdef.png#L1)`,
        },
      },
    ]);

    const refs = collectActiveArtifactReferences(db);
    expect(refs.complete).toBe(true);
    expect(refs.refs.swarmRunIds.has(fileSwarmId)).toBe(true);
    expect(refs.refs.swarmRunIds.has(sandboxSwarmId)).toBe(true);
    expect(refs.refs.swarmRunIds.has(controlSwarmId)).toBe(false);

    const pass = runStateGcPass({
      database: db,
      renHome,
      visualsDir,
      pruneSwarms: (canPrune, opts) => swarmStore.pruneArtifacts(canPrune, opts),
      logger: silentLogger,
      now: () => BASE_NOW,
    });

    expect(pass.referenceScanComplete).toBe(true);
    expect(pass.swarms?.prunedRuns).toBe(1);
    expect(pass.artifacts.removedProviderImages).toBe(1);
    expect(pass.artifacts.removedVisuals).toBe(1);
    expect(existsSync(fileSwarmShot)).toBe(true);
    expect(existsSync(sandboxSwarmShot)).toBe(true);
    expect(existsSync(controlSwarmShot)).toBe(false);
    expect(existsSync(imgFileKeep)).toBe(true);
    expect(existsSync(imgControl)).toBe(false);
    expect(existsSync(visSandboxKeep)).toBe(true);
    expect(existsSync(visControl)).toBe(false);
  });

  it("rescans a child timeline scope from the beginning when child removal and replacement reuse the scope id and next_seq with a new epoch", async () => {
    const dir = await makeTempDir("ren-state-gc-scope-epoch-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    mkdirSync(renHome, { recursive: true });
    mkdirSync(visualsDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const oldMs = BASE_NOW - 20 * DAY_MS;
    await storage.upsert(makeAgentRecord({ id: "parent-active", archivedAt: null }));

    const visReplacementRow = "child-row-0123456789abcdef.html";
    const visReplacementText = "child-text-0123456789abcdef.html";
    const visOrphan = "child-orphan-0123456789abcdef.html";
    for (const name of [visReplacementRow, visReplacementText, visOrphan]) {
      const full = path.join(visualsDir, name);
      writeFileSync(full, "<html></html>");
      setMtime(full, oldMs);
    }

    timeline.create({ agentId: "parent-active" }, { epoch: "e-parent" });
    timeline.append({ agentId: "parent-active" }, [{ item: { type: "user_message", text: "p" } }]);
    timeline.create({ agentId: "parent-active", subagentId: "child-1" }, { epoch: "e-child-1" });
    timeline.append({ agentId: "parent-active", subagentId: "child-1" }, [
      { item: { type: "assistant_message", text: "old chunk 1 " } },
      { item: { type: "assistant_message", text: "old chunk 2" } },
    ]);

    const beforeScope = db.read((sql) =>
      sql.get<{ id: number; epoch: string; next_seq: number }>(
        "SELECT id, epoch, next_seq FROM timeline_scopes WHERE agent_id = ? AND subagent_id = ?",
        "parent-active",
        "child-1",
      ),
    );
    expect(beforeScope).toEqual({ id: 2, epoch: "e-child-1", next_seq: 3 });

    const cursorState = makeCursorState();
    const runPass = () =>
      runStateGcPass(
        {
          database: db,
          renHome,
          visualsDir,
          logger: silentLogger,
          now: () => BASE_NOW,
          referenceBudget: { maxRows: 3 },
        },
        cursorState,
      );

    let pausedOnChild = false;
    for (let i = 0; i < 10; i += 1) {
      const pass = runPass();
      expect(pass.referenceScanComplete).toBe(false);
      const activeScope = cursorState.referenceScan?.activeScope;
      if (activeScope?.scopeId === 2) {
        pausedOnChild = true;
        break;
      }
    }
    expect(pausedOnChild).toBe(true);

    timeline.delete({ agentId: "parent-active", subagentId: "child-1" });
    timeline.create({ agentId: "parent-active", subagentId: "child-2" }, { epoch: "e-child-2" });
    timeline.append({ agentId: "parent-active", subagentId: "child-2" }, [
      {
        item: {
          type: "assistant_message",
          text: `Keep ${path.join(visualsDir, visReplacementRow)} ${visualsDir}/child-text-012345`,
        },
      },
      { item: { type: "assistant_message", text: "6789abcdef.html done" } },
    ]);

    const afterScope = db.read((sql) =>
      sql.get<{ id: number; epoch: string; next_seq: number }>(
        "SELECT id, epoch, next_seq FROM timeline_scopes WHERE agent_id = ? AND subagent_id = ?",
        "parent-active",
        "child-2",
      ),
    );
    expect(afterScope).toEqual({ id: 2, epoch: "e-child-2", next_seq: 3 });

    let completedPass = null;
    for (let i = 0; i < 20; i += 1) {
      const pass = runPass();
      if (pass.referenceScanComplete) {
        completedPass = pass;
        break;
      }
    }
    expect(completedPass).not.toBeNull();
    expect(completedPass?.artifacts.removedVisuals).toBe(1);
    expect(existsSync(path.join(visualsDir, visReplacementRow))).toBe(true);
    expect(existsSync(path.join(visualsDir, visReplacementText))).toBe(true);
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(false);
  });

  it("keeps metadata reads strictly bounded under a small budget even with tens of thousands of empty queue recipients", async () => {
    const db = openTestDb(":memory:");
    const storage = new AgentStorage(
      path.join(await makeTempDir("ren-state-gc-mem-"), "agents"),
      silentLogger,
      { database: db },
    );
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    for (let i = 0; i < 5; i += 1) {
      const id = `active-${String(i).padStart(2, "0")}`;
      await storage.upsert(makeAgentRecord({ id, archivedAt: null }));
      timeline.create({ agentId: id }, { epoch: `e-${i}` });
      timeline.append({ agentId: id }, [{ item: { type: "user_message", text: `msg ${i}` } }]);
    }

    db.write((sql) => {
      for (let i = 0; i < 50_000; i += 1) {
        sql.run(
          "INSERT INTO agent_message_queue_recipients (recipient_id, next_seq) VALUES (?, ?)",
          `historical-recipient-${i}`,
          5,
        );
      }
    });

    let visitedDataRows = 0;
    const countingDb: DaemonDatabase = {
      write: (fn) => db.write(fn),
      close: () => db.close(),
      read: (fn) =>
        db.read((sql) => {
          const countedSql: ReadSql = {
            get: new Proxy(sql.get, {
              apply(target, thisArg, argArray: [string, ...SqlValue[]]) {
                const row: unknown = Reflect.apply(target, thisArg, argArray);
                if (
                  row !== undefined &&
                  !argArray[0].includes("sqlite_master") &&
                  !argArray[0].includes("sqlite_temp_master") &&
                  !argArray[0].startsWith("PRAGMA ")
                ) {
                  visitedDataRows += 1;
                }
                return row;
              },
            }),
            all: new Proxy(sql.all, {
              apply(target, thisArg, argArray: [string, ...SqlValue[]]) {
                const rows: unknown = Reflect.apply(target, thisArg, argArray);
                if (Array.isArray(rows)) visitedDataRows += rows.length;
                return rows;
              },
            }),
            iterate: new Proxy(sql.iterate, {
              apply(target, thisArg, argArray: [string, ...SqlValue[]]) {
                const iter: unknown = Reflect.apply(target, thisArg, argArray);
                if (typeof iter !== "object" || iter === null || !(Symbol.iterator in iter)) {
                  return iter;
                }
                const iterable = iter as Iterable<unknown>;
                return {
                  *[Symbol.iterator]() {
                    for (const row of iterable) {
                      visitedDataRows += 1;
                      yield row;
                    }
                  },
                };
              },
            }),
          };
          return fn(countedSql);
        }),
    };

    const t0 = performance.now();
    const first = collectActiveArtifactReferences(countingDb, { maxRows: 1, maxDurationMs: 5 });
    const elapsedMs = performance.now() - t0;
    expect(first.complete).toBe(false);
    expect(first.scannedRows).toBe(1);
    expect(visitedDataRows).toBe(1);
    expect(elapsedMs).toBeLessThan(100);

    let state = first.state;
    let totalSlices = 1;
    let complete = false;
    while (!complete && totalSlices < 60) {
      const before = visitedDataRows;
      const slice = collectActiveArtifactReferences(
        countingDb,
        { maxRows: 1, maxDurationMs: 5 },
        state,
      );
      expect(slice.scannedRows).toBeLessThanOrEqual(1);
      expect(visitedDataRows - before).toBeLessThanOrEqual(1);
      complete = slice.complete;
      state = slice.state;
      totalSlices += 1;
    }
    expect(complete).toBe(true);
    expect(visitedDataRows).toBeLessThan(30);
  });

  it("completes multi-slice scans despite recurring unrelated and targeted database writes between slices", async () => {
    const db = openTestDb(":memory:");
    const storage = new AgentStorage(
      path.join(await makeTempDir("ren-state-gc-recurring-writes-"), "agents"),
      silentLogger,
      { database: db },
    );
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    for (let i = 0; i < 60; i += 1) {
      const id = `active-${String(i).padStart(3, "0")}`;
      await storage.upsert(makeAgentRecord({ id, archivedAt: null }));
      timeline.create({ agentId: id }, { epoch: `e-${i}` });
      timeline.append({ agentId: id }, [{ item: { type: "user_message", text: `msg ${i}` } }]);
    }

    const lateVisual = "recurring-write-0123456789abcdef.html";
    let state = null;
    let completed = false;
    let finalRefs: Set<string> | null = null;
    for (let pass = 0; pass < 20; pass += 1) {
      const slice = collectActiveArtifactReferences(db, { maxRows: 25 }, state);
      state = slice.state;
      if (slice.complete) {
        completed = true;
        finalRefs = slice.refs.visuals;
        break;
      }
      db.write((sql) => {
        sql.run(
          "INSERT OR REPLACE INTO agent_storage_meta (key, value) VALUES (?, ?)",
          "heartbeat",
          String(pass),
        );
      });
      if (pass === 1) {
        timeline.append({ agentId: "active-000" }, [
          { item: { type: "user_message", text: `Added ${lateVisual}` } },
        ]);
      }
    }
    expect(completed).toBe(true);
    expect(finalRefs?.has(lateVisual)).toBe(true);
  });

  it("skips large archived child scope prefixes and suffixes via active-agent indexes", async () => {
    const db = openTestDb(":memory:");
    const storage = new AgentStorage(
      path.join(await makeTempDir("ren-state-gc-archived-scopes-"), "agents"),
      silentLogger,
      { database: db },
    );
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    await storage.upsert(
      makeAgentRecord({
        id: "archived-prefix",
        archivedAt: new Date(BASE_NOW - 20 * DAY_MS).toISOString(),
      }),
    );
    await storage.upsert(makeAgentRecord({ id: "only-active", archivedAt: null }));
    await storage.upsert(
      makeAgentRecord({
        id: "archived-suffix",
        archivedAt: new Date(BASE_NOW - 20 * DAY_MS).toISOString(),
      }),
    );

    const activeVisual = "indexed-active-0123456789abcdef.html";
    db.write((sql) => {
      for (let i = 0; i < 20_000; i += 1) {
        sql.run(
          "INSERT INTO timeline_scopes (agent_id, subagent_id, epoch, next_seq, min_seq, active_count, active_max_seq_end, retirement_count) " +
            "VALUES (?, ?, ?, 1, 1, 0, 0, 0)",
          "archived-prefix",
          `pre-${i}`,
          `ep-pre-${i}`,
        );
      }
    });
    timeline.create({ agentId: "only-active" }, { epoch: "e-only" });
    timeline.append({ agentId: "only-active" }, [
      { item: { type: "user_message", text: `Keep ${activeVisual}` } },
    ]);
    db.write((sql) => {
      for (let i = 0; i < 20_000; i += 1) {
        sql.run(
          "INSERT INTO timeline_scopes (agent_id, subagent_id, epoch, next_seq, min_seq, active_count, active_max_seq_end, retirement_count) " +
            "VALUES (?, ?, ?, 1, 1, 0, 0, 0)",
          "archived-suffix",
          `suf-${i}`,
          `ep-suf-${i}`,
        );
      }
    });

    const plan = db.read((sql) =>
      sql.all<{ detail: string }>(
        "EXPLAIN QUERY PLAN SELECT id, subagent_id, epoch, next_seq FROM timeline_scopes " +
          "WHERE agent_id = ? AND subagent_id IS NOT NULL ORDER BY subagent_id ASC LIMIT 1",
        "only-active",
      ),
    );
    expect(plan.some((row) => row.detail.includes("USING INDEX timeline_scopes_child"))).toBe(true);

    let state = null;
    let complete = false;
    let maxSliceMs = 0;
    let finalRefs: Set<string> | null = null;
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      const slice = collectActiveArtifactReferences(db, { maxRows: 1, maxDurationMs: 5 }, state);
      const elapsed = performance.now() - t0;
      if (elapsed > maxSliceMs) maxSliceMs = elapsed;
      state = slice.state;
      if (slice.complete) {
        complete = true;
        finalRefs = slice.refs.visuals;
        break;
      }
    }
    expect(complete).toBe(true);
    expect(finalRefs?.has(activeVisual)).toBe(true);
    expect(maxSliceMs).toBeLessThan(50);
  });

  it("revisits queue recipients when a held message is withdrawn and replaced with reused rowid during paused catch-up", async () => {
    const dir = await makeTempDir("ren-state-gc-queue-rowid-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    mkdirSync(renHome, { recursive: true });
    mkdirSync(visualsDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);
    const queue = createSqliteAgentMessageQueueStore(db);

    const oldMs = BASE_NOW - 20 * DAY_MS;
    await storage.upsert(makeAgentRecord({ id: "a-queue", archivedAt: null }));
    await storage.upsert(makeAgentRecord({ id: "b-queue", archivedAt: null }));

    const visReplacedA = "replaced-a-0123456789abcdef.html";
    const visReplacedB = "replaced-b-0123456789abcdef.html";
    const visOrphan = "queue-orphan-0123456789abcdef.html";
    for (const name of [visReplacedA, visReplacedB, visOrphan]) {
      const full = path.join(visualsDir, name);
      writeFileSync(full, "<html></html>");
      setMtime(full, oldMs);
    }

    timeline.create({ agentId: "a-queue" }, { epoch: "e-qa" });
    timeline.append({ agentId: "a-queue" }, [
      { item: { type: "user_message", text: "Seed row 1" } },
      { item: { type: "user_message", text: "Seed row 2" } },
    ]);

    const cursorState = makeCursorState();
    const runPass = () =>
      runStateGcPass(
        {
          database: db,
          renHome,
          visualsDir,
          logger: silentLogger,
          now: () => BASE_NOW,
          referenceBudget: { maxRows: 2 },
        },
        cursorState,
      );

    const pass1 = runPass();
    expect(pass1.referenceScanComplete).toBe(false);

    await storage.upsert(
      makeAgentRecord({
        id: "a-queue",
        archivedAt: null,
        updatedAt: new Date(BASE_NOW + 500).toISOString(),
      }),
    );

    let enteredCatchup = false;
    for (let i = 0; i < 15; i += 1) {
      const pass = runPass();
      expect(pass.referenceScanComplete).toBe(false);
      if (cursorState.referenceScan?.stage === "catchup") {
        enteredCatchup = true;
        break;
      }
    }
    expect(enteredCatchup).toBe(true);

    await queue.enqueue({
      recipientId: "a-queue",
      id: "held-a-1",
      text: "initial held message A",
      attachments: [],
      source: null,
      unarchive: false,
      clearPendingPermissions: false,
      urgency: null,
      held: true,
      enqueuedAt: new Date(BASE_NOW).toISOString(),
    });
    const originalRowId = db.read(
      (sql) =>
        sql.get<{ row_id: number }>(
          "SELECT rowid AS row_id FROM agent_message_queue_items WHERE recipient_id = ?",
          "a-queue",
        )?.row_id,
    );
    expect(originalRowId).toBe(1);

    await queue.enqueue({
      recipientId: "b-queue",
      id: "held-b-1",
      text: "initial held message B",
      attachments: [],
      source: null,
      unarchive: false,
      clearPendingPermissions: false,
      urgency: null,
      held: true,
      enqueuedAt: new Date(BASE_NOW).toISOString(),
    });

    let pausedInCatchupQueue = false;
    for (let i = 0; i < 20; i += 1) {
      const pass = runPass();
      expect(pass.referenceScanComplete).toBe(false);
      if (
        cursorState.referenceScan?.stage === "catchup" &&
        cursorState.referenceScan.catchupQueueRecipientId !== null
      ) {
        pausedInCatchupQueue = true;
        break;
      }
    }
    expect(pausedInCatchupQueue).toBe(true);

    await queue.withdraw("a-queue", "held-a-1");
    await queue.withdraw("b-queue", "held-b-1");
    await queue.enqueue({
      recipientId: "a-queue",
      id: "held-a-2",
      text: `Replacement A ${path.join(visualsDir, visReplacedA)}`,
      attachments: [],
      source: null,
      unarchive: false,
      clearPendingPermissions: false,
      urgency: null,
      held: true,
      enqueuedAt: new Date(BASE_NOW).toISOString(),
    });
    const reusedRowId = db.read(
      (sql) =>
        sql.get<{ row_id: number }>(
          "SELECT rowid AS row_id FROM agent_message_queue_items WHERE recipient_id = ?",
          "a-queue",
        )?.row_id,
    );
    expect(reusedRowId).toBe(1);

    await queue.enqueue({
      recipientId: "b-queue",
      id: "held-b-2",
      text: `Replacement B ${path.join(visualsDir, visReplacedB)}`,
      attachments: [],
      source: null,
      unarchive: false,
      clearPendingPermissions: false,
      urgency: null,
      held: true,
      enqueuedAt: new Date(BASE_NOW).toISOString(),
    });

    let completedPass = null;
    for (let i = 0; i < 40; i += 1) {
      const pass = runPass();
      if (pass.referenceScanComplete) {
        completedPass = pass;
        break;
      }
    }
    expect(completedPass).not.toBeNull();
    expect(completedPass?.artifacts.removedVisuals).toBe(1);
    expect(existsSync(path.join(visualsDir, visReplacedA))).toBe(true);
    expect(existsSync(path.join(visualsDir, visReplacedB))).toBe(true);
    expect(existsSync(path.join(visualsDir, visOrphan))).toBe(false);
  });

  it("streams directory entries incrementally with bounded reads, preserves protected-prefix progress, and closes iterators on completion and shutdown", async () => {
    const dir = await makeTempDir("ren-state-gc-dir-cursor-");
    const renHome = path.join(dir, "daemon");
    const imgDir = providerImagesRoot(renHome);
    mkdirSync(imgDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);
    await storage.upsert(makeAgentRecord({ id: "active-1", archivedAt: null }));

    const oldMs = BASE_NOW - 20 * DAY_MS;
    const protectedNames = Array.from({ length: 4 }, (_, i) => `${String(i).repeat(64)}.png`);
    const orphanNames = [`${"e".repeat(64)}.png`, `${"f".repeat(64)}.png`];
    for (const name of [...protectedNames, ...orphanNames]) {
      const full = path.join(imgDir, name);
      writeFileSync(full, "img");
      setMtime(full, oldMs);
    }

    timeline.create({ agentId: "active-1" }, { epoch: "e-dir" });
    timeline.append({ agentId: "active-1" }, [
      {
        item: {
          type: "user_message",
          text: protectedNames.map((name) => path.join(imgDir, name)).join(" "),
        },
      },
    ]);

    let opens = 0;
    let reads = 0;
    let closes = 0;
    const trackedOpenDir = (dirPath: string) => {
      opens += 1;
      const real = opendirSync(dirPath);
      return {
        readSync() {
          reads += 1;
          return real.readSync();
        },
        closeSync() {
          closes += 1;
          real.closeSync();
        },
      };
    };

    const gc = createStateGc({
      database: db,
      renHome,
      logger: silentLogger,
      now: () => BASE_NOW,
      artifactFileLimit: 1,
      artifactDirScanLimit: 2,
      openDir: trackedOpenDir,
    });

    let totalRemoved = 0;
    for (let passes = 0; passes < 15; passes += 1) {
      const readsBefore = reads;
      const pass = gc.runNow();
      expect(reads - readsBefore).toBeLessThanOrEqual(2);
      totalRemoved += pass?.artifacts.removedProviderImages ?? 0;
      if (closes > 0) break;
    }
    expect(opens).toBe(1);
    expect(closes).toBe(1);
    expect(totalRemoved).toBe(orphanNames.length);
    for (const name of protectedNames) {
      expect(existsSync(path.join(imgDir, name))).toBe(true);
    }
    for (const name of orphanNames) {
      expect(existsSync(path.join(imgDir, name))).toBe(false);
    }
    gc.stop();

    opens = 0;
    reads = 0;
    closes = 0;
    const lateProtected = `${"c".repeat(64)}.png`;
    const lateProtectedPath = path.join(imgDir, lateProtected);
    writeFileSync(lateProtectedPath, "img");
    setMtime(lateProtectedPath, oldMs);

    const stopGc = createStateGc({
      database: db,
      renHome,
      logger: silentLogger,
      now: () => BASE_NOW,
      artifactFileLimit: 1,
      artifactDirScanLimit: 1,
      openDir: trackedOpenDir,
    });
    stopGc.runNow();
    expect(opens).toBe(1);
    expect(reads).toBe(1);
    expect(closes).toBe(0);

    timeline.append({ agentId: "active-1" }, [
      { item: { type: "user_message", text: `Protect ${lateProtectedPath}` } },
    ]);

    stopGc.stop();
    expect(closes).toBe(1);

    opens = 0;
    reads = 0;
    closes = 0;
    const deferredTarget = `${"d".repeat(64)}.png`;
    const deferredTargetPath = path.join(imgDir, deferredTarget);
    writeFileSync(deferredTargetPath, "img");
    setMtime(deferredTargetPath, oldMs);

    const deferredGc = createStateGc({
      database: db,
      renHome,
      logger: silentLogger,
      now: () => BASE_NOW,
      artifactFileLimit: 1,
      artifactDirScanLimit: 2,
      referenceBudget: { maxRows: 1 },
      openDir: trackedOpenDir,
    });
    const deferredPass = deferredGc.runNow();
    expect(deferredPass?.artifacts.deferred).toBe(true);
    expect(opens).toBe(1);
    expect(closes).toBe(0);

    timeline.append({ agentId: "active-1" }, [
      { item: { type: "user_message", text: `Late protect ${deferredTargetPath}` } },
    ]);

    for (let deferredSteps = 0; deferredSteps < 30; deferredSteps += 1) {
      deferredGc.runNow();
      if (closes > 0) break;
    }
    expect(closes).toBe(opens);
    expect(existsSync(deferredTargetPath)).toBe(true);
    deferredGc.stop();

    opens = 0;
    reads = 0;
    closes = 0;
    const oneShot = pruneUnreferencedArtifacts({
      database: db,
      renHome,
      nowMs: BASE_NOW,
      limit: 1,
      dirScanLimit: 1,
      openDir: trackedOpenDir,
    });
    expect(oneShot.removedProviderImages).toBe(0);
    expect(opens).toBe(1);
    expect(reads).toBe(1);
    expect(closes).toBe(1);
    expect(existsSync(lateProtectedPath)).toBe(true);
  });
});

describe("createStateGc & runStateGcPass", () => {
  it("coordinates all retention passes and stops cleanly without further runs", async () => {
    const dir = await makeTempDir("ren-state-gc-orchestration-");
    const renHome = path.join(dir, "daemon");
    const visualsDir = path.join(dir, "visuals");
    mkdirSync(renHome, { recursive: true });
    mkdirSync(visualsDir, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    await storage.upsert(
      makeAgentRecord({
        id: "aged-origin",
        archivedAt: new Date(BASE_NOW - 20 * DAY_MS).toISOString(),
      }),
    );

    const swarmStore = new SwarmStore(path.join(dir, "swarms"));
    const workflowStore = new WorkflowStore(path.join(dir, "workflows"));
    openStores.push(swarmStore, workflowStore);

    swarmStore.create(
      {
        id: "sw-1",
        name: "sw",
        originAgentId: "aged-origin",
        workspaceId: "wks_1",
        worktree: "/tmp/wt",
        branch: "main",
        baseCommit: "0".repeat(40),
        startedAt: "2026-12-01T00:00:00.000Z",
        finishedAt: "2026-12-01T00:05:00.000Z",
        status: "finished",
        claims: [],
        signedOffCount: 2,
        messageCount: 0,
        commitCount: 0,
        recentCommits: [],
        peers: [],
      },
      "goal",
    );
    writeFileSync(path.join(dir, "swarms", "sw-1", "scratch", "notes.md"), "scratch");

    const wfRun = {
      id: "wf-1",
      originAgentId: "aged-origin",
      name: "review",
      description: "review",
      status: "succeeded" as const,
      startedAt: "2026-12-01T00:00:00.000Z",
      finishedAt: "2026-12-01T00:02:00.000Z",
      phases: [{ title: "Review", status: "succeeded" as const }],
      completedCalls: 1,
      totalCalls: 1,
      cachedCallCount: 0,
      calls: [],
    };
    workflowStore.create(wfRun, { script: "export const meta = {};", hash: "h", args: {} });
    workflowStore.save(wfRun, { kind: "log", message: "done", at: "2026-12-01T00:02:00.000Z" });

    const initialTicks: Array<() => void> = [];
    let scheduledTick: (() => void) | null = null;
    let cancelledInitial = false;
    let cancelled = false;
    const gc = createStateGc({
      database: db,
      renHome,
      visualsDir,
      pruneSwarms: (check, opts) => swarmStore.pruneArtifacts(check, opts),
      pruneWorkflows: (check, opts) => workflowStore.pruneHistory(check, opts),
      logger: silentLogger,
      now: () => BASE_NOW,
      scheduleInitial: (tick) => {
        initialTicks.push(tick);
        return () => {
          cancelledInitial = true;
        };
      },
      schedule: (tick) => {
        scheduledTick = tick;
        return () => {
          cancelled = true;
        };
      },
    });

    gc.start();
    expect(existsSync(path.join(dir, "swarms", "sw-1", "scratch"))).toBe(true);
    expect(initialTicks).toHaveLength(1);
    expect(scheduledTick).not.toBeNull();

    initialTicks[0]?.();
    expect(existsSync(path.join(dir, "swarms", "sw-1", "scratch"))).toBe(false);
    expect(workflowStore.history(workflowStore.get("wf-1")).entries).toEqual([]);

    const direct = runStateGcPass({
      database: db,
      renHome,
      visualsDir,
      pruneSwarms: (check, opts) => swarmStore.pruneArtifacts(check, opts),
      pruneWorkflows: (check, opts) => workflowStore.pruneHistory(check, opts),
      logger: silentLogger,
      now: () => BASE_NOW,
    });
    expect(direct.swarms?.prunedRuns).toBe(0);
    expect(direct.workflows?.prunedRuns).toBe(0);

    gc.stop();
    expect(cancelledInitial).toBe(false);
    expect(cancelled).toBe(true);
    expect(gc.runNow()).toBeNull();

    let cancelledBeforeFire = false;
    const earlyStopGc = createStateGc({
      database: db,
      renHome,
      visualsDir,
      logger: silentLogger,
      now: () => BASE_NOW,
      scheduleInitial: () => () => {
        cancelledBeforeFire = true;
      },
      schedule: () => () => undefined,
    });
    earlyStopGc.start();
    earlyStopGc.stop();
    expect(cancelledBeforeFire).toBe(true);
  });

  it("persists the timeline cursor across daemon restarts, rechecks archive eligibility on resume, and clears it on sweep completion", async () => {
    const dir = await makeTempDir("ren-state-gc-restart-cursor-");
    const renHome = path.join(dir, "daemon");
    mkdirSync(renHome, { recursive: true });

    const db = openTestDb(path.join(renHome, "ren.db"));
    const storage = new AgentStorage(path.join(renHome, "agents"), silentLogger, { database: db });
    await storage.initialize();
    const timeline = new SqliteTimelineBackend(db);

    const agedArchivedAt = new Date(BASE_NOW - 20 * DAY_MS).toISOString();
    const smallBatch: Array<{ item: ToolCallTimelineItem }> = Array.from(
      { length: 200 },
      (_, i) => ({
        item: {
          type: "tool_call",
          callId: `small-${i}`,
          name: "shell",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "true", output: "ok", exitCode: 0 },
        },
      }),
    );

    for (let t = 0; t < 42; t += 1) {
      const id = `aged-prefix-${t}`;
      await storage.upsert(makeAgentRecord({ id, archivedAt: agedArchivedAt }));
      timeline.create({ agentId: id }, { epoch: `e-${id}` });
      if (t === 0) {
        timeline.append({ agentId: id }, smallBatch.slice(0, 150));
      } else if (t === 20) {
        timeline.append({ agentId: id }, [
          ...smallBatch.slice(0, 50),
          {
            item: {
              type: "tool_call",
              callId: "restored-mid-oversized",
              name: "shell",
              status: "completed",
              error: null,
              detail: {
                type: "shell",
                command: "cat restored.log",
                output: "r".repeat(12_288),
                exitCode: 0,
              },
            },
          },
          ...smallBatch.slice(51),
        ]);
      } else {
        timeline.append({ agentId: id }, smallBatch);
      }
    }

    const tailId = "aged-tail-oversized";
    await storage.upsert(makeAgentRecord({ id: tailId, archivedAt: agedArchivedAt }));
    timeline.create({ agentId: tailId }, { epoch: "e-tail" });
    timeline.append({ agentId: tailId }, [
      {
        item: {
          type: "tool_call",
          callId: "tail-big",
          name: "shell",
          status: "completed",
          error: null,
          detail: {
            type: "shell",
            command: "cat big.log",
            output: "z".repeat(12_288),
            exitCode: 0,
          },
        },
      },
    ]);

    const readPersistedCursor = (): TimelineCompactionCursor | null => {
      const row = db.read((sql) => {
        const exists =
          sql.get(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ren_state_gc_meta'",
          ) !== undefined;
        if (!exists) return undefined;
        return sql.get<{ value: string }>(
          "SELECT value FROM ren_state_gc_meta WHERE key = 'timeline_cursor'",
        );
      });
      if (!row) return null;
      const parsed: unknown = JSON.parse(row.value);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("scopeId" in parsed) ||
        !("seqStart" in parsed) ||
        typeof parsed.scopeId !== "number" ||
        typeof parsed.seqStart !== "number"
      ) {
        return null;
      }
      return { scopeId: parsed.scopeId, seqStart: parsed.seqStart };
    };

    const runRestartCycle = (): TimelineCompactionCursor | null => {
      const scheduled: { initial: (() => void) | null } = { initial: null };
      const gc = createStateGc({
        database: db,
        renHome,
        logger: silentLogger,
        now: () => BASE_NOW,
        scheduleInitial: (tick) => {
          scheduled.initial = tick;
          return () => undefined;
        },
        schedule: () => () => undefined,
      });
      gc.start();
      expect(scheduled.initial).not.toBeNull();
      scheduled.initial?.();
      gc.stop();
      return readPersistedCursor();
    };

    const cursor1 = runRestartCycle();
    expect(cursor1).not.toBeNull();

    const cursor2 = runRestartCycle();
    expect(cursor2).not.toBeNull();
    expect(cursor2?.scopeId ?? 0).toBeGreaterThan(cursor1?.scopeId ?? 0);
    expect(cursor2?.seqStart ?? Number.MAX_SAFE_INTEGER).toBeLessThan(Number.MAX_SAFE_INTEGER);

    await storage.upsert(makeAgentRecord({ id: "aged-prefix-20", archivedAt: null }));

    const cursor3 = runRestartCycle();
    expect(cursor3).not.toBeNull();
    expect(cursor3?.scopeId ?? 0).toBeGreaterThan(cursor2?.scopeId ?? 0);

    const cursor4 = runRestartCycle();
    expect(cursor4).not.toBeNull();

    const cursor5 = runRestartCycle();
    expect(cursor5).toBeNull();

    const restoredPage = timeline.fetch(
      { agentId: "aged-prefix-20" },
      { direction: "tail", limit: 205 },
    );
    const restoredBig = restoredPage.rows.find(
      (r) => r.item.type === "tool_call" && r.item.callId === "restored-mid-oversized",
    );
    expect(
      restoredBig?.item.type === "tool_call" &&
        restoredBig.item.detail.type === "shell" &&
        restoredBig.item.detail.output?.length,
    ).toBe(12_288);

    const tailPage = timeline.fetch({ agentId: tailId }, { direction: "tail", limit: 10 });
    const tailRow = tailPage.rows.find(
      (r) => r.item.type === "tool_call" && r.item.callId === "tail-big",
    );
    const tailOutput =
      tailRow?.item.type === "tool_call" && tailRow.item.detail.type === "shell"
        ? (tailRow.item.detail.output ?? "")
        : "";
    expect(tailOutput).toContain("…[truncated");
    expect(Buffer.byteLength(tailOutput, "utf8")).toBeLessThan(4096);

    timeline.append({ agentId: "aged-prefix-0" }, [
      {
        item: {
          type: "tool_call",
          callId: "new-head-big",
          name: "shell",
          status: "completed",
          error: null,
          detail: {
            type: "shell",
            command: "cat new.log",
            output: "n".repeat(12_288),
            exitCode: 0,
          },
        },
      },
    ]);
    const cursor6 = runRestartCycle();
    expect(cursor6).not.toBeNull();
    const headPage = timeline.fetch({ agentId: "aged-prefix-0" }, { direction: "tail", limit: 5 });
    const headRow = headPage.rows.find(
      (r) => r.item.type === "tool_call" && r.item.callId === "new-head-big",
    );
    expect(
      headRow?.item.type === "tool_call" &&
        headRow.item.detail.type === "shell" &&
        headRow.item.detail.output,
    ).toContain("…[truncated");
  });
});
