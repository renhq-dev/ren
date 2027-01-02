import { lstatSync, opendirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import type { Logger } from "pino";
import { isRecord } from "@ren/protocol/ren/records";
import { PROVIDER_IMAGE_FILE_NAME, providerImagesRoot, uploadsRoot } from "../attachment-files.js";
import type { DaemonDatabase, ReadSql, WalCheckpointResult } from "../database/index.js";
import { pruneExpiredHandoffBundles } from "./context-handoff/bundle-files.js";
import { renStateDir } from "./state-dir.js";
import type { SwarmPruneCandidate, SwarmPruneResult } from "./swarm/store.js";
import type { WorkflowHistoryPruneResult } from "./workflows/store.js";

const DAY_MS = 24 * 60 * 60 * 1_000;

const DEFAULT_TIMELINE_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_TIMELINE_TOOL_CALL_MAX_BYTES = 4 * 1024;
const DEFAULT_SWARM_RETENTION_MS = 3 * DAY_MS;
const DEFAULT_WORKFLOW_HISTORY_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_ARTIFACT_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_STATE_GC_INITIAL_DELAY_MS = 2_000;
const DEFAULT_STATE_GC_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const DEFAULT_TIMELINE_BATCH_LIMIT = 500;
const DEFAULT_SWARM_RUN_LIMIT = 100;
const DEFAULT_SWARM_SCAN_LIMIT = 400;
const DEFAULT_WORKFLOW_RUN_LIMIT = 200;
const DEFAULT_WORKFLOW_SCAN_LIMIT = 800;
const DEFAULT_ARTIFACT_FILE_LIMIT = 500;
const DEFAULT_ARTIFACT_DIR_SCAN_LIMIT = 2_000;
const DEFAULT_REFERENCE_MAX_ROWS = 20_000;
const DEFAULT_REFERENCE_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_REFERENCE_MAX_DURATION_MS = 250;
const DEFAULT_INCREMENTAL_VACUUM_PAGES = 256;
const REF_SQL_PAGE_SIZE = 256;

const PROVIDER_IMAGE_FILE_RE = new RegExp(`^${PROVIDER_IMAGE_FILE_NAME}$`);
const UPLOAD_DIR_RE = /^upload_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const VISUAL_FILE_RE = /^[^/\\]+\.(?:html|png)$/i;

const PROVIDER_IMAGE_REF_RE = /(?<![0-9a-f])[0-9a-f]{64}\.[a-z0-9]{1,12}/gi;
const UPLOAD_DIR_REF_RE = /upload_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const VISUAL_EXT_RE = /\.(?:html|png)/gi;
const SWARM_REF_RE = /swarms[/\\]([^/\\"'()\s?#]{1,128})[/\\](?:scratch|attachments)/gi;
const MAX_VISUAL_NAME_BACKTRACK = 128;

export interface TimelineCompactionCursor {
  scopeId: number;
  seqStart: number;
}

export interface TimelineCompactionResult {
  scannedRows: number;
  compactedRows: number;
  reclaimedBytes: number;
  nextCursor: TimelineCompactionCursor | null;
  checkpoint: WalCheckpointResult | null;
}

export interface ArtifactPruneResult {
  removedProviderImages: number;
  removedUploads: number;
  removedVisuals: number;
  deferred: boolean;
}

export interface ReferenceScanBudget {
  maxRows?: number;
  maxBytes?: number;
  maxDurationMs?: number;
}

export interface ArtifactDirHandle {
  readSync(): { name: string } | null;
  closeSync(): void;
}

interface ArtifactDirCursor {
  rootDir: string;
  rootReal: string;
  dir: ArtifactDirHandle;
  pendingName: string | null;
}

export interface ArtifactDirCursors {
  providerImages: ArtifactDirCursor | null;
  uploads: ArtifactDirCursor | null;
  visuals: ArtifactDirCursor | null;
}

interface ActiveArtifactReferences {
  providerImages: Set<string>;
  uploadDirs: Set<string>;
  visuals: Set<string>;
  swarmRunIds: Set<string>;
}

interface CatchupScopeTarget {
  scopeId: number;
  fromSeq: number;
}

interface CatchupQueueTarget {
  recipientId: string;
  fromSeq: number;
}

export interface ReferenceScanState {
  stage: "agents" | "timeline_rows" | "timeline_text" | "queue" | "catchup";
  multiSlice: boolean;
  refs: ActiveArtifactReferences;
  baselineActiveAgents: Set<string>;
  baselineAgentUpdatedAt: Map<string, string>;
  baselineScopeNextSeq: Map<number, number>;
  baselineQueueNextSeq: Map<string, number>;
  initialAgentIds: string[];
  initialAgentIndex: number;
  initialScopeIds: number[];
  initialRowScopeIndex: number;
  lastRowSeqStart: number;
  initialTextScopeIndex: number;
  lastTextSeqStart: number;
  lastQueueRecipientId: string | null;
  lastQueueSeq: number;
  catchupPhase: "init" | "agents" | "rows" | "text" | "queue";
  catchupAgentIds: string[];
  catchupAgentIndex: number;
  catchupScopes: CatchupScopeTarget[];
  catchupScopeIndex: number;
  catchupRowSeqStart: number;
  catchupTextSeqStart: number;
  catchupQueueTargets: CatchupQueueTarget[];
  catchupQueueIndex: number;
  catchupQueueSeq: number;
}

export interface StateGcCursorState {
  timelineCursor: TimelineCompactionCursor | null;
  swarmAfterRowId: number;
  workflowAfterRowId: number;
  referenceScan: ReferenceScanState | null;
  artifactDirs: ArtifactDirCursors;
  artifactRootOffset: number;
}

export interface StateGcPassResult {
  handoffsRemoved: number;
  timeline: TimelineCompactionResult;
  swarms: SwarmPruneResult | null;
  workflows: WorkflowHistoryPruneResult | null;
  artifacts: ArtifactPruneResult;
  referenceScanComplete: boolean;
}

export interface StateGcOptions {
  database: DaemonDatabase;
  renHome: string;
  handoffsDir?: string;
  visualsDir?: string;
  pruneSwarms?: (
    canPruneRun: (run: SwarmPruneCandidate) => boolean,
    options?: { limit?: number; scanLimit?: number; afterRowId?: number },
  ) => SwarmPruneResult | null;
  pruneWorkflows?: (
    isOriginArchivedBefore: (originAgentId: string) => boolean,
    options?: { limit?: number; scanLimit?: number; afterRowId?: number },
  ) => WorkflowHistoryPruneResult | null;
  logger: Pick<Logger, "debug" | "info" | "warn">;
  now?: () => number;
  initialDelayMs?: number;
  intervalMs?: number;
  timelineRetentionMs?: number;
  timelineToolCallMaxBytes?: number;
  timelineBatchLimit?: number;
  vacuumPages?: number;
  swarmRetentionMs?: number;
  swarmRunLimit?: number;
  swarmScanLimit?: number;
  workflowRetentionMs?: number;
  workflowRunLimit?: number;
  workflowScanLimit?: number;
  artifactRetentionMs?: number;
  artifactFileLimit?: number;
  artifactDirScanLimit?: number;
  referenceBudget?: ReferenceScanBudget;
  openDir?: (dirPath: string) => ArtifactDirHandle;
  scheduleInitial?: (tick: () => void, delayMs: number) => () => void;
  schedule?: (tick: () => void, intervalMs: number) => () => void;
}

function canonicalizePath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    try {
      return path.join(realpathSync(parent), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

export function daemonOwnsStateDir(renHome: string, stateDir: string): boolean {
  return canonicalizePath(renHome) === canonicalizePath(path.join(stateDir, "daemon"));
}

export function resolveVisualsDirForHome(renHome: string, stateDir = renStateDir()): string {
  return daemonOwnsStateDir(renHome, stateDir)
    ? path.join(stateDir, "visuals", "primary")
    : path.join(renHome, "visuals");
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function truncateUtf8String(text: string, maxBytes: number): string {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) return text;
  if (maxBytes <= 0) return "";
  const marker = `…[truncated ${formatSize(totalBytes)}]`;
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (markerBytes >= maxBytes) {
    return marker.slice(0, Math.max(1, maxBytes));
  }
  const keepBytes = maxBytes - markerBytes;
  let bytes = 0;
  let end = 0;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    const isSurrogatePair =
      code >= 0xd800 &&
      code <= 0xdbff &&
      end + 1 < text.length &&
      text.charCodeAt(end + 1) >= 0xdc00 &&
      text.charCodeAt(end + 1) <= 0xdfff;
    const step = isSurrogatePair ? 2 : 1;
    const charBytes = step === 2 ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes + charBytes > keepBytes) break;
    bytes += charBytes;
    end += step;
  }
  const droppedBytes = Math.max(0, totalBytes - bytes);
  return `${text.slice(0, end)}…[truncated ${formatSize(droppedBytes)}]`;
}

function compactUnknownValue(value: unknown, maxBytes: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return truncateUtf8String(value, maxBytes);
  if (typeof value === "number" || typeof value === "boolean") return value;
  try {
    const serialized: unknown = JSON.stringify(value);
    if (typeof serialized !== "string") return undefined;
    if (Buffer.byteLength(serialized, "utf8") <= maxBytes) return value;
    return truncateUtf8String(serialized, maxBytes);
  } catch {
    return "…[truncated]";
  }
}

function compactStringList(
  items: unknown,
  maxItems: number,
  itemMaxBytes: number,
): string[] | undefined {
  if (!Array.isArray(items)) return undefined;
  const out: string[] = [];
  for (const entry of items) {
    if (typeof entry !== "string") continue;
    if (out.length >= maxItems) break;
    out.push(truncateUtf8String(entry, itemMaxBytes));
  }
  return out;
}

function compactEditDetail(
  detail: Record<string, unknown>,
  payloadBudget: number,
  headerBudget: number,
): Record<string, unknown> {
  const fields = (["oldString", "newString", "unifiedDiff"] as const).filter(
    (field) => typeof detail[field] === "string",
  );
  const perField = Math.max(96, Math.floor(payloadBudget / Math.max(1, fields.length)));
  return {
    ...detail,
    type: "edit",
    filePath:
      typeof detail.filePath === "string" ? truncateUtf8String(detail.filePath, headerBudget) : "",
    ...(typeof detail.oldString === "string"
      ? { oldString: truncateUtf8String(detail.oldString, perField) }
      : {}),
    ...(typeof detail.newString === "string"
      ? { newString: truncateUtf8String(detail.newString, perField) }
      : {}),
    ...(typeof detail.unifiedDiff === "string"
      ? { unifiedDiff: truncateUtf8String(detail.unifiedDiff, perField) }
      : {}),
  };
}

function compactSearchDetail(
  detail: Record<string, unknown>,
  payloadBudget: number,
  headerBudget: number,
): Record<string, unknown> {
  const filePaths = compactStringList(detail.filePaths, 6, 160);
  const annotations = compactStringList(detail.annotations, 4, 120);
  const webResults = Array.isArray(detail.webResults)
    ? detail.webResults
        .filter(
          (entry): entry is { title: string; url: string } =>
            isRecord(entry) && typeof entry.title === "string" && typeof entry.url === "string",
        )
        .slice(0, 4)
        .map((entry) => ({
          title: truncateUtf8String(entry.title, 120),
          url: truncateUtf8String(entry.url, 180),
        }))
    : undefined;
  return {
    ...detail,
    type: "search",
    query: typeof detail.query === "string" ? truncateUtf8String(detail.query, headerBudget) : "",
    truncated: true,
    ...(typeof detail.content === "string"
      ? { content: truncateUtf8String(detail.content, Math.max(96, Math.floor(payloadBudget / 2))) }
      : {}),
    ...(filePaths !== undefined ? { filePaths } : {}),
    ...(webResults !== undefined ? { webResults } : {}),
    ...(annotations !== undefined ? { annotations } : {}),
  };
}

function compactWorktreeSetupDetail(
  detail: Record<string, unknown>,
  payloadBudget: number,
): Record<string, unknown> {
  const rawCommands = Array.isArray(detail.commands) ? detail.commands : [];
  const commands = rawCommands
    .filter((entry): entry is Record<string, unknown> => isRecord(entry))
    .slice(0, 6)
    .map((entry, idx) => ({
      index:
        typeof entry.index === "number" && Number.isInteger(entry.index) && entry.index > 0
          ? entry.index
          : idx + 1,
      command: typeof entry.command === "string" ? truncateUtf8String(entry.command, 160) : "",
      cwd: typeof entry.cwd === "string" ? truncateUtf8String(entry.cwd, 160) : "",
      log: typeof entry.log === "string" ? truncateUtf8String(entry.log, 128) : "",
      status:
        entry.status === "running" || entry.status === "completed" || entry.status === "failed"
          ? entry.status
          : "completed",
      exitCode:
        typeof entry.exitCode === "number" || entry.exitCode === null ? entry.exitCode : null,
      ...(typeof entry.durationMs === "number" ? { durationMs: entry.durationMs } : {}),
    }));
  return {
    ...detail,
    type: "worktree_setup",
    worktreePath:
      typeof detail.worktreePath === "string" ? truncateUtf8String(detail.worktreePath, 256) : "",
    branchName:
      typeof detail.branchName === "string" ? truncateUtf8String(detail.branchName, 160) : "",
    log:
      typeof detail.log === "string"
        ? truncateUtf8String(detail.log, Math.max(96, Math.floor(payloadBudget / 2)))
        : "",
    commands,
    truncated: true,
  };
}

function compactSubAgentDetail(
  detail: Record<string, unknown>,
  payloadBudget: number,
  headerBudget: number,
): Record<string, unknown> {
  const actions = Array.isArray(detail.actions)
    ? detail.actions
        .filter(
          (entry): entry is Record<string, unknown> =>
            isRecord(entry) &&
            typeof entry.index === "number" &&
            typeof entry.toolName === "string",
        )
        .slice(0, 6)
        .map((entry) => ({
          index: entry.index,
          toolName: truncateUtf8String(String(entry.toolName), 80),
          ...(typeof entry.summary === "string"
            ? { summary: truncateUtf8String(entry.summary, 120) }
            : {}),
        }))
    : undefined;
  return {
    ...detail,
    type: "sub_agent",
    ...(typeof detail.description === "string"
      ? { description: truncateUtf8String(detail.description, headerBudget) }
      : {}),
    ...(typeof detail.log === "string"
      ? { log: truncateUtf8String(detail.log, payloadBudget) }
      : {}),
    ...(actions !== undefined ? { actions } : {}),
  };
}

function compactDetail(
  detail: Record<string, unknown>,
  payloadBudget: number,
  headerBudget: number,
): Record<string, unknown> {
  const type = detail.type;
  if (typeof type !== "string") return detail;
  switch (type) {
    case "shell":
      return {
        ...detail,
        type: "shell",
        command:
          typeof detail.command === "string"
            ? truncateUtf8String(detail.command, headerBudget)
            : "",
        ...(typeof detail.output === "string"
          ? { output: truncateUtf8String(detail.output, payloadBudget) }
          : {}),
      };
    case "read":
      return {
        ...detail,
        type: "read",
        filePath:
          typeof detail.filePath === "string"
            ? truncateUtf8String(detail.filePath, headerBudget)
            : "",
        ...(typeof detail.content === "string"
          ? { content: truncateUtf8String(detail.content, payloadBudget) }
          : {}),
      };
    case "edit":
      return compactEditDetail(detail, payloadBudget, headerBudget);
    case "write":
      return {
        ...detail,
        type: "write",
        filePath:
          typeof detail.filePath === "string"
            ? truncateUtf8String(detail.filePath, headerBudget)
            : "",
        ...(typeof detail.content === "string"
          ? { content: truncateUtf8String(detail.content, payloadBudget) }
          : {}),
      };
    case "search":
      return compactSearchDetail(detail, payloadBudget, headerBudget);
    case "fetch": {
      const half = Math.max(96, Math.floor(payloadBudget / 2));
      return {
        ...detail,
        type: "fetch",
        url: typeof detail.url === "string" ? truncateUtf8String(detail.url, headerBudget) : "",
        ...(typeof detail.prompt === "string"
          ? { prompt: truncateUtf8String(detail.prompt, half) }
          : {}),
        ...(typeof detail.result === "string"
          ? { result: truncateUtf8String(detail.result, half) }
          : {}),
      };
    }
    case "worktree_setup":
      return compactWorktreeSetupDetail(detail, payloadBudget);
    case "sub_agent":
      return compactSubAgentDetail(detail, payloadBudget, headerBudget);
    case "plain_text":
      return {
        ...detail,
        type: "plain_text",
        ...(typeof detail.label === "string"
          ? { label: truncateUtf8String(detail.label, headerBudget) }
          : {}),
        ...(typeof detail.text === "string"
          ? { text: truncateUtf8String(detail.text, payloadBudget) }
          : {}),
      };
    case "plan":
      return {
        ...detail,
        type: "plan",
        text: typeof detail.text === "string" ? truncateUtf8String(detail.text, payloadBudget) : "",
      };
    case "unknown": {
      const half = Math.max(96, Math.floor(payloadBudget / 2));
      return {
        type: "unknown",
        input: compactUnknownValue(detail.input, half),
        output: compactUnknownValue(detail.output, half),
      };
    }
    default:
      return detail;
  }
}

function compactToolError(error: unknown, maxBytes: number): unknown {
  if (error === null || error === undefined) return error;
  if (typeof error === "string") return truncateUtf8String(error, maxBytes);
  if (isRecord(error) && typeof error.message === "string") {
    const serialized = JSON.stringify(error);
    if (serialized && Buffer.byteLength(serialized, "utf8") <= maxBytes) return error;
    return { message: truncateUtf8String(error.message, Math.max(64, maxBytes - 32)) };
  }
  return compactUnknownValue(error, maxBytes);
}

function compactMetadata(
  metadata: Record<string, unknown>,
  maxBytes: number,
): Record<string, unknown> | undefined {
  try {
    const serialized = JSON.stringify(metadata);
    if (serialized && Buffer.byteLength(serialized, "utf8") <= maxBytes) return metadata;
  } catch {
    return undefined;
  }
  const kept: Record<string, unknown> = {};
  let used = 2;
  for (const [key, value] of Object.entries(metadata)) {
    const compactValue = compactUnknownValue(value, 128);
    let entryBytes: number;
    try {
      entryBytes = Buffer.byteLength(JSON.stringify({ [key]: compactValue }), "utf8");
    } catch {
      continue;
    }
    if (used + entryBytes > maxBytes) continue;
    kept[key] = compactValue;
    used += entryBytes;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

function buildCompactedEntry(
  entry: Record<string, unknown>,
  item: Record<string, unknown>,
  detail: Record<string, unknown>,
  payloadBudget: number,
  headerBudget: number,
  errorBudget: number,
  dropMetadata: boolean,
): Record<string, unknown> {
  const nextItem: Record<string, unknown> = {
    type: "tool_call",
    callId: item.callId,
    name: item.name,
    status: item.status,
    error: item.status === "failed" ? compactToolError(item.error, errorBudget) : null,
    detail: compactDetail(detail, payloadBudget, headerBudget),
  };
  if (item.mcp !== undefined) nextItem.mcp = item.mcp;
  if (item.agentMessage !== undefined) nextItem.agentMessage = item.agentMessage;
  if (item.agentNotification !== undefined) nextItem.agentNotification = item.agentNotification;
  if (!dropMetadata && isRecord(item.metadata)) {
    const compactedMeta = compactMetadata(item.metadata, 384);
    if (compactedMeta !== undefined) nextItem.metadata = compactedMeta;
  }
  return { ...entry, item: nextItem };
}

export function compactArchivedToolCallRow(
  rawRowJson: string,
  maxBytes = DEFAULT_TIMELINE_TOOL_CALL_MAX_BYTES,
): string | null {
  const originalBytes = Buffer.byteLength(rawRowJson, "utf8");
  if (originalBytes <= maxBytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawRowJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.item)) return null;
  const item = parsed.item;
  if (item.type !== "tool_call" || !isRecord(item.detail)) return null;

  const passes: Array<{
    payloadBudget: number;
    headerBudget: number;
    errorBudget: number;
    dropMetadata: boolean;
  }> = [
    {
      payloadBudget: Math.max(256, Math.floor(maxBytes * 0.45)),
      headerBudget: Math.min(512, Math.max(128, Math.floor(maxBytes * 0.15))),
      errorBudget: 512,
      dropMetadata: false,
    },
    {
      payloadBudget: 256,
      headerBudget: 256,
      errorBudget: 256,
      dropMetadata: true,
    },
    {
      payloadBudget: 96,
      headerBudget: 128,
      errorBudget: 128,
      dropMetadata: true,
    },
  ];

  let best: string | null = null;
  let bestBytes = originalBytes;
  for (const pass of passes) {
    const candidate = JSON.stringify(
      buildCompactedEntry(
        parsed,
        item,
        item.detail,
        pass.payloadBudget,
        pass.headerBudget,
        pass.errorBudget,
        pass.dropMetadata,
      ),
    );
    const bytes = Buffer.byteLength(candidate, "utf8");
    if (bytes < bestBytes) {
      best = candidate;
      bestBytes = bytes;
    }
    if (bytes <= maxBytes) break;
  }
  return best;
}

function tableExists(sql: ReadSql, name: string): boolean {
  return (
    sql.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name) !== undefined
  );
}

export function pruneArchivedTimelineToolCalls(
  database: DaemonDatabase,
  options?: {
    nowMs?: number;
    retentionMs?: number;
    maxBytes?: number;
    limit?: number;
    vacuumPages?: number;
    after?: TimelineCompactionCursor | null;
  },
): TimelineCompactionResult {
  const nowMs = options?.nowMs ?? Date.now();
  const retentionMs = options?.retentionMs ?? DEFAULT_TIMELINE_RETENTION_MS;
  const maxBytes = options?.maxBytes ?? DEFAULT_TIMELINE_TOOL_CALL_MAX_BYTES;
  const limit = Math.max(0, Math.floor(options?.limit ?? DEFAULT_TIMELINE_BATCH_LIMIT));
  const vacuumPages = Math.max(
    0,
    Math.floor(options?.vacuumPages ?? DEFAULT_INCREMENTAL_VACUUM_PAGES),
  );
  const cutoffIso = new Date(nowMs - retentionMs).toISOString();
  const after = options?.after ?? null;

  const hasTables = database.read(
    (sql) =>
      tableExists(sql, "agents") &&
      tableExists(sql, "timeline_scopes") &&
      tableExists(sql, "timeline_rows"),
  );
  if (!hasTables) {
    return {
      scannedRows: 0,
      compactedRows: 0,
      reclaimedBytes: 0,
      nextCursor: null,
      checkpoint: database.checkpointWal?.() ?? null,
    };
  }

  let scannedRows = 0;
  let compactedRows = 0;
  let reclaimedBytes = 0;
  let nextCursor: TimelineCompactionCursor | null = null;

  if (limit > 0) {
    const candidates = database.read((sql) =>
      after
        ? sql.all<{ scope_id: number; seq_start: number; row: string }>(
            "SELECT r.scope_id, r.seq_start, r.row " +
              "FROM timeline_rows r " +
              "JOIN timeline_scopes s ON s.id = r.scope_id " +
              "JOIN agents a ON a.id = s.agent_id " +
              "WHERE a.archived_at IS NOT NULL " +
              "AND unixepoch(a.archived_at, 'subsec') <= unixepoch(?, 'subsec') " +
              "AND r.item_type = 'tool_call' " +
              "AND octet_length(r.row) > ? " +
              "AND (r.scope_id > ? OR (r.scope_id = ? AND r.seq_start > ?)) " +
              "ORDER BY r.scope_id ASC, r.seq_start ASC " +
              "LIMIT ?",
            cutoffIso,
            maxBytes,
            after.scopeId,
            after.scopeId,
            after.seqStart,
            limit,
          )
        : sql.all<{ scope_id: number; seq_start: number; row: string }>(
            "SELECT r.scope_id, r.seq_start, r.row " +
              "FROM timeline_rows r " +
              "JOIN timeline_scopes s ON s.id = r.scope_id " +
              "JOIN agents a ON a.id = s.agent_id " +
              "WHERE a.archived_at IS NOT NULL " +
              "AND unixepoch(a.archived_at, 'subsec') <= unixepoch(?, 'subsec') " +
              "AND r.item_type = 'tool_call' " +
              "AND octet_length(r.row) > ? " +
              "ORDER BY r.scope_id ASC, r.seq_start ASC " +
              "LIMIT ?",
            cutoffIso,
            maxBytes,
            limit,
          ),
    );
    scannedRows = candidates.length;
    const last = candidates.at(-1);
    if (last && candidates.length === limit) {
      nextCursor = { scopeId: last.scope_id, seqStart: last.seq_start };
    }
    const updates: Array<{ scopeId: number; seqStart: number; row: string; savedBytes: number }> =
      [];
    for (const candidate of candidates) {
      const compacted = compactArchivedToolCallRow(candidate.row, maxBytes);
      if (compacted === null) continue;
      const savedBytes =
        Buffer.byteLength(candidate.row, "utf8") - Buffer.byteLength(compacted, "utf8");
      if (savedBytes <= 0) continue;
      updates.push({
        scopeId: candidate.scope_id,
        seqStart: candidate.seq_start,
        row: compacted,
        savedBytes,
      });
    }
    if (updates.length > 0) {
      database.write((sql) => {
        for (const update of updates) {
          const result = sql.run(
            "UPDATE timeline_rows SET row = ? WHERE scope_id = ? AND seq_start = ?",
            update.row,
            update.scopeId,
            update.seqStart,
          );
          if (result.changes > 0) {
            compactedRows += 1;
            reclaimedBytes += update.savedBytes;
          }
        }
      });
    }
  }

  if (compactedRows > 0 && vacuumPages > 0) {
    database.incrementalVacuum?.(vacuumPages);
  }
  const checkpoint = database.checkpointWal?.() ?? null;
  return { scannedRows, compactedRows, reclaimedBytes, nextCursor, checkpoint };
}

interface VerifiedRoot {
  dir: string;
  real: string;
}

function resolveVerifiedDir(dir: string): VerifiedRoot | null {
  const resolved = path.resolve(dir);
  try {
    const stat = lstatSync(resolved);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    return { dir: resolved, real: realpathSync(resolved) };
  } catch {
    return null;
  }
}

function isContainedRealpath(parentReal: string, targetPath: string): boolean {
  try {
    const targetReal = realpathSync(targetPath);
    const prefix = parentReal.endsWith(path.sep) ? parentReal : `${parentReal}${path.sep}`;
    return targetReal.startsWith(prefix);
  } catch {
    return false;
  }
}

function tryDecodeUriComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function isVisualDelimiter(code: number): boolean {
  return (
    code <= 0x20 ||
    code === 0x2f ||
    code === 0x5c ||
    code === 0x22 ||
    code === 0x27 ||
    code === 0x28 ||
    code === 0x29 ||
    code === 0x3f ||
    code === 0x23
  );
}

function scanVisualReferences(text: string, visuals: Set<string>): void {
  for (const match of text.matchAll(VISUAL_EXT_RE)) {
    const extIndex = match.index;
    const ext = match[0];
    let start = extIndex;
    const floor = Math.max(0, extIndex - MAX_VISUAL_NAME_BACKTRACK);
    while (start > floor && !isVisualDelimiter(text.charCodeAt(start - 1))) {
      start -= 1;
    }
    if (start === extIndex) continue;
    const raw = text.slice(start, extIndex + ext.length);
    visuals.add(raw.toLowerCase());
    if (raw.includes("%")) {
      const decoded = tryDecodeUriComponent(raw);
      if (decoded !== null) visuals.add(decoded.toLowerCase());
    }
  }
}

function scanTextForReferences(text: string, refs: ActiveArtifactReferences): void {
  if (!text) return;
  for (const match of text.matchAll(PROVIDER_IMAGE_REF_RE)) {
    refs.providerImages.add(match[0].toLowerCase());
  }
  for (const match of text.matchAll(UPLOAD_DIR_REF_RE)) {
    refs.uploadDirs.add(match[0].toLowerCase());
  }
  for (const match of text.matchAll(SWARM_REF_RE)) {
    const runId = match[1];
    if (runId) refs.swarmRunIds.add(runId.toLowerCase());
  }
  scanVisualReferences(text, refs.visuals);
}

function decodeTimelineChunks(textJson: string): string {
  try {
    const parsed: unknown = JSON.parse(`[${textJson}]`);
    return Array.isArray(parsed) ? parsed.join("") : textJson;
  } catch {
    return textJson;
  }
}

interface SliceBudget {
  scannedRows: number;
  scannedBytes: number;
  maxRows: number;
  maxBytes: number;
  deadlineMs: number;
}

function budgetRemaining(slice: SliceBudget): boolean {
  if (slice.scannedRows === 0) return true;
  return (
    slice.scannedRows < slice.maxRows &&
    slice.scannedBytes < slice.maxBytes &&
    performance.now() < slice.deadlineMs
  );
}

function recordScannedText(slice: SliceBudget, refs: ActiveArtifactReferences, text: string): void {
  slice.scannedRows += 1;
  slice.scannedBytes += text.length;
  scanTextForReferences(text, refs);
}

function createInitialReferenceScanState(sql: ReadSql): ReferenceScanState {
  const baselineActiveAgents = new Set<string>();
  const baselineAgentUpdatedAt = new Map<string, string>();
  const baselineScopeNextSeq = new Map<number, number>();
  const baselineQueueNextSeq = new Map<string, number>();
  const initialAgentIds: string[] = [];
  const initialScopeIds: number[] = [];
  if (tableExists(sql, "agents")) {
    for (const row of sql.iterate<{ id: string; updated_at: string }>(
      "SELECT id, updated_at FROM agents WHERE archived_at IS NULL ORDER BY id ASC",
    )) {
      baselineActiveAgents.add(row.id);
      baselineAgentUpdatedAt.set(row.id, row.updated_at);
      initialAgentIds.push(row.id);
    }
    if (tableExists(sql, "timeline_scopes")) {
      for (const row of sql.iterate<{ id: number; next_seq: number }>(
        "SELECT s.id, s.next_seq FROM timeline_scopes s " +
          "JOIN agents a ON a.id = s.agent_id WHERE a.archived_at IS NULL ORDER BY s.id ASC",
      )) {
        baselineScopeNextSeq.set(row.id, row.next_seq);
        initialScopeIds.push(row.id);
      }
    }
  }
  if (tableExists(sql, "agent_message_queue_recipients")) {
    for (const row of sql.iterate<{ recipient_id: string; next_seq: number }>(
      "SELECT recipient_id, next_seq FROM agent_message_queue_recipients ORDER BY recipient_id ASC",
    )) {
      baselineQueueNextSeq.set(row.recipient_id, row.next_seq);
    }
  }
  return {
    stage: "agents",
    multiSlice: false,
    refs: {
      providerImages: new Set(),
      uploadDirs: new Set(),
      visuals: new Set(),
      swarmRunIds: new Set(),
    },
    baselineActiveAgents,
    baselineAgentUpdatedAt,
    baselineScopeNextSeq,
    baselineQueueNextSeq,
    initialAgentIds,
    initialAgentIndex: 0,
    initialScopeIds,
    initialRowScopeIndex: 0,
    lastRowSeqStart: -1,
    initialTextScopeIndex: 0,
    lastTextSeqStart: -1,
    lastQueueRecipientId: null,
    lastQueueSeq: -1,
    catchupPhase: "init",
    catchupAgentIds: [],
    catchupAgentIndex: 0,
    catchupScopes: [],
    catchupScopeIndex: 0,
    catchupRowSeqStart: -1,
    catchupTextSeqStart: -1,
    catchupQueueTargets: [],
    catchupQueueIndex: 0,
    catchupQueueSeq: -1,
  };
}

function pageLimitFor(slice: SliceBudget): number {
  if (slice.scannedRows === 0) return Math.min(REF_SQL_PAGE_SIZE, Math.max(1, slice.maxRows));
  return Math.min(REF_SQL_PAGE_SIZE, Math.max(1, slice.maxRows - slice.scannedRows));
}

function scanAgentsStage(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!tableExists(sql, "agents")) {
    state.stage = "timeline_rows";
    return true;
  }
  while (state.initialAgentIndex < state.initialAgentIds.length && budgetRemaining(slice)) {
    const id = state.initialAgentIds[state.initialAgentIndex];
    state.initialAgentIndex += 1;
    if (!id) continue;
    const row = sql.get<{ record_json: string }>("SELECT record_json FROM agents WHERE id = ?", id);
    if (row) recordScannedText(slice, state.refs, row.record_json);
  }
  if (state.initialAgentIndex < state.initialAgentIds.length) return false;
  state.stage = "timeline_rows";
  return true;
}

function scanTimelineRowsStage(
  sql: ReadSql,
  state: ReferenceScanState,
  slice: SliceBudget,
): boolean {
  if (!tableExists(sql, "timeline_rows")) {
    state.stage = "timeline_text";
    return true;
  }
  while (state.initialRowScopeIndex < state.initialScopeIds.length && budgetRemaining(slice)) {
    const scopeId = state.initialScopeIds.at(state.initialRowScopeIndex);
    if (scopeId === undefined) break;
    const pageLimit = pageLimitFor(slice);
    const rows = sql.all<{ seq_start: number; row: string }>(
      "SELECT seq_start, row FROM timeline_rows " +
        "WHERE scope_id = ? AND seq_start > ? ORDER BY seq_start ASC LIMIT ?",
      scopeId,
      state.lastRowSeqStart,
      pageLimit,
    );
    for (const row of rows) {
      recordScannedText(slice, state.refs, row.row);
      state.lastRowSeqStart = row.seq_start;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      state.initialRowScopeIndex += 1;
      state.lastRowSeqStart = -1;
    }
  }
  if (state.initialRowScopeIndex < state.initialScopeIds.length) return false;
  state.stage = "timeline_text";
  return true;
}

function scanTimelineTextStage(
  sql: ReadSql,
  state: ReferenceScanState,
  slice: SliceBudget,
): boolean {
  if (!tableExists(sql, "timeline_text")) {
    state.stage = "queue";
    return true;
  }
  while (state.initialTextScopeIndex < state.initialScopeIds.length && budgetRemaining(slice)) {
    const scopeId = state.initialScopeIds.at(state.initialTextScopeIndex);
    if (scopeId === undefined) break;
    const pageLimit = pageLimitFor(slice);
    const rows = sql.all<{ seq_start: number; text_json: string | null }>(
      "SELECT seq_start, group_concat(text_json, ',' ORDER BY seq) AS text_json " +
        "FROM timeline_text " +
        "WHERE scope_id = ? AND seq_start > ? " +
        "GROUP BY seq_start ORDER BY seq_start ASC LIMIT ?",
      scopeId,
      state.lastTextSeqStart,
      pageLimit,
    );
    for (const row of rows) {
      const joined = row.text_json ? decodeTimelineChunks(row.text_json) : "";
      recordScannedText(slice, state.refs, joined);
      state.lastTextSeqStart = row.seq_start;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      state.initialTextScopeIndex += 1;
      state.lastTextSeqStart = -1;
    }
  }
  if (state.initialTextScopeIndex < state.initialScopeIds.length) return false;
  state.stage = "queue";
  return true;
}

function scanQueueStage(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!tableExists(sql, "agent_message_queue_items")) {
    state.stage = "catchup";
    return true;
  }
  while (budgetRemaining(slice)) {
    const pageLimit = pageLimitFor(slice);
    const rows =
      state.lastQueueRecipientId === null
        ? sql.all<{
            recipient_id: string;
            seq: number;
            text_json: string;
            attachments_json: string;
          }>(
            "SELECT recipient_id, seq, text_json, attachments_json " +
              "FROM agent_message_queue_items ORDER BY recipient_id ASC, seq ASC LIMIT ?",
            pageLimit,
          )
        : sql.all<{
            recipient_id: string;
            seq: number;
            text_json: string;
            attachments_json: string;
          }>(
            "SELECT recipient_id, seq, text_json, attachments_json " +
              "FROM agent_message_queue_items " +
              "WHERE recipient_id > ? OR (recipient_id = ? AND seq > ?) " +
              "ORDER BY recipient_id ASC, seq ASC LIMIT ?",
            state.lastQueueRecipientId,
            state.lastQueueRecipientId,
            state.lastQueueSeq,
            pageLimit,
          );
    for (const row of rows) {
      recordScannedText(slice, state.refs, row.text_json);
      recordScannedText(slice, state.refs, row.attachments_json);
      state.lastQueueRecipientId = row.recipient_id;
      state.lastQueueSeq = row.seq;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      state.stage = "catchup";
      return true;
    }
  }
  return false;
}

function initCatchupState(sql: ReadSql, state: ReferenceScanState): void {
  const changedAgentIds: string[] = [];
  const changedScopes: CatchupScopeTarget[] = [];
  const changedQueueTargets: CatchupQueueTarget[] = [];
  const nextActiveAgents = new Set<string>();
  const nextUpdatedAt = new Map<string, string>();
  const nextScopeSeq = new Map<number, number>();
  const nextQueueSeq = new Map<string, number>();
  if (tableExists(sql, "agents")) {
    for (const row of sql.iterate<{ id: string; updated_at: string }>(
      "SELECT id, updated_at FROM agents WHERE archived_at IS NULL ORDER BY id ASC",
    )) {
      nextActiveAgents.add(row.id);
      nextUpdatedAt.set(row.id, row.updated_at);
      if (
        !state.baselineActiveAgents.has(row.id) ||
        state.baselineAgentUpdatedAt.get(row.id) !== row.updated_at
      ) {
        changedAgentIds.push(row.id);
      }
    }
    if (tableExists(sql, "timeline_scopes")) {
      for (const row of sql.iterate<{ id: number; agent_id: string; next_seq: number }>(
        "SELECT s.id, s.agent_id, s.next_seq FROM timeline_scopes s " +
          "JOIN agents a ON a.id = s.agent_id WHERE a.archived_at IS NULL ORDER BY s.id ASC",
      )) {
        nextScopeSeq.set(row.id, row.next_seq);
        const prevNextSeq = state.baselineScopeNextSeq.get(row.id);
        if (
          !state.baselineActiveAgents.has(row.agent_id) ||
          prevNextSeq === undefined ||
          row.next_seq < prevNextSeq
        ) {
          changedScopes.push({ scopeId: row.id, fromSeq: 0 });
        } else if (row.next_seq > prevNextSeq) {
          changedScopes.push({ scopeId: row.id, fromSeq: prevNextSeq });
        }
      }
    }
  }
  if (tableExists(sql, "agent_message_queue_recipients")) {
    for (const row of sql.iterate<{ recipient_id: string; next_seq: number }>(
      "SELECT recipient_id, next_seq FROM agent_message_queue_recipients ORDER BY recipient_id ASC",
    )) {
      nextQueueSeq.set(row.recipient_id, row.next_seq);
      const prevNextSeq = state.baselineQueueNextSeq.get(row.recipient_id);
      if (prevNextSeq === undefined || row.next_seq < prevNextSeq) {
        changedQueueTargets.push({ recipientId: row.recipient_id, fromSeq: 0 });
      } else if (row.next_seq > prevNextSeq) {
        changedQueueTargets.push({ recipientId: row.recipient_id, fromSeq: prevNextSeq });
      }
    }
  }
  state.baselineActiveAgents = nextActiveAgents;
  state.baselineAgentUpdatedAt = nextUpdatedAt;
  state.baselineScopeNextSeq = nextScopeSeq;
  state.baselineQueueNextSeq = nextQueueSeq;
  state.catchupAgentIds = changedAgentIds;
  state.catchupAgentIndex = 0;
  state.catchupScopes = changedScopes;
  state.catchupScopeIndex = 0;
  state.catchupRowSeqStart = -1;
  state.catchupTextSeqStart = -1;
  state.catchupQueueTargets = changedQueueTargets;
  state.catchupQueueIndex = 0;
  state.catchupQueueSeq = -1;
  state.catchupPhase = "agents";
}

function runCatchupAgents(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  while (state.catchupAgentIndex < state.catchupAgentIds.length && budgetRemaining(slice)) {
    const id = state.catchupAgentIds[state.catchupAgentIndex];
    state.catchupAgentIndex += 1;
    if (!id) continue;
    const row = sql.get<{ record_json: string }>("SELECT record_json FROM agents WHERE id = ?", id);
    if (row) recordScannedText(slice, state.refs, row.record_json);
  }
  if (state.catchupAgentIndex < state.catchupAgentIds.length) return false;
  state.catchupPhase = "rows";
  state.catchupScopeIndex = 0;
  state.catchupRowSeqStart = -1;
  return true;
}

function runCatchupRows(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!tableExists(sql, "timeline_rows")) {
    state.catchupPhase = "text";
    state.catchupScopeIndex = 0;
    state.catchupTextSeqStart = -1;
    return true;
  }
  while (state.catchupScopeIndex < state.catchupScopes.length && budgetRemaining(slice)) {
    const target = state.catchupScopes.at(state.catchupScopeIndex);
    if (!target) break;
    const pageLimit = pageLimitFor(slice);
    const rows = sql.all<{ seq_start: number; row: string }>(
      "SELECT seq_start, row FROM timeline_rows " +
        "WHERE scope_id = ? AND seq_end >= ? AND seq_start > ? ORDER BY seq_start ASC LIMIT ?",
      target.scopeId,
      target.fromSeq,
      state.catchupRowSeqStart,
      pageLimit,
    );
    for (const row of rows) {
      recordScannedText(slice, state.refs, row.row);
      state.catchupRowSeqStart = row.seq_start;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      state.catchupScopeIndex += 1;
      state.catchupRowSeqStart = -1;
    }
  }
  if (state.catchupScopeIndex < state.catchupScopes.length) return false;
  state.catchupPhase = "text";
  state.catchupScopeIndex = 0;
  state.catchupTextSeqStart = -1;
  return true;
}

function runCatchupText(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!tableExists(sql, "timeline_text")) {
    state.catchupPhase = "queue";
    state.catchupQueueIndex = 0;
    state.catchupQueueSeq = -1;
    return true;
  }
  while (state.catchupScopeIndex < state.catchupScopes.length && budgetRemaining(slice)) {
    const target = state.catchupScopes.at(state.catchupScopeIndex);
    if (!target) break;
    const pageLimit = pageLimitFor(slice);
    const rows = sql.all<{ seq_start: number; text_json: string | null }>(
      "SELECT t.seq_start, group_concat(t.text_json, ',' ORDER BY t.seq) AS text_json " +
        "FROM timeline_text t " +
        "WHERE t.scope_id = ? AND t.seq_start > ? " +
        "AND EXISTS (SELECT 1 FROM timeline_text t2 WHERE t2.scope_id = t.scope_id AND t2.seq_start = t.seq_start AND t2.seq >= ?) " +
        "GROUP BY t.seq_start ORDER BY t.seq_start ASC LIMIT ?",
      target.scopeId,
      state.catchupTextSeqStart,
      target.fromSeq,
      pageLimit,
    );
    for (const row of rows) {
      const joined = row.text_json ? decodeTimelineChunks(row.text_json) : "";
      recordScannedText(slice, state.refs, joined);
      state.catchupTextSeqStart = row.seq_start;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      state.catchupScopeIndex += 1;
      state.catchupTextSeqStart = -1;
    }
  }
  if (state.catchupScopeIndex < state.catchupScopes.length) return false;
  state.catchupPhase = "queue";
  state.catchupQueueIndex = 0;
  state.catchupQueueSeq = -1;
  return true;
}

function runCatchupQueue(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!tableExists(sql, "agent_message_queue_items")) return true;
  while (state.catchupQueueIndex < state.catchupQueueTargets.length && budgetRemaining(slice)) {
    const target = state.catchupQueueTargets.at(state.catchupQueueIndex);
    if (!target) break;
    const pageLimit = pageLimitFor(slice);
    const rows = sql.all<{ seq: number; text_json: string; attachments_json: string }>(
      "SELECT seq, text_json, attachments_json " +
        "FROM agent_message_queue_items " +
        "WHERE recipient_id = ? AND seq >= ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      target.recipientId,
      target.fromSeq,
      state.catchupQueueSeq,
      pageLimit,
    );
    for (const row of rows) {
      recordScannedText(slice, state.refs, row.text_json);
      recordScannedText(slice, state.refs, row.attachments_json);
      state.catchupQueueSeq = row.seq;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      state.catchupQueueIndex += 1;
      state.catchupQueueSeq = -1;
    }
  }
  return state.catchupQueueIndex >= state.catchupQueueTargets.length;
}

function hasNewCatchupActivity(sql: ReadSql, state: ReferenceScanState): boolean {
  if (tableExists(sql, "agents")) {
    for (const row of sql.iterate<{ id: string; updated_at: string }>(
      "SELECT id, updated_at FROM agents WHERE archived_at IS NULL",
    )) {
      if (
        !state.baselineActiveAgents.has(row.id) ||
        state.baselineAgentUpdatedAt.get(row.id) !== row.updated_at
      ) {
        return true;
      }
    }
    if (tableExists(sql, "timeline_scopes")) {
      for (const row of sql.iterate<{ id: number; agent_id: string; next_seq: number }>(
        "SELECT s.id, s.agent_id, s.next_seq FROM timeline_scopes s " +
          "JOIN agents a ON a.id = s.agent_id WHERE a.archived_at IS NULL",
      )) {
        const prevNextSeq = state.baselineScopeNextSeq.get(row.id);
        if (
          !state.baselineActiveAgents.has(row.agent_id) ||
          prevNextSeq === undefined ||
          row.next_seq !== prevNextSeq
        ) {
          return true;
        }
      }
    }
  }
  if (tableExists(sql, "agent_message_queue_recipients")) {
    for (const row of sql.iterate<{ recipient_id: string; next_seq: number }>(
      "SELECT recipient_id, next_seq FROM agent_message_queue_recipients",
    )) {
      const prevNextSeq = state.baselineQueueNextSeq.get(row.recipient_id);
      if (prevNextSeq === undefined || row.next_seq !== prevNextSeq) {
        return true;
      }
    }
  }
  return false;
}

function scanCatchupStage(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!state.multiSlice) return true;
  if (state.catchupPhase === "init") initCatchupState(sql, state);
  if (state.catchupPhase === "agents" && !runCatchupAgents(sql, state, slice)) return false;
  if (state.catchupPhase === "rows" && !runCatchupRows(sql, state, slice)) return false;
  if (state.catchupPhase === "text" && !runCatchupText(sql, state, slice)) return false;
  if (state.catchupPhase === "queue" && !runCatchupQueue(sql, state, slice)) return false;
  if (hasNewCatchupActivity(sql, state)) {
    state.catchupPhase = "init";
    return false;
  }
  return true;
}

export interface ActiveReferenceScanResult {
  complete: boolean;
  scannedRows: number;
  scannedBytes: number;
  refs: ActiveArtifactReferences;
  state: ReferenceScanState | null;
}

export function collectActiveArtifactReferences(
  database: DaemonDatabase,
  budget?: ReferenceScanBudget,
  priorState?: ReferenceScanState | null,
): ActiveReferenceScanResult {
  const slice: SliceBudget = {
    scannedRows: 0,
    scannedBytes: 0,
    maxRows: Math.max(1, Math.floor(budget?.maxRows ?? DEFAULT_REFERENCE_MAX_ROWS)),
    maxBytes: Math.max(1, Math.floor(budget?.maxBytes ?? DEFAULT_REFERENCE_MAX_BYTES)),
    deadlineMs:
      performance.now() + Math.max(0, budget?.maxDurationMs ?? DEFAULT_REFERENCE_MAX_DURATION_MS),
  };

  const result = database.read((sql): { complete: boolean; state: ReferenceScanState } => {
    const state = priorState ?? createInitialReferenceScanState(sql);
    if (state.stage === "agents" && !scanAgentsStage(sql, state, slice)) {
      state.multiSlice = true;
      return { complete: false, state };
    }
    if (state.stage === "timeline_rows" && !scanTimelineRowsStage(sql, state, slice)) {
      state.multiSlice = true;
      return { complete: false, state };
    }
    if (state.stage === "timeline_text" && !scanTimelineTextStage(sql, state, slice)) {
      state.multiSlice = true;
      return { complete: false, state };
    }
    if (state.stage === "queue" && !scanQueueStage(sql, state, slice)) {
      state.multiSlice = true;
      return { complete: false, state };
    }
    if (state.stage === "catchup" && !scanCatchupStage(sql, state, slice)) {
      state.multiSlice = true;
      return { complete: false, state };
    }
    return { complete: true, state };
  });

  return {
    complete: result.complete,
    scannedRows: slice.scannedRows,
    scannedBytes: slice.scannedBytes,
    refs: result.state.refs,
    state: result.complete ? null : result.state,
  };
}

function inspectUploadDirectory(targetPath: string, cutoffMs: number): number | null {
  try {
    const stat = lstatSync(targetPath);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    let latestMtime = stat.mtimeMs;
    for (const child of readdirSync(targetPath)) {
      const childStat = lstatSync(path.join(targetPath, child));
      if (childStat.isSymbolicLink()) return null;
      if (childStat.mtimeMs > latestMtime) latestMtime = childStat.mtimeMs;
    }
    return latestMtime < cutoffMs ? latestMtime : null;
  } catch {
    return null;
  }
}

function inspectRegularExpiredFile(targetPath: string, cutoffMs: number): boolean {
  try {
    const stat = lstatSync(targetPath);
    return stat.isFile() && !stat.isSymbolicLink() && stat.mtimeMs < cutoffMs;
  } catch {
    return false;
  }
}

type ArtifactRootKind = "provider_image" | "upload" | "visual";

function isEntryReferenced(
  refs: ActiveArtifactReferences,
  kind: ArtifactRootKind,
  key: string,
): boolean {
  if (kind === "provider_image") return refs.providerImages.has(key);
  if (kind === "upload") return refs.uploadDirs.has(key);
  return refs.visuals.has(key);
}

function removeVerifiedArtifact(
  kind: ArtifactRootKind,
  parentReal: string,
  targetPath: string,
): boolean {
  if (!isContainedRealpath(parentReal, targetPath)) return false;
  try {
    const stat = lstatSync(targetPath);
    if (stat.isSymbolicLink()) return false;
    if (kind === "upload") {
      if (!stat.isDirectory()) return false;
      rmSync(targetPath, { recursive: true, force: true });
      return true;
    }
    if (!stat.isFile()) return false;
    rmSync(targetPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

function closeArtifactDirCursor(cursor: ArtifactDirCursor | null): void {
  if (!cursor) return;
  try {
    cursor.dir.closeSync();
  } catch {
    return;
  }
}

function closeArtifactDirCursors(cursors: ArtifactDirCursors): void {
  closeArtifactDirCursor(cursors.providerImages);
  cursors.providerImages = null;
  closeArtifactDirCursor(cursors.uploads);
  cursors.uploads = null;
  closeArtifactDirCursor(cursors.visuals);
  cursors.visuals = null;
}

interface RootPruneContext {
  kind: ArtifactRootKind;
  rootDir: string;
  pattern: RegExp;
  cursor: ArtifactDirCursor | null;
  cutoffMs: number;
  dirScanLimit: number;
  remainingRemovals: number;
  getActiveRefs: () => ActiveReferenceScanResult;
  openDir: (dirPath: string) => ArtifactDirHandle;
}

interface RootPruneOutcome {
  removed: number;
  nextCursor: ArtifactDirCursor | null;
  deferred: boolean;
}

function pruneArtifactRoot(ctx: RootPruneContext): RootPruneOutcome {
  const root = resolveVerifiedDir(ctx.rootDir);
  if (!root) {
    closeArtifactDirCursor(ctx.cursor);
    return { removed: 0, nextCursor: null, deferred: false };
  }
  if (ctx.dirScanLimit <= 0 || ctx.remainingRemovals <= 0) {
    return { removed: 0, nextCursor: ctx.cursor, deferred: false };
  }

  let cursor = ctx.cursor;
  if (cursor && (cursor.rootDir !== root.dir || cursor.rootReal !== root.real)) {
    closeArtifactDirCursor(cursor);
    cursor = null;
  }
  if (!cursor) {
    try {
      cursor = {
        rootDir: root.dir,
        rootReal: root.real,
        dir: ctx.openDir(root.dir),
        pendingName: null,
      };
    } catch {
      return { removed: 0, nextCursor: null, deferred: false };
    }
  }

  let scanned = 0;
  let removed = 0;

  while (scanned < ctx.dirScanLimit && removed < ctx.remainingRemovals) {
    let name: string;
    if (cursor.pendingName !== null) {
      name = cursor.pendingName;
      cursor.pendingName = null;
    } else {
      let dirent: { name: string } | null;
      try {
        dirent = cursor.dir.readSync();
      } catch {
        closeArtifactDirCursor(cursor);
        return { removed, nextCursor: null, deferred: false };
      }
      if (dirent === null) {
        closeArtifactDirCursor(cursor);
        return { removed, nextCursor: null, deferred: false };
      }
      name = dirent.name;
    }

    scanned += 1;
    if (!ctx.pattern.test(name)) continue;

    const targetPath = path.join(root.dir, name);
    const expired =
      ctx.kind === "upload"
        ? inspectUploadDirectory(targetPath, ctx.cutoffMs) !== null
        : inspectRegularExpiredFile(targetPath, ctx.cutoffMs);
    if (!expired) continue;

    const scan = ctx.getActiveRefs();
    if (!scan.complete) {
      cursor.pendingName = name;
      return { removed, nextCursor: cursor, deferred: true };
    }
    if (isEntryReferenced(scan.refs, ctx.kind, name.toLowerCase())) continue;
    if (removeVerifiedArtifact(ctx.kind, root.real, targetPath)) {
      removed += 1;
    }
  }

  return {
    removed,
    nextCursor: cursor,
    deferred: false,
  };
}

export function pruneUnreferencedArtifacts(input: {
  database: DaemonDatabase;
  renHome: string;
  visualsDir?: string;
  nowMs?: number;
  ttlMs?: number;
  limit?: number;
  dirScanLimit?: number;
  referenceBudget?: ReferenceScanBudget;
  activeRefs?: ActiveReferenceScanResult;
  getActiveRefs?: () => ActiveReferenceScanResult;
  dirCursors?: ArtifactDirCursors;
  rootOffset?: number;
  openDir?: (dirPath: string) => ArtifactDirHandle;
}): ArtifactPruneResult {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_ARTIFACT_RETENTION_MS;
  const limit = Math.max(0, Math.floor(input.limit ?? DEFAULT_ARTIFACT_FILE_LIMIT));
  const dirScanLimit = Math.max(
    0,
    Math.floor(input.dirScanLimit ?? DEFAULT_ARTIFACT_DIR_SCAN_LIMIT),
  );
  const cutoffMs = nowMs - ttlMs;
  if (limit === 0 || dirScanLimit === 0) {
    return { removedProviderImages: 0, removedUploads: 0, removedVisuals: 0, deferred: false };
  }

  const ownCursors = !input.dirCursors;
  const cursors: ArtifactDirCursors = input.dirCursors ?? {
    providerImages: null,
    uploads: null,
    visuals: null,
  };
  const openDir = input.openDir ?? ((dirPath: string) => opendirSync(dirPath));
  let localScan: ActiveReferenceScanResult | null = input.activeRefs ?? null;
  const getActiveRefs = (): ActiveReferenceScanResult => {
    if (input.getActiveRefs) return input.getActiveRefs();
    localScan ??= collectActiveArtifactReferences(input.database, input.referenceBudget);
    return localScan;
  };

  const roots: Array<{
    kind: ArtifactRootKind;
    cursorKey: keyof ArtifactDirCursors;
    rootDir: string;
    pattern: RegExp;
  }> = [
    {
      kind: "provider_image",
      cursorKey: "providerImages",
      rootDir: providerImagesRoot(input.renHome),
      pattern: PROVIDER_IMAGE_FILE_RE,
    },
    {
      kind: "upload",
      cursorKey: "uploads",
      rootDir: uploadsRoot(input.renHome),
      pattern: UPLOAD_DIR_RE,
    },
    ...(input.visualsDir
      ? [
          {
            kind: "visual" as const,
            cursorKey: "visuals" as const,
            rootDir: input.visualsDir,
            pattern: VISUAL_FILE_RE,
          },
        ]
      : []),
  ];

  const offset = roots.length > 0 ? Math.abs(Math.floor(input.rootOffset ?? 0)) % roots.length : 0;
  const orderedRoots = [...roots.slice(offset), ...roots.slice(0, offset)];
  let removedProviderImages = 0;
  let removedUploads = 0;
  let removedVisuals = 0;
  let removedTotal = 0;
  let deferred = false;

  try {
    for (const descriptor of orderedRoots) {
      const remaining = limit - removedTotal;
      if (remaining <= 0) break;
      const outcome = pruneArtifactRoot({
        kind: descriptor.kind,
        rootDir: descriptor.rootDir,
        pattern: descriptor.pattern,
        cursor: cursors[descriptor.cursorKey],
        cutoffMs,
        dirScanLimit,
        remainingRemovals: remaining,
        getActiveRefs,
        openDir,
      });
      cursors[descriptor.cursorKey] = outcome.nextCursor;
      removedTotal += outcome.removed;
      if (descriptor.kind === "provider_image") removedProviderImages += outcome.removed;
      else if (descriptor.kind === "upload") removedUploads += outcome.removed;
      else removedVisuals += outcome.removed;
      if (outcome.deferred) {
        deferred = true;
        break;
      }
    }
  } finally {
    if (ownCursors) closeArtifactDirCursors(cursors);
  }

  return { removedProviderImages, removedUploads, removedVisuals, deferred };
}

function createArchivedOriginChecker(
  database: DaemonDatabase,
  cutoffIso: string,
): (originAgentId: string) => boolean {
  const cache = new Map<string, boolean>();
  const hasAgents = database.read((sql) => tableExists(sql, "agents"));
  if (!hasAgents) return () => false;
  return (originAgentId: string) => {
    const cached = cache.get(originAgentId);
    if (cached !== undefined) return cached;
    const archived = database.read(
      (sql) =>
        sql.get(
          "SELECT 1 FROM agents " +
            "WHERE id = ? AND archived_at IS NOT NULL " +
            "AND unixepoch(archived_at, 'subsec') <= unixepoch(?, 'subsec') LIMIT 1",
          originAgentId,
          cutoffIso,
        ) !== undefined,
    );
    cache.set(originAgentId, archived);
    return archived;
  };
}

function createActiveAgentChecker(database: DaemonDatabase): (agentId: string) => boolean {
  const cache = new Map<string, boolean>();
  const hasAgents = database.read((sql) => tableExists(sql, "agents"));
  if (!hasAgents) return () => true;
  return (agentId: string) => {
    const cached = cache.get(agentId);
    if (cached !== undefined) return cached;
    const active = database.read(
      (sql) =>
        sql.get("SELECT 1 FROM agents WHERE id = ? AND archived_at IS NULL LIMIT 1", agentId) !==
        undefined,
    );
    cache.set(agentId, active);
    return active;
  };
}

function runSwarmGcStep(
  options: StateGcOptions,
  nowMs: number,
  getActiveRefs: () => ActiveReferenceScanResult,
  cursorState?: StateGcCursorState,
): SwarmPruneResult | null {
  if (!options.pruneSwarms) return null;
  try {
    const refScan = getActiveRefs();
    if (!refScan.complete) {
      return options.pruneSwarms(() => false, { limit: 0, scanLimit: 0 });
    }
    const swarmCutoffIso = new Date(
      nowMs - (options.swarmRetentionMs ?? DEFAULT_SWARM_RETENTION_MS),
    ).toISOString();
    const isArchived = createArchivedOriginChecker(options.database, swarmCutoffIso);
    const isActiveAgent = createActiveAgentChecker(options.database);
    const swarms = options.pruneSwarms(
      (run) =>
        isArchived(run.origin) &&
        !refScan.refs.swarmRunIds.has(run.id.toLowerCase()) &&
        run.peerAgentIds.every((peerId) => !isActiveAgent(peerId)),
      {
        limit: options.swarmRunLimit ?? DEFAULT_SWARM_RUN_LIMIT,
        scanLimit: options.swarmScanLimit ?? DEFAULT_SWARM_SCAN_LIMIT,
        afterRowId: cursorState?.swarmAfterRowId ?? 0,
      },
    );
    if (cursorState && swarms) {
      cursorState.swarmAfterRowId = swarms.done ? 0 : swarms.nextAfterRowId;
    }
    return swarms;
  } catch (error) {
    options.logger.warn({ err: error }, "State GC failed to prune archived swarm artifacts");
    return null;
  }
}

function runWorkflowGcStep(
  options: StateGcOptions,
  nowMs: number,
  cursorState?: StateGcCursorState,
): WorkflowHistoryPruneResult | null {
  if (!options.pruneWorkflows) return null;
  try {
    const workflowCutoffIso = new Date(
      nowMs - (options.workflowRetentionMs ?? DEFAULT_WORKFLOW_HISTORY_RETENTION_MS),
    ).toISOString();
    const workflows = options.pruneWorkflows(
      createArchivedOriginChecker(options.database, workflowCutoffIso),
      {
        limit: options.workflowRunLimit ?? DEFAULT_WORKFLOW_RUN_LIMIT,
        scanLimit: options.workflowScanLimit ?? DEFAULT_WORKFLOW_SCAN_LIMIT,
        afterRowId: cursorState?.workflowAfterRowId ?? 0,
      },
    );
    if (cursorState && workflows) {
      cursorState.workflowAfterRowId = workflows.done ? 0 : workflows.nextAfterRowId;
    }
    return workflows;
  } catch (error) {
    options.logger.warn({ err: error }, "State GC failed to prune archived workflow history");
    return null;
  }
}

function runTimelineGcStep(
  options: StateGcOptions,
  nowMs: number,
  cursorState?: StateGcCursorState,
): TimelineCompactionResult {
  try {
    const timeline = pruneArchivedTimelineToolCalls(options.database, {
      nowMs,
      ...(options.timelineRetentionMs !== undefined
        ? { retentionMs: options.timelineRetentionMs }
        : {}),
      ...(options.timelineToolCallMaxBytes !== undefined
        ? { maxBytes: options.timelineToolCallMaxBytes }
        : {}),
      ...(options.timelineBatchLimit !== undefined ? { limit: options.timelineBatchLimit } : {}),
      ...(options.vacuumPages !== undefined ? { vacuumPages: options.vacuumPages } : {}),
      ...(cursorState ? { after: cursorState.timelineCursor } : {}),
    });
    if (cursorState) cursorState.timelineCursor = timeline.nextCursor;
    return timeline;
  } catch (error) {
    options.logger.warn({ err: error }, "State GC failed to compact archived timeline rows");
    return {
      scannedRows: 0,
      compactedRows: 0,
      reclaimedBytes: 0,
      nextCursor: null,
      checkpoint: null,
    };
  }
}

function runArtifactGcStep(
  options: StateGcOptions,
  nowMs: number,
  getActiveRefs: () => ActiveReferenceScanResult,
  cursorState?: StateGcCursorState,
): ArtifactPruneResult {
  try {
    const result = pruneUnreferencedArtifacts({
      database: options.database,
      renHome: options.renHome,
      ...(options.visualsDir !== undefined ? { visualsDir: options.visualsDir } : {}),
      nowMs,
      ...(options.artifactRetentionMs !== undefined ? { ttlMs: options.artifactRetentionMs } : {}),
      ...(options.artifactFileLimit !== undefined ? { limit: options.artifactFileLimit } : {}),
      ...(options.artifactDirScanLimit !== undefined
        ? { dirScanLimit: options.artifactDirScanLimit }
        : {}),
      ...(options.referenceBudget !== undefined
        ? { referenceBudget: options.referenceBudget }
        : {}),
      getActiveRefs,
      ...(options.openDir !== undefined ? { openDir: options.openDir } : {}),
      ...(cursorState
        ? {
            dirCursors: cursorState.artifactDirs,
            rootOffset: cursorState.artifactRootOffset,
          }
        : {}),
    });
    if (cursorState && !result.deferred) {
      cursorState.artifactRootOffset = (cursorState.artifactRootOffset + 1) % 3;
    }
    return result;
  } catch (error) {
    options.logger.warn({ err: error }, "State GC failed to prune unreferenced artifacts");
    return {
      removedProviderImages: 0,
      removedUploads: 0,
      removedVisuals: 0,
      deferred: false,
    };
  }
}

function createStateGcCursorState(): StateGcCursorState {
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

export function runStateGcPass(
  options: StateGcOptions,
  cursorState?: StateGcCursorState,
): StateGcPassResult {
  const nowMs = options.now?.() ?? Date.now();
  let handoffsRemoved = 0;
  if (options.handoffsDir) {
    try {
      handoffsRemoved = pruneExpiredHandoffBundles(options.handoffsDir, { nowMs });
    } catch (error) {
      options.logger.warn({ err: error }, "State GC failed to prune expired handoff bundles");
    }
  }

  const timeline = runTimelineGcStep(options, nowMs, cursorState);
  const refState: { value: ActiveReferenceScanResult | null } = { value: null };
  const getActiveRefs = (): ActiveReferenceScanResult => {
    if (!refState.value) {
      const scan = collectActiveArtifactReferences(
        options.database,
        options.referenceBudget,
        cursorState?.referenceScan ?? null,
      );
      refState.value = scan;
      if (cursorState) cursorState.referenceScan = scan.state;
    }
    return refState.value;
  };
  const swarms = runSwarmGcStep(options, nowMs, getActiveRefs, cursorState);
  const workflows = runWorkflowGcStep(options, nowMs, cursorState);
  const artifacts = runArtifactGcStep(options, nowMs, getActiveRefs, cursorState);

  const referenceScanComplete = refState.value ? refState.value.complete : !artifacts.deferred;
  if (!referenceScanComplete) {
    options.logger.debug(
      "State GC deferred reference-dependent deletions after reaching reference scan budget",
    );
  }

  const totalReclaimed =
    handoffsRemoved +
    timeline.compactedRows +
    (swarms?.prunedRuns ?? 0) +
    (workflows?.removedHistoryRows ?? 0) +
    artifacts.removedProviderImages +
    artifacts.removedUploads +
    artifacts.removedVisuals;
  if (totalReclaimed > 0) {
    options.logger.info(
      {
        handoffsRemoved,
        timelineCompactedRows: timeline.compactedRows,
        timelineReclaimedBytes: timeline.reclaimedBytes,
        swarmPrunedRuns: swarms?.prunedRuns ?? 0,
        workflowPrunedRuns: workflows?.prunedRuns ?? 0,
        workflowRemovedHistoryRows: workflows?.removedHistoryRows ?? 0,
        removedProviderImages: artifacts.removedProviderImages,
        removedUploads: artifacts.removedUploads,
        removedVisuals: artifacts.removedVisuals,
      },
      "State retention GC reclaimed aged archived state",
    );
  }
  return { handoffsRemoved, timeline, swarms, workflows, artifacts, referenceScanComplete };
}

export function createStateGc(options: StateGcOptions) {
  let stopped = false;
  let cancelInitial: (() => void) | null = null;
  let cancelSchedule: (() => void) | null = null;
  const cursorState = createStateGcCursorState();
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_STATE_GC_INITIAL_DELAY_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_STATE_GC_INTERVAL_MS;
  const scheduleInitial =
    options.scheduleInitial ??
    ((tick, ms) => {
      const timer = setTimeout(tick, ms);
      timer.unref();
      return () => clearTimeout(timer);
    });
  const schedule =
    options.schedule ??
    ((tick, ms) => {
      const timer = setInterval(tick, ms);
      timer.unref();
      return () => clearInterval(timer);
    });

  const runNow = (): StateGcPassResult | null => {
    if (stopped) return null;
    return runStateGcPass(options, cursorState);
  };

  return {
    runNow,
    start() {
      if (stopped || cancelInitial || cancelSchedule) return;
      cancelInitial = scheduleInitial(() => {
        cancelInitial = null;
        runNow();
      }, initialDelayMs);
      cancelSchedule = schedule(() => {
        runNow();
      }, intervalMs);
    },
    stop() {
      stopped = true;
      cancelInitial?.();
      cancelInitial = null;
      cancelSchedule?.();
      cancelSchedule = null;
      closeArtifactDirCursors(cursorState.artifactDirs);
    },
  };
}
