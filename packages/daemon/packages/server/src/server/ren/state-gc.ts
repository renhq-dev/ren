import { createHash } from "node:crypto";
import { lstatSync, opendirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import type { Logger } from "pino";
import { isRecord } from "@ren/protocol/ren/records";
import { PROVIDER_IMAGE_FILE_NAME, providerImagesRoot, uploadsRoot } from "../attachment-files.js";
import type { DaemonDatabase, ReadSql, WalCheckpointResult } from "../database/index.js";
import { pruneExpiredHandoffBundles } from "./context-handoff/bundle-files.js";
import { renStateDir } from "./state-dir.js";
import type { SwarmPruneCandidate, SwarmPruneOptions, SwarmPruneResult } from "./swarm/store.js";
import type {
  ArchivedOriginLookup,
  WorkflowHistoryPruneResult,
  WorkflowPruneOptions,
  WorkflowStore,
} from "./workflows/store.js";

const DAY_MS = 24 * 60 * 60 * 1_000;

const DEFAULT_TIMELINE_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_TIMELINE_TOOL_CALL_MAX_BYTES = 4 * 1024;
const DEFAULT_SWARM_RETENTION_MS = 3 * DAY_MS;
const DEFAULT_WORKFLOW_HISTORY_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_ARTIFACT_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_STATE_GC_INITIAL_DELAY_MS = 2_000;
const DEFAULT_STATE_GC_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const DEFAULT_TIMELINE_BATCH_LIMIT = 500;
const DEFAULT_TIMELINE_SCAN_LIMIT = 500;
const TIMELINE_SCAN_PAGE_SIZE = 64;
const STATE_GC_META_TABLE = "ren_state_gc_meta";
const TIMELINE_CURSOR_META_KEY = "timeline_cursor";
const DEFAULT_SWARM_RUN_LIMIT = 100;
const DEFAULT_SWARM_SCAN_LIMIT = 400;
const DEFAULT_SWARM_ENTRY_LIMIT = 500;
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
const LOCAL_MEDIA_PREFIX_RE = /\/local-(?:image|video|visual)\?/gi;
const FILE_HREF_PREFIX_RE = /(?:file:\/\/(?:localhost)?(?=\/)|sandbox:(?=\/(?!\/)))/gi;
const SANDBOX_LINE_SUFFIX_RE = /:(\d+)(?:-(\d+)|:\d+)?$/;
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

interface CoveredScopeSnapshot {
  epoch: string;
  nextSeq: number;
}

interface ActiveScopeScan {
  scopeId: number;
  epoch: string;
  nextSeq: number;
  fromSeq: number;
  subPhase: "rows" | "text";
  seqStart: number;
}

export interface ReferenceScanState {
  stage: "workflows" | "agents" | "queue" | "catchup";
  lastWorkflowRowId: number;
  multiSlice: boolean;
  dirtyTrackerInstalled: boolean;
  startDataVersion: number;
  refs: ActiveArtifactReferences;
  coveredAgents: Map<string, string>;
  coveredScopes: Map<number, CoveredScopeSnapshot>;
  coveredQueueMaxSeq: Map<string, number>;
  lastAgentId: string | null;
  currentAgentId: string | null;
  currentAgentScopePhase: "root" | "children";
  lastChildSubagentId: string | null;
  activeScope: ActiveScopeScan | null;
  lastQueueRecipientId: string | null;
  lastQueueSeq: number;
  lastDirtySeq: number;
  catchupAgentId: string | null;
  catchupAgentScopePhase: "root" | "children";
  catchupChildSubagentId: string | null;
  catchupActiveScope: ActiveScopeScan | null;
  catchupQueueRecipientId: string | null;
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
    options?: SwarmPruneOptions,
  ) => SwarmPruneResult | null;
  workflowFiles?: WorkflowStore["fileReferences"];
  pruneWorkflows?: (
    findArchivedOrigins: ArchivedOriginLookup,
    options?: WorkflowPruneOptions,
  ) => WorkflowHistoryPruneResult | null;
  logger: Pick<Logger, "debug" | "info" | "warn">;
  now?: () => number;
  initialDelayMs?: number;
  intervalMs?: number;
  timelineRetentionMs?: number;
  timelineToolCallMaxBytes?: number;
  timelineBatchLimit?: number;
  timelineScanLimit?: number;
  vacuumPages?: number;
  swarmRetentionMs?: number;
  swarmRunLimit?: number;
  swarmScanLimit?: number;
  swarmEntryLimit?: number;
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
  const missing: string[] = [];
  let current = resolved;
  while (true) {
    try {
      const real = realpathSync(current);
      return missing.length === 0 ? real : path.join(real, ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export function daemonOwnsStateDir(renHome: string, stateDir: string): boolean {
  return canonicalizePath(renHome) === canonicalizePath(path.join(stateDir, "daemon"));
}

export function resolveVisualsDirForHome(renHome: string, stateDir = renStateDir()): string {
  if (daemonOwnsStateDir(renHome, stateDir)) {
    return path.join(stateDir, "visuals", "primary");
  }
  const homeHash = createHash("sha256")
    .update(canonicalizePath(renHome))
    .digest("hex")
    .slice(0, 16);
  return path.join(stateDir, "visuals", "homes", homeHash);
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
    scanLimit?: number;
    vacuumPages?: number;
    after?: TimelineCompactionCursor | null;
  },
): TimelineCompactionResult {
  const nowMs = options?.nowMs ?? Date.now();
  const retentionMs = options?.retentionMs ?? DEFAULT_TIMELINE_RETENTION_MS;
  const maxBytes = options?.maxBytes ?? DEFAULT_TIMELINE_TOOL_CALL_MAX_BYTES;
  const limit = Math.max(0, Math.floor(options?.limit ?? DEFAULT_TIMELINE_BATCH_LIMIT));
  const scanLimit = Math.max(
    0,
    Math.floor(options?.scanLimit ?? Math.max(limit * 4, DEFAULT_TIMELINE_SCAN_LIMIT)),
  );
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

  if (limit > 0 && scanLimit > 0) {
    const candidates: Array<{ scope_id: number; seq_start: number; row: string }> = [];
    const scan: {
      remainingBudget: number;
      stoppedEarly: boolean;
      lastCursor: TimelineCompactionCursor | null;
    } = {
      remainingBudget: scanLimit,
      stoppedEarly: false,
      lastCursor: null,
    };

    database.read((sql) => {
      const archivedCache = new Map<string, boolean>();
      const isAgentEligible = (agentId: string): boolean => {
        const cached = archivedCache.get(agentId);
        if (cached !== undefined) return cached;
        const eligible =
          sql.get(
            "SELECT 1 FROM agents " +
              "WHERE id = ? AND archived_at IS NOT NULL " +
              "AND unixepoch(archived_at, 'subsec') <= unixepoch(?, 'subsec') LIMIT 1",
            agentId,
            cutoffIso,
          ) !== undefined;
        archivedCache.set(agentId, eligible);
        return eligible;
      };

      const scanEligibleScope = (scopeId: number, initialAfterSeq: number | null): void => {
        let cursorSeq = initialAfterSeq;
        let sawAnyRow = false;
        while (!scan.stoppedEarly && scan.remainingBudget > 0) {
          const pageSize = Math.min(scan.remainingBudget, TIMELINE_SCAN_PAGE_SIZE);
          const rows =
            cursorSeq === null
              ? sql.all<{ seq_start: number; item_type: string; row_bytes: number }>(
                  "SELECT seq_start, item_type, " +
                    "CASE WHEN item_type = 'tool_call' THEN octet_length(row) ELSE 0 END AS row_bytes " +
                    "FROM timeline_rows " +
                    "WHERE scope_id = ? " +
                    "ORDER BY seq_start ASC " +
                    "LIMIT ?",
                  scopeId,
                  pageSize,
                )
              : sql.all<{ seq_start: number; item_type: string; row_bytes: number }>(
                  "SELECT seq_start, item_type, " +
                    "CASE WHEN item_type = 'tool_call' THEN octet_length(row) ELSE 0 END AS row_bytes " +
                    "FROM timeline_rows " +
                    "WHERE scope_id = ? AND seq_start > ? " +
                    "ORDER BY seq_start ASC " +
                    "LIMIT ?",
                  scopeId,
                  cursorSeq,
                  pageSize,
                );
          if (rows.length === 0) {
            if (!sawAnyRow && initialAfterSeq === null) {
              scan.remainingBudget -= 1;
            }
            scan.lastCursor = { scopeId, seqStart: Number.MAX_SAFE_INTEGER };
            if (scan.remainingBudget <= 0) scan.stoppedEarly = true;
            return;
          }
          sawAnyRow = true;
          for (const row of rows) {
            scan.remainingBudget -= 1;
            scannedRows += 1;
            cursorSeq = row.seq_start;
            scan.lastCursor = { scopeId, seqStart: row.seq_start };
            if (row.item_type !== "tool_call" || row.row_bytes <= maxBytes) continue;
            const full = sql.get<{ row: string }>(
              "SELECT row FROM timeline_rows WHERE scope_id = ? AND seq_start = ?",
              scopeId,
              row.seq_start,
            );
            if (!full) continue;
            candidates.push({ scope_id: scopeId, seq_start: row.seq_start, row: full.row });
            if (candidates.length >= limit) {
              scan.stoppedEarly = true;
              return;
            }
          }
          if (rows.length < pageSize) {
            scan.lastCursor = { scopeId, seqStart: Number.MAX_SAFE_INTEGER };
            if (scan.remainingBudget <= 0) scan.stoppedEarly = true;
            return;
          }
          if (scan.remainingBudget <= 0) {
            scan.stoppedEarly = true;
            return;
          }
        }
      };

      let nextScopeAfter: number | null = after ? after.scopeId : null;
      if (after && after.seqStart < Number.MAX_SAFE_INTEGER) {
        const resumeScope = sql.get<{ id: number; agent_id: string }>(
          "SELECT id, agent_id FROM timeline_scopes WHERE id = ?",
          after.scopeId,
        );
        if (resumeScope) {
          if (isAgentEligible(resumeScope.agent_id)) {
            scanEligibleScope(resumeScope.id, after.seqStart);
          } else {
            scan.remainingBudget -= 1;
            scan.lastCursor = { scopeId: resumeScope.id, seqStart: Number.MAX_SAFE_INTEGER };
            if (scan.remainingBudget <= 0) scan.stoppedEarly = true;
          }
        }
      }

      while (!scan.stoppedEarly && scan.remainingBudget > 0) {
        const scopeBatch = Math.min(scan.remainingBudget, TIMELINE_SCAN_PAGE_SIZE);
        const scopes =
          nextScopeAfter === null
            ? sql.all<{ id: number; agent_id: string }>(
                "SELECT id, agent_id FROM timeline_scopes ORDER BY id ASC LIMIT ?",
                scopeBatch,
              )
            : sql.all<{ id: number; agent_id: string }>(
                "SELECT id, agent_id FROM timeline_scopes WHERE id > ? ORDER BY id ASC LIMIT ?",
                nextScopeAfter,
                scopeBatch,
              );
        if (scopes.length === 0) break;
        for (const scope of scopes) {
          if (scan.stoppedEarly || scan.remainingBudget <= 0) {
            scan.stoppedEarly = true;
            break;
          }
          nextScopeAfter = scope.id;
          if (!isAgentEligible(scope.agent_id)) {
            scan.remainingBudget -= 1;
            scan.lastCursor = { scopeId: scope.id, seqStart: Number.MAX_SAFE_INTEGER };
            if (scan.remainingBudget <= 0) scan.stoppedEarly = true;
            continue;
          }
          scanEligibleScope(scope.id, null);
        }
      }
    });

    if (scan.stoppedEarly && scan.lastCursor) {
      nextCursor = scan.lastCursor;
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

function scanRawTextForReferences(text: string, refs: ActiveArtifactReferences): void {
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

function extractUriSegment(
  text: string,
  start: number,
  stopAtSingleQuote: boolean,
  stopAtQuery: boolean,
): string {
  let end = start;
  let parenDepth = 0;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    if (
      code <= 0x20 ||
      code === 0x22 ||
      code === 0x3c ||
      code === 0x3e ||
      code === 0x5c ||
      code === 0x23 ||
      (stopAtQuery && code === 0x3f) ||
      (stopAtSingleQuote && code === 0x27)
    ) {
      break;
    }
    if (code === 0x28) {
      parenDepth += 1;
    } else if (code === 0x29) {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    }
    end += 1;
  }
  return text.slice(start, end);
}

function scanTextForReferences(text: string, refs: ActiveArtifactReferences): void {
  if (!text) return;
  scanRawTextForReferences(text, refs);
  if (!text.includes("%")) return;
  if (text.includes("?")) {
    for (const match of text.matchAll(LOCAL_MEDIA_PREFIX_RE)) {
      const queryStart = match.index + match[0].length;
      const stopAtSingleQuote = match.index > 0 && text.charCodeAt(match.index - 1) === 0x27;
      const query = extractUriSegment(text, queryStart, stopAtSingleQuote, false);
      if (!query) continue;
      for (const pair of query.split(/&(?:amp;)?/i)) {
        const eq = pair.indexOf("=");
        if (eq === -1) continue;
        if (pair.slice(0, eq).toLowerCase() !== "path") continue;
        const rawPath = pair.slice(eq + 1);
        if (!rawPath.includes("%")) continue;
        const decoded = tryDecodeUriComponent(rawPath);
        if (decoded) scanRawTextForReferences(decoded, refs);
      }
    }
  }
  if (text.includes(":")) {
    for (const match of text.matchAll(FILE_HREF_PREFIX_RE)) {
      const pathStart = match.index + match[0].length;
      const stopAtSingleQuote = match.index > 0 && text.charCodeAt(match.index - 1) === 0x27;
      let rawPath = extractUriSegment(text, pathStart, stopAtSingleQuote, true);
      if (!rawPath) continue;
      if (match[0].toLowerCase() === "sandbox:") {
        rawPath = rawPath.replace(SANDBOX_LINE_SUFFIX_RE, "");
      }
      if (!rawPath.includes("%")) continue;
      const decoded = tryDecodeUriComponent(rawPath);
      if (decoded) scanRawTextForReferences(decoded, refs);
    }
  }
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

const DIRTY_TRIGGER_NAMES = [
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
] as const;

function tempTableExists(sql: ReadSql, name: string): boolean {
  return (
    sql.get("SELECT 1 FROM sqlite_temp_master WHERE type = 'table' AND name = ?", name) !==
    undefined
  );
}

function readDataVersion(sql: ReadSql): number {
  return sql.get<{ data_version: number }>("PRAGMA data_version")?.data_version ?? 0;
}

function dirtyTriggerBody(kind: "agent" | "scope" | "queue", keyExpr: string): string {
  return (
    `BEGIN DELETE FROM _ren_gc_dirty WHERE kind = '${kind}' AND key = ${keyExpr}; ` +
    `INSERT INTO _ren_gc_dirty (kind, key) VALUES ('${kind}', ${keyExpr}); END;`
  );
}

function createEmptyArtifactReferences(): ActiveArtifactReferences {
  return {
    providerImages: new Set(),
    uploadDirs: new Set(),
    visuals: new Set(),
    swarmRunIds: new Set(),
  };
}

function installDirtyTracker(database: DaemonDatabase): boolean {
  try {
    database.write((sql) => {
      sql.exec(
        [
          ...DIRTY_TRIGGER_NAMES.map((name) => `DROP TRIGGER IF EXISTS temp.${name};`),
          "CREATE TEMP TABLE IF NOT EXISTS _ren_gc_dirty (" +
            "seq INTEGER PRIMARY KEY AUTOINCREMENT, " +
            "kind TEXT NOT NULL, " +
            "key TEXT NOT NULL" +
            ");",
          "CREATE UNIQUE INDEX IF NOT EXISTS temp._ren_gc_dirty_kind_key ON _ren_gc_dirty (kind, key);",
          "DELETE FROM temp._ren_gc_dirty;",
        ].join(" "),
      );
      const hasAgents = tableExists(sql, "agents");
      const hasScopes = tableExists(sql, "timeline_scopes");
      if (hasAgents) {
        sql.exec(
          "CREATE TEMP TRIGGER _ren_gc_tr_agents_ins " +
            `AFTER INSERT ON main.agents WHEN NEW.archived_at IS NULL ${dirtyTriggerBody("agent", "NEW.id")} ` +
            "CREATE TEMP TRIGGER _ren_gc_tr_agents_upd " +
            `AFTER UPDATE OF archived_at, updated_at, record_json ON main.agents WHEN NEW.archived_at IS NULL ${dirtyTriggerBody("agent", "NEW.id")}`,
        );
      }
      if (hasScopes) {
        sql.exec(
          "CREATE TEMP TRIGGER _ren_gc_tr_scopes_ins " +
            `AFTER INSERT ON main.timeline_scopes ${dirtyTriggerBody("scope", "CAST(NEW.id AS TEXT)")} ` +
            "CREATE TEMP TRIGGER _ren_gc_tr_scopes_upd " +
            `AFTER UPDATE OF epoch, next_seq ON main.timeline_scopes ${dirtyTriggerBody("scope", "CAST(NEW.id AS TEXT)")}`,
        );
      }
      if (tableExists(sql, "timeline_rows")) {
        const updateWhen =
          hasAgents && hasScopes
            ? "WHEN EXISTS (SELECT 1 FROM main.timeline_scopes s JOIN main.agents a ON a.id = s.agent_id WHERE s.id = NEW.scope_id AND a.archived_at IS NULL) "
            : "";
        sql.exec(
          "CREATE TEMP TRIGGER _ren_gc_tr_rows_ins " +
            `AFTER INSERT ON main.timeline_rows ${dirtyTriggerBody("scope", "CAST(NEW.scope_id AS TEXT)")} ` +
            "CREATE TEMP TRIGGER _ren_gc_tr_rows_upd " +
            `AFTER UPDATE OF row, seq_end ON main.timeline_rows ${updateWhen}${dirtyTriggerBody("scope", "CAST(NEW.scope_id AS TEXT)")}`,
        );
      }
      if (tableExists(sql, "timeline_text")) {
        sql.exec(
          "CREATE TEMP TRIGGER _ren_gc_tr_text_ins " +
            `AFTER INSERT ON main.timeline_text ${dirtyTriggerBody("scope", "CAST(NEW.scope_id AS TEXT)")} ` +
            "CREATE TEMP TRIGGER _ren_gc_tr_text_upd " +
            `AFTER UPDATE OF text_json ON main.timeline_text ${dirtyTriggerBody("scope", "CAST(NEW.scope_id AS TEXT)")}`,
        );
      }
      if (tableExists(sql, "agent_message_queue_items")) {
        sql.exec(
          "CREATE TEMP TRIGGER _ren_gc_tr_queue_ins " +
            `AFTER INSERT ON main.agent_message_queue_items ${dirtyTriggerBody("queue", "NEW.recipient_id")} ` +
            "CREATE TEMP TRIGGER _ren_gc_tr_queue_upd " +
            `AFTER UPDATE OF text_json, attachments_json ON main.agent_message_queue_items ${dirtyTriggerBody("queue", "NEW.recipient_id")}`,
        );
      }
    });
    return true;
  } catch {
    return false;
  }
}

function teardownDirtyTracker(database: DaemonDatabase): void {
  try {
    database.write((sql) => {
      const statements = [
        ...DIRTY_TRIGGER_NAMES.map((name) => `DROP TRIGGER IF EXISTS temp.${name};`),
        "DROP TABLE IF EXISTS temp._ren_gc_dirty;",
      ];
      sql.exec(statements.join(" "));
    });
  } catch {
    return;
  }
}

function createInitialReferenceScanState(sql: ReadSql): ReferenceScanState {
  return {
    stage: "workflows",
    lastWorkflowRowId: 0,
    multiSlice: false,
    dirtyTrackerInstalled: false,
    startDataVersion: readDataVersion(sql),
    refs: createEmptyArtifactReferences(),
    coveredAgents: new Map(),
    coveredScopes: new Map(),
    coveredQueueMaxSeq: new Map(),
    lastAgentId: null,
    currentAgentId: null,
    currentAgentScopePhase: "root",
    lastChildSubagentId: null,
    activeScope: null,
    lastQueueRecipientId: null,
    lastQueueSeq: -1,
    lastDirtySeq: 0,
    catchupAgentId: null,
    catchupAgentScopePhase: "root",
    catchupChildSubagentId: null,
    catchupActiveScope: null,
    catchupQueueRecipientId: null,
    catchupQueueSeq: -1,
  };
}

function pageLimitFor(slice: SliceBudget): number {
  if (slice.scannedRows === 0) return Math.min(REF_SQL_PAGE_SIZE, Math.max(1, slice.maxRows));
  return Math.min(REF_SQL_PAGE_SIZE, Math.max(1, slice.maxRows - slice.scannedRows));
}

function advanceScopeRows(
  sql: ReadSql,
  target: ActiveScopeScan,
  slice: SliceBudget,
  refs: ActiveArtifactReferences,
): boolean {
  if (!tableExists(sql, "timeline_rows")) {
    target.subPhase = "text";
    target.seqStart = -1;
    return true;
  }
  while (budgetRemaining(slice)) {
    const pageLimit = pageLimitFor(slice);
    const rows =
      target.fromSeq <= 0
        ? sql.all<{ seq_start: number; row: string }>(
            "SELECT seq_start, row FROM timeline_rows " +
              "WHERE scope_id = ? AND seq_start > ? ORDER BY seq_start ASC LIMIT ?",
            target.scopeId,
            target.seqStart,
            pageLimit,
          )
        : sql.all<{ seq_start: number; row: string }>(
            "SELECT seq_start, row FROM timeline_rows " +
              "WHERE scope_id = ? AND seq_end >= ? AND seq_start > ? ORDER BY seq_start ASC LIMIT ?",
            target.scopeId,
            target.fromSeq,
            target.seqStart,
            pageLimit,
          );
    for (const row of rows) {
      recordScannedText(slice, refs, row.row);
      target.seqStart = row.seq_start;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      target.subPhase = "text";
      target.seqStart = -1;
      return true;
    }
  }
  return false;
}

function advanceScopeScan(
  sql: ReadSql,
  target: ActiveScopeScan,
  slice: SliceBudget,
  refs: ActiveArtifactReferences,
): boolean {
  if (target.subPhase === "rows" && !advanceScopeRows(sql, target, slice, refs)) {
    return false;
  }

  if (!tableExists(sql, "timeline_text")) return true;
  while (budgetRemaining(slice)) {
    const pageLimit = pageLimitFor(slice);
    const rows =
      target.fromSeq <= 0
        ? sql.all<{ seq_start: number; text_json: string | null }>(
            "SELECT seq_start, group_concat(text_json, ',' ORDER BY seq) AS text_json " +
              "FROM timeline_text " +
              "WHERE scope_id = ? AND seq_start > ? " +
              "GROUP BY seq_start ORDER BY seq_start ASC LIMIT ?",
            target.scopeId,
            target.seqStart,
            pageLimit,
          )
        : sql.all<{ seq_start: number; text_json: string | null }>(
            "SELECT t.seq_start, group_concat(t.text_json, ',' ORDER BY t.seq) AS text_json " +
              "FROM timeline_text t " +
              "WHERE t.scope_id = ? AND t.seq_start > ? " +
              "AND EXISTS (SELECT 1 FROM timeline_text t2 WHERE t2.scope_id = t.scope_id AND t2.seq_start = t.seq_start AND t2.seq >= ?) " +
              "GROUP BY t.seq_start ORDER BY t.seq_start ASC LIMIT ?",
            target.scopeId,
            target.seqStart,
            target.fromSeq,
            pageLimit,
          );
    for (const row of rows) {
      const joined = row.text_json ? decodeTimelineChunks(row.text_json) : "";
      recordScannedText(slice, refs, joined);
      target.seqStart = row.seq_start;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) return true;
  }
  return false;
}

function nextScopeForAgent(
  sql: ReadSql,
  agentId: string,
  phase: "root" | "children",
  lastChildSubagentId: string | null,
): {
  scope: { id: number; epoch: string; next_seq: number } | null;
  nextPhase: "root" | "children";
  nextChildId: string | null;
  done: boolean;
} {
  if (!tableExists(sql, "timeline_scopes")) {
    return { scope: null, nextPhase: "children", nextChildId: null, done: true };
  }
  if (phase === "root") {
    const root = sql.get<{ id: number; epoch: string; next_seq: number }>(
      "SELECT id, epoch, next_seq FROM timeline_scopes WHERE agent_id = ? AND subagent_id IS NULL",
      agentId,
    );
    if (root) {
      return { scope: root, nextPhase: "children", nextChildId: null, done: false };
    }
  }
  const child =
    lastChildSubagentId === null
      ? sql.get<{ id: number; subagent_id: string; epoch: string; next_seq: number }>(
          "SELECT id, subagent_id, epoch, next_seq FROM timeline_scopes " +
            "WHERE agent_id = ? AND subagent_id IS NOT NULL ORDER BY subagent_id ASC LIMIT 1",
          agentId,
        )
      : sql.get<{ id: number; subagent_id: string; epoch: string; next_seq: number }>(
          "SELECT id, subagent_id, epoch, next_seq FROM timeline_scopes " +
            "WHERE agent_id = ? AND subagent_id IS NOT NULL AND subagent_id > ? " +
            "ORDER BY subagent_id ASC LIMIT 1",
          agentId,
          lastChildSubagentId,
        );
  if (!child) {
    return { scope: null, nextPhase: "children", nextChildId: lastChildSubagentId, done: true };
  }
  return {
    scope: { id: child.id, epoch: child.epoch, next_seq: child.next_seq },
    nextPhase: "children",
    nextChildId: child.subagent_id,
    done: false,
  };
}

function buildScopeDeltaScan(
  coveredScopes: Map<number, CoveredScopeSnapshot>,
  scope: { id: number; epoch: string; next_seq: number },
): ActiveScopeScan | null {
  const prev = coveredScopes.get(scope.id);
  if (!prev || prev.epoch !== scope.epoch || scope.next_seq < prev.nextSeq) {
    return {
      scopeId: scope.id,
      epoch: scope.epoch,
      nextSeq: scope.next_seq,
      fromSeq: 0,
      subPhase: "rows",
      seqStart: -1,
    };
  }
  if (scope.next_seq > prev.nextSeq) {
    return {
      scopeId: scope.id,
      epoch: scope.epoch,
      nextSeq: scope.next_seq,
      fromSeq: prev.nextSeq,
      subPhase: "rows",
      seqStart: -1,
    };
  }
  return null;
}

function scanAgentsStage(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!tableExists(sql, "agents")) {
    state.stage = "queue";
    return true;
  }
  while (budgetRemaining(slice)) {
    if (state.activeScope) {
      if (!advanceScopeScan(sql, state.activeScope, slice, state.refs)) return false;
      state.coveredScopes.set(state.activeScope.scopeId, {
        epoch: state.activeScope.epoch,
        nextSeq: state.activeScope.nextSeq,
      });
      state.activeScope = null;
      if (!budgetRemaining(slice)) return false;
    }

    if (state.currentAgentId !== null) {
      const next = nextScopeForAgent(
        sql,
        state.currentAgentId,
        state.currentAgentScopePhase,
        state.lastChildSubagentId,
      );
      state.currentAgentScopePhase = next.nextPhase;
      state.lastChildSubagentId = next.nextChildId;
      if (next.done || !next.scope) {
        state.currentAgentId = null;
        continue;
      }
      slice.scannedRows += 1;
      state.activeScope = {
        scopeId: next.scope.id,
        epoch: next.scope.epoch,
        nextSeq: next.scope.next_seq,
        fromSeq: 0,
        subPhase: "rows",
        seqStart: -1,
      };
      if (!budgetRemaining(slice)) return false;
      continue;
    }

    const row =
      state.lastAgentId === null
        ? sql.get<{ id: string; updated_at: string; record_json: string }>(
            "SELECT id, updated_at, record_json FROM agents " +
              "WHERE archived_at IS NULL ORDER BY id ASC LIMIT 1",
          )
        : sql.get<{ id: string; updated_at: string; record_json: string }>(
            "SELECT id, updated_at, record_json FROM agents " +
              "WHERE archived_at IS NULL AND id > ? ORDER BY id ASC LIMIT 1",
            state.lastAgentId,
          );
    if (!row) {
      state.stage = "queue";
      return true;
    }
    recordScannedText(slice, state.refs, row.record_json);
    state.coveredAgents.set(row.id, row.updated_at);
    state.lastAgentId = row.id;
    state.currentAgentId = row.id;
    state.currentAgentScopePhase = "root";
    state.lastChildSubagentId = null;
    if (!budgetRemaining(slice)) return false;
  }
  return false;
}

function scanQueueStage(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!tableExists(sql, "agent_message_queue_items")) {
    if (state.multiSlice) state.stage = "catchup";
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
      const prevMax = state.coveredQueueMaxSeq.get(row.recipient_id) ?? 0;
      if (row.seq > prevMax) state.coveredQueueMaxSeq.set(row.recipient_id, row.seq);
      state.lastQueueRecipientId = row.recipient_id;
      state.lastQueueSeq = row.seq;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      if (state.multiSlice) state.stage = "catchup";
      return true;
    }
  }
  return false;
}

function drainDirtyAgentScopes(
  sql: ReadSql,
  state: ReferenceScanState,
  slice: SliceBudget,
): "done" | "scope" | "paused" {
  while (state.catchupAgentId !== null && budgetRemaining(slice)) {
    const next = nextScopeForAgent(
      sql,
      state.catchupAgentId,
      state.catchupAgentScopePhase,
      state.catchupChildSubagentId,
    );
    state.catchupAgentScopePhase = next.nextPhase;
    state.catchupChildSubagentId = next.nextChildId;
    if (next.done || !next.scope) {
      state.catchupAgentId = null;
      return "done";
    }
    slice.scannedRows += 1;
    const delta = buildScopeDeltaScan(state.coveredScopes, next.scope);
    if (delta) {
      state.catchupActiveScope = delta;
      return "scope";
    }
    if (!budgetRemaining(slice)) return "paused";
  }
  return state.catchupAgentId === null ? "done" : "paused";
}

function drainDirtyQueueRecipient(
  sql: ReadSql,
  state: ReferenceScanState,
  slice: SliceBudget,
): boolean {
  if (state.catchupQueueRecipientId === null || !tableExists(sql, "agent_message_queue_items")) {
    state.catchupQueueRecipientId = null;
    return true;
  }
  while (budgetRemaining(slice)) {
    const pageLimit = pageLimitFor(slice);
    const rows = sql.all<{ seq: number; text_json: string; attachments_json: string }>(
      "SELECT seq, text_json, attachments_json " +
        "FROM agent_message_queue_items " +
        "WHERE recipient_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      state.catchupQueueRecipientId,
      state.catchupQueueSeq,
      pageLimit,
    );
    for (const row of rows) {
      recordScannedText(slice, state.refs, row.text_json);
      recordScannedText(slice, state.refs, row.attachments_json);
      const prevMax = state.coveredQueueMaxSeq.get(state.catchupQueueRecipientId) ?? 0;
      if (row.seq > prevMax) state.coveredQueueMaxSeq.set(state.catchupQueueRecipientId, row.seq);
      state.catchupQueueSeq = row.seq;
      if (!budgetRemaining(slice)) return false;
    }
    if (rows.length < pageLimit) {
      state.catchupQueueRecipientId = null;
      return true;
    }
  }
  return false;
}

function applyDirtyRow(
  sql: ReadSql,
  state: ReferenceScanState,
  slice: SliceBudget,
  row: { seq: number; kind: string; key: string },
): void {
  slice.scannedRows += 1;
  state.lastDirtySeq = row.seq;
  if (row.kind === "agent" && tableExists(sql, "agents")) {
    const agent = sql.get<{ updated_at: string; record_json: string }>(
      "SELECT updated_at, record_json FROM agents WHERE id = ? AND archived_at IS NULL",
      row.key,
    );
    if (!agent) return;
    slice.scannedBytes += agent.record_json.length;
    scanTextForReferences(agent.record_json, state.refs);
    state.coveredAgents.set(row.key, agent.updated_at);
    state.catchupAgentId = row.key;
    state.catchupAgentScopePhase = "root";
    state.catchupChildSubagentId = null;
    return;
  }
  if (row.kind === "scope" && tableExists(sql, "agents") && tableExists(sql, "timeline_scopes")) {
    const scopeId = Number(row.key);
    if (!Number.isInteger(scopeId)) return;
    const scope = sql.get<{ id: number; epoch: string; next_seq: number }>(
      "SELECT s.id, s.epoch, s.next_seq " +
        "FROM timeline_scopes s JOIN agents a ON a.id = s.agent_id " +
        "WHERE s.id = ? AND a.archived_at IS NULL",
      scopeId,
    );
    if (!scope) return;
    const delta = buildScopeDeltaScan(state.coveredScopes, scope);
    if (delta) state.catchupActiveScope = delta;
    return;
  }
  if (row.kind === "queue") {
    state.catchupQueueRecipientId = row.key;
    state.catchupQueueSeq = state.coveredQueueMaxSeq.get(row.key) ?? 0;
  }
}

function resetScanAfterExternalWrite(sql: ReadSql, state: ReferenceScanState): void {
  state.stage = "agents";
  state.startDataVersion = readDataVersion(sql);
  state.coveredAgents.clear();
  state.coveredScopes.clear();
  state.coveredQueueMaxSeq.clear();
  state.lastAgentId = null;
  state.currentAgentId = null;
  state.currentAgentScopePhase = "root";
  state.lastChildSubagentId = null;
  state.activeScope = null;
  state.lastQueueRecipientId = null;
  state.lastQueueSeq = -1;
  state.catchupAgentId = null;
  state.catchupAgentScopePhase = "root";
  state.catchupChildSubagentId = null;
  state.catchupActiveScope = null;
  state.catchupQueueRecipientId = null;
  state.catchupQueueSeq = -1;
  state.lastDirtySeq = tempTableExists(sql, "_ren_gc_dirty")
    ? (sql.get<{ max_seq: number | null }>("SELECT MAX(seq) AS max_seq FROM temp._ren_gc_dirty")
        ?.max_seq ?? 0)
    : 0;
}

function scanCatchupStage(sql: ReadSql, state: ReferenceScanState, slice: SliceBudget): boolean {
  if (!state.multiSlice) return true;
  if (readDataVersion(sql) !== state.startDataVersion) {
    resetScanAfterExternalWrite(sql, state);
    return false;
  }
  if (!state.dirtyTrackerInstalled || !tempTableExists(sql, "_ren_gc_dirty")) {
    return false;
  }

  while (budgetRemaining(slice)) {
    if (state.catchupActiveScope) {
      if (!advanceScopeScan(sql, state.catchupActiveScope, slice, state.refs)) return false;
      state.coveredScopes.set(state.catchupActiveScope.scopeId, {
        epoch: state.catchupActiveScope.epoch,
        nextSeq: state.catchupActiveScope.nextSeq,
      });
      state.catchupActiveScope = null;
      if (!budgetRemaining(slice)) return false;
    }

    if (state.catchupAgentId !== null) {
      const agentOutcome = drainDirtyAgentScopes(sql, state, slice);
      if (agentOutcome === "scope") {
        if (!budgetRemaining(slice)) return false;
        continue;
      }
      if (agentOutcome === "paused") return false;
      if (!budgetRemaining(slice)) return false;
    }

    if (state.catchupQueueRecipientId !== null) {
      if (!drainDirtyQueueRecipient(sql, state, slice)) return false;
      if (!budgetRemaining(slice)) return false;
    }

    const dirtyRow = sql.get<{ seq: number; kind: string; key: string }>(
      "SELECT seq, kind, key FROM temp._ren_gc_dirty WHERE seq > ? ORDER BY seq ASC LIMIT 1",
      state.lastDirtySeq,
    );
    if (!dirtyRow) {
      if (readDataVersion(sql) !== state.startDataVersion) {
        resetScanAfterExternalWrite(sql, state);
        return false;
      }
      return true;
    }
    applyDirtyRow(sql, state, slice, dirtyRow);
    if (!budgetRemaining(slice)) return false;
  }
  return false;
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
  workflowFiles?: WorkflowStore["fileReferences"],
): ActiveReferenceScanResult {
  const slice: SliceBudget = {
    scannedRows: 0,
    scannedBytes: 0,
    maxRows: Math.max(1, Math.floor(budget?.maxRows ?? DEFAULT_REFERENCE_MAX_ROWS)),
    maxBytes: Math.max(1, Math.floor(budget?.maxBytes ?? DEFAULT_REFERENCE_MAX_BYTES)),
    deadlineMs:
      performance.now() + Math.max(0, budget?.maxDurationMs ?? DEFAULT_REFERENCE_MAX_DURATION_MS),
  };

  const usablePrior = priorState?.dirtyTrackerInstalled ? priorState : null;
  let discardedPrior = priorState != null && usablePrior === null;

  const result = database.read((sql): { complete: boolean; state: ReferenceScanState } => {
    let state: ReferenceScanState;
    if (usablePrior && tempTableExists(sql, "_ren_gc_dirty")) {
      state = usablePrior;
    } else {
      if (usablePrior) discardedPrior = true;
      state = createInitialReferenceScanState(sql);
    }
    while (state.stage === "workflows") {
      const limit = pageLimitFor(slice);
      const rows = workflowFiles?.(state.lastWorkflowRowId, limit) ?? [];
      for (const row of rows) {
        recordScannedText(slice, state.refs, row.files);
        state.lastWorkflowRowId = row.rowId;
        if (!budgetRemaining(slice)) {
          state.multiSlice = true;
          return { complete: false, state };
        }
      }
      if (rows.length < limit) state.stage = "agents";
    }
    if (state.stage === "agents" && !scanAgentsStage(sql, state, slice)) {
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

  if (!result.complete && !result.state.dirtyTrackerInstalled) {
    const installed = installDirtyTracker(database);
    if (!installed) {
      return {
        complete: false,
        scannedRows: slice.scannedRows,
        scannedBytes: slice.scannedBytes,
        refs: createEmptyArtifactReferences(),
        state: null,
      };
    }
    result.state.dirtyTrackerInstalled = true;
  } else if (result.complete && (result.state.dirtyTrackerInstalled || discardedPrior)) {
    teardownDirtyTracker(database);
    result.state.dirtyTrackerInstalled = false;
  }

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
      return options.pruneSwarms(() => false, { limit: 0, scanLimit: 0, entryLimit: 0 });
    }
    const cutoffMs = nowMs - (options.swarmRetentionMs ?? DEFAULT_SWARM_RETENTION_MS);
    const isArchived = createArchivedOriginChecker(
      options.database,
      new Date(cutoffMs).toISOString(),
    );
    const isActiveAgent = createActiveAgentChecker(options.database);
    const swarms = options.pruneSwarms(
      (run) =>
        (run.owner.kind === "local"
          ? isArchived(run.owner.agentId)
          : Date.parse(run.owner.finishedAt) <= cutoffMs) &&
        !refScan.refs.swarmRunIds.has(run.id.toLowerCase()) &&
        run.peerAgentIds.every((peerId) => !isActiveAgent(peerId)),
      {
        limit: options.swarmRunLimit ?? DEFAULT_SWARM_RUN_LIMIT,
        scanLimit: options.swarmScanLimit ?? DEFAULT_SWARM_SCAN_LIMIT,
        entryLimit: options.swarmEntryLimit ?? DEFAULT_SWARM_ENTRY_LIMIT,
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

function createBulkArchivedOriginLookup(
  database: DaemonDatabase,
  cutoffIso: string,
): ArchivedOriginLookup {
  return (originAgentIds: readonly string[]) => {
    if (originAgentIds.length === 0) return new Set<string>();
    return database.read((sql) => {
      if (!tableExists(sql, "agents")) return new Set<string>();
      const rows = sql.all<{ id: string }>(
        "SELECT id FROM agents " +
          "WHERE id IN (SELECT value FROM json_each(?)) " +
          "AND archived_at IS NOT NULL " +
          "AND unixepoch(archived_at, 'subsec') <= unixepoch(?, 'subsec')",
        JSON.stringify(originAgentIds),
        cutoffIso,
      );
      return new Set(rows.map((row) => row.id));
    });
  };
}

function runWorkflowGcStep(
  options: StateGcOptions,
  nowMs: number,
  cursorState?: StateGcCursorState,
): WorkflowHistoryPruneResult | null {
  if (!options.pruneWorkflows) return null;
  try {
    const cutoffMs = nowMs - (options.workflowRetentionMs ?? DEFAULT_WORKFLOW_HISTORY_RETENTION_MS);
    const workflows = options.pruneWorkflows(
      createBulkArchivedOriginLookup(options.database, new Date(cutoffMs).toISOString()),
      {
        remoteCutoffMs: cutoffMs,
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

function parsePersistedTimelineCursor(raw: string): TimelineCompactionCursor | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const { scopeId, seqStart } = parsed;
    if (
      typeof scopeId !== "number" ||
      !Number.isSafeInteger(scopeId) ||
      typeof seqStart !== "number" ||
      !Number.isSafeInteger(seqStart)
    ) {
      return null;
    }
    return { scopeId, seqStart };
  } catch {
    return null;
  }
}

function loadPersistedTimelineCursor(
  database: DaemonDatabase,
  logger: Pick<Logger, "warn">,
): TimelineCompactionCursor | null {
  try {
    const row = database.read((sql) => {
      if (!tableExists(sql, STATE_GC_META_TABLE)) return undefined;
      return sql.get<{ value: string }>(
        `SELECT value FROM ${STATE_GC_META_TABLE} WHERE key = ? LIMIT 1`,
        TIMELINE_CURSOR_META_KEY,
      );
    });
    if (!row || typeof row.value !== "string") return null;
    return parsePersistedTimelineCursor(row.value);
  } catch (error) {
    logger.warn({ err: error }, "State GC failed to load persisted timeline cursor");
    return null;
  }
}

function savePersistedTimelineCursor(
  database: DaemonDatabase,
  cursor: TimelineCompactionCursor | null,
  logger: Pick<Logger, "warn">,
): void {
  try {
    if (cursor === null) {
      const hasTable = database.read((sql) => tableExists(sql, STATE_GC_META_TABLE));
      if (!hasTable) return;
      database.write((sql) => {
        sql.run(`DELETE FROM ${STATE_GC_META_TABLE} WHERE key = ?`, TIMELINE_CURSOR_META_KEY);
      });
      return;
    }
    database.write((sql) => {
      sql.exec(
        `CREATE TABLE IF NOT EXISTS ${STATE_GC_META_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
      );
      sql.run(
        `INSERT INTO ${STATE_GC_META_TABLE} (key, value) VALUES (?, ?) ` +
          "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        TIMELINE_CURSOR_META_KEY,
        JSON.stringify({ scopeId: cursor.scopeId, seqStart: cursor.seqStart }),
      );
    });
  } catch (error) {
    logger.warn({ err: error }, "State GC failed to persist timeline cursor");
  }
}

function runTimelineGcStep(
  options: StateGcOptions,
  nowMs: number,
  cursorState?: StateGcCursorState,
  persistCursor = false,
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
      ...(options.timelineScanLimit !== undefined ? { scanLimit: options.timelineScanLimit } : {}),
      ...(options.vacuumPages !== undefined ? { vacuumPages: options.vacuumPages } : {}),
      ...(cursorState ? { after: cursorState.timelineCursor } : {}),
    });
    if (cursorState) cursorState.timelineCursor = timeline.nextCursor;
    if (persistCursor) {
      savePersistedTimelineCursor(options.database, timeline.nextCursor, options.logger);
    }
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
  persistTimelineCursor = false,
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

  const timeline = runTimelineGcStep(options, nowMs, cursorState, persistTimelineCursor);
  const refState: { value: ActiveReferenceScanResult | null } = { value: null };
  const getActiveRefs = (): ActiveReferenceScanResult => {
    if (!refState.value) {
      const scan = collectActiveArtifactReferences(
        options.database,
        options.referenceBudget,
        cursorState?.referenceScan ?? null,
        options.workflowFiles,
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
    (swarms?.removedEntries ?? 0) +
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
  let timelineCursorHydrated = false;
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
    if (!timelineCursorHydrated) {
      timelineCursorHydrated = true;
      cursorState.timelineCursor = loadPersistedTimelineCursor(options.database, options.logger);
    }
    return runStateGcPass(options, cursorState, true);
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
      if (cursorState.referenceScan?.dirtyTrackerInstalled) {
        teardownDirtyTracker(options.database);
      }
      cursorState.referenceScan = null;
      closeArtifactDirCursors(cursorState.artifactDirs);
    },
  };
}
