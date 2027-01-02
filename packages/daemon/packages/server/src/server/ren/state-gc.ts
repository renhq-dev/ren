import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import type { Logger } from "pino";
import { isRecord } from "@ren/protocol/ren/records";
import { PROVIDER_IMAGE_FILE_NAME, providerImagesRoot, uploadsRoot } from "../attachment-files.js";
import type { DaemonDatabase, ReadSql, WalCheckpointResult } from "../database/index.js";
import { pruneExpiredHandoffBundles } from "./context-handoff/bundle-files.js";
import type { SwarmPruneResult } from "./swarm/store.js";
import type { WorkflowHistoryPruneResult } from "./workflows/store.js";

const DAY_MS = 24 * 60 * 60 * 1_000;

const DEFAULT_TIMELINE_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_TIMELINE_TOOL_CALL_MAX_BYTES = 4 * 1024;
const DEFAULT_SWARM_RETENTION_MS = 3 * DAY_MS;
const DEFAULT_WORKFLOW_HISTORY_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_ARTIFACT_RETENTION_MS = 14 * DAY_MS;
const DEFAULT_STATE_GC_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const DEFAULT_TIMELINE_BATCH_LIMIT = 500;
const DEFAULT_SWARM_RUN_LIMIT = 100;
const DEFAULT_WORKFLOW_RUN_LIMIT = 200;
const DEFAULT_ARTIFACT_FILE_LIMIT = 500;
const DEFAULT_INCREMENTAL_VACUUM_PAGES = 256;

const PROVIDER_IMAGE_FILE_RE = new RegExp(`^${PROVIDER_IMAGE_FILE_NAME}$`);
const UPLOAD_DIR_RE = /^upload_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const VISUAL_FILE_RE = /^[^/\\]+\.html$/i;

const PROVIDER_IMAGE_REF_RE = new RegExp(PROVIDER_IMAGE_FILE_NAME, "gi");
const UPLOAD_DIR_REF_RE = /upload_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const VISUAL_FILE_REF_RE = /[^/\\"'()\s?#]+\.html/gi;

export interface TimelineCompactionResult {
  scannedRows: number;
  compactedRows: number;
  reclaimedBytes: number;
  checkpoint: WalCheckpointResult | null;
}

export interface ArtifactPruneResult {
  removedProviderImages: number;
  removedUploads: number;
  removedVisuals: number;
}

export interface StateGcPassResult {
  handoffsRemoved: number;
  timeline: TimelineCompactionResult;
  swarms: SwarmPruneResult | null;
  workflows: WorkflowHistoryPruneResult | null;
  artifacts: ArtifactPruneResult;
}

export interface StateGcOptions {
  database: DaemonDatabase;
  renHome: string;
  handoffsDir?: string;
  visualsDir?: string;
  pruneSwarms?: (
    isOriginArchivedBefore: (originAgentId: string) => boolean,
    options?: { limit?: number },
  ) => SwarmPruneResult | null;
  pruneWorkflows?: (
    isOriginArchivedBefore: (originAgentId: string) => boolean,
    options?: { limit?: number },
  ) => WorkflowHistoryPruneResult | null;
  logger: Pick<Logger, "debug" | "info" | "warn">;
  now?: () => number;
  intervalMs?: number;
  timelineRetentionMs?: number;
  timelineToolCallMaxBytes?: number;
  timelineBatchLimit?: number;
  vacuumPages?: number;
  swarmRetentionMs?: number;
  swarmRunLimit?: number;
  workflowRetentionMs?: number;
  workflowRunLimit?: number;
  artifactRetentionMs?: number;
  artifactFileLimit?: number;
  schedule?: (tick: () => void, intervalMs: number) => () => void;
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
      checkpoint: database.checkpointWal?.() ?? null,
    };
  }

  let scannedRows = 0;
  let compactedRows = 0;
  let reclaimedBytes = 0;

  if (limit > 0) {
    const candidates = database.read((sql) =>
      sql.all<{ scope_id: number; seq_start: number; row: string }>(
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
  return { scannedRows, compactedRows, reclaimedBytes, checkpoint };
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

interface ArtifactCandidate {
  kind: "provider_image" | "upload" | "visual";
  key: string;
  targetPath: string;
  parentReal: string;
  mtimeMs: number;
}

function collectExpiredFileCandidates(
  rootDir: string,
  kind: "provider_image" | "visual",
  pattern: RegExp,
  cutoffMs: number,
): ArtifactCandidate[] {
  const root = resolveVerifiedDir(rootDir);
  if (!root) return [];
  let names: string[];
  try {
    names = readdirSync(root.dir);
  } catch {
    return [];
  }
  const out: ArtifactCandidate[] = [];
  for (const name of names) {
    if (!pattern.test(name)) continue;
    const targetPath = path.join(root.dir, name);
    try {
      const stat = lstatSync(targetPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (stat.mtimeMs >= cutoffMs) continue;
      out.push({
        kind,
        key: name.toLowerCase(),
        targetPath,
        parentReal: root.real,
        mtimeMs: stat.mtimeMs,
      });
    } catch {
      continue;
    }
  }
  return out;
}

function collectExpiredUploadCandidates(rootDir: string, cutoffMs: number): ArtifactCandidate[] {
  const root = resolveVerifiedDir(rootDir);
  if (!root) return [];
  let names: string[];
  try {
    names = readdirSync(root.dir);
  } catch {
    return [];
  }
  const out: ArtifactCandidate[] = [];
  for (const name of names) {
    if (!UPLOAD_DIR_RE.test(name)) continue;
    const targetPath = path.join(root.dir, name);
    try {
      const stat = lstatSync(targetPath);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      let latestMtime = stat.mtimeMs;
      const children = readdirSync(targetPath);
      let safe = true;
      for (const child of children) {
        const childStat = lstatSync(path.join(targetPath, child));
        if (childStat.isSymbolicLink()) {
          safe = false;
          break;
        }
        if (childStat.mtimeMs > latestMtime) latestMtime = childStat.mtimeMs;
      }
      if (!safe || latestMtime >= cutoffMs) continue;
      out.push({
        kind: "upload",
        key: name.toLowerCase(),
        targetPath,
        parentReal: root.real,
        mtimeMs: latestMtime,
      });
    } catch {
      continue;
    }
  }
  return out;
}

interface ActiveArtifactReferences {
  providerImages: Set<string>;
  uploadDirs: Set<string>;
  visuals: Set<string>;
}

function tryDecodeUriComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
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
  for (const match of text.matchAll(VISUAL_FILE_REF_RE)) {
    const raw = match[0];
    refs.visuals.add(raw.toLowerCase());
    if (raw.includes("%")) {
      const decoded = tryDecodeUriComponent(raw);
      if (decoded !== null) refs.visuals.add(decoded.toLowerCase());
    }
  }
}

function scanStreamedTimelineText(sql: ReadSql, refs: ActiveArtifactReferences): void {
  for (const row of sql.iterate<{ text_json: string | null }>(
    "SELECT group_concat(t.text_json, ',' ORDER BY t.seq) AS text_json " +
      "FROM timeline_text t " +
      "JOIN timeline_scopes s ON s.id = t.scope_id " +
      "JOIN agents a ON a.id = s.agent_id " +
      "WHERE a.archived_at IS NULL " +
      "GROUP BY t.scope_id, t.seq_start",
  )) {
    if (!row.text_json) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(`[${row.text_json}]`);
    } catch {
      scanTextForReferences(row.text_json, refs);
      continue;
    }
    if (Array.isArray(parsed)) {
      scanTextForReferences(parsed.join(""), refs);
    }
  }
}

function collectActiveArtifactReferences(database: DaemonDatabase): ActiveArtifactReferences {
  const refs: ActiveArtifactReferences = {
    providerImages: new Set(),
    uploadDirs: new Set(),
    visuals: new Set(),
  };
  database.read((sql) => {
    const hasAgents = tableExists(sql, "agents");
    if (hasAgents) {
      for (const row of sql.iterate<{ record_json: string }>(
        "SELECT record_json FROM agents WHERE archived_at IS NULL",
      )) {
        scanTextForReferences(row.record_json, refs);
      }
    }
    if (hasAgents && tableExists(sql, "timeline_scopes") && tableExists(sql, "timeline_rows")) {
      for (const row of sql.iterate<{ row: string }>(
        "SELECT r.row " +
          "FROM timeline_rows r " +
          "JOIN timeline_scopes s ON s.id = r.scope_id " +
          "JOIN agents a ON a.id = s.agent_id " +
          "WHERE a.archived_at IS NULL",
      )) {
        scanTextForReferences(row.row, refs);
      }
      if (tableExists(sql, "timeline_text")) {
        scanStreamedTimelineText(sql, refs);
      }
    }
    if (tableExists(sql, "agent_message_queue_items")) {
      for (const row of sql.iterate<{ text_json: string; attachments_json: string }>(
        "SELECT text_json, attachments_json FROM agent_message_queue_items",
      )) {
        scanTextForReferences(row.text_json, refs);
        scanTextForReferences(row.attachments_json, refs);
      }
    }
  });
  return refs;
}

export function pruneUnreferencedArtifacts(input: {
  database: DaemonDatabase;
  renHome: string;
  visualsDir?: string;
  nowMs?: number;
  ttlMs?: number;
  limit?: number;
}): ArtifactPruneResult {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_ARTIFACT_RETENTION_MS;
  const limit = Math.max(0, Math.floor(input.limit ?? DEFAULT_ARTIFACT_FILE_LIMIT));
  const cutoffMs = nowMs - ttlMs;
  if (limit === 0) {
    return { removedProviderImages: 0, removedUploads: 0, removedVisuals: 0 };
  }

  const candidates: ArtifactCandidate[] = [
    ...collectExpiredFileCandidates(
      providerImagesRoot(input.renHome),
      "provider_image",
      PROVIDER_IMAGE_FILE_RE,
      cutoffMs,
    ),
    ...collectExpiredUploadCandidates(uploadsRoot(input.renHome), cutoffMs),
    ...(input.visualsDir
      ? collectExpiredFileCandidates(input.visualsDir, "visual", VISUAL_FILE_RE, cutoffMs)
      : []),
  ];
  if (candidates.length === 0) {
    return { removedProviderImages: 0, removedUploads: 0, removedVisuals: 0 };
  }

  const refs = collectActiveArtifactReferences(input.database);
  candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);

  let removedProviderImages = 0;
  let removedUploads = 0;
  let removedVisuals = 0;
  let removedTotal = 0;

  for (const candidate of candidates) {
    if (removedTotal >= limit) break;
    const isReferenced =
      candidate.kind === "provider_image"
        ? refs.providerImages.has(candidate.key)
        : candidate.kind === "upload"
          ? refs.uploadDirs.has(candidate.key)
          : refs.visuals.has(candidate.key);
    if (isReferenced) continue;
    if (!isContainedRealpath(candidate.parentReal, candidate.targetPath)) continue;
    try {
      const stat = lstatSync(candidate.targetPath);
      if (stat.isSymbolicLink()) continue;
      if (candidate.kind === "upload") {
        if (!stat.isDirectory()) continue;
        rmSync(candidate.targetPath, { recursive: true, force: true });
        removedUploads += 1;
      } else {
        if (!stat.isFile()) continue;
        rmSync(candidate.targetPath, { force: true });
        if (candidate.kind === "provider_image") removedProviderImages += 1;
        else removedVisuals += 1;
      }
      removedTotal += 1;
    } catch {
      continue;
    }
  }

  return { removedProviderImages, removedUploads, removedVisuals };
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

export function runStateGcPass(options: StateGcOptions): StateGcPassResult {
  const nowMs = options.now?.() ?? Date.now();
  let handoffsRemoved = 0;
  if (options.handoffsDir) {
    try {
      handoffsRemoved = pruneExpiredHandoffBundles(options.handoffsDir, { nowMs });
    } catch (error) {
      options.logger.warn({ err: error }, "State GC failed to prune expired handoff bundles");
    }
  }

  let timeline: TimelineCompactionResult = {
    scannedRows: 0,
    compactedRows: 0,
    reclaimedBytes: 0,
    checkpoint: null,
  };
  try {
    timeline = pruneArchivedTimelineToolCalls(options.database, {
      nowMs,
      ...(options.timelineRetentionMs !== undefined
        ? { retentionMs: options.timelineRetentionMs }
        : {}),
      ...(options.timelineToolCallMaxBytes !== undefined
        ? { maxBytes: options.timelineToolCallMaxBytes }
        : {}),
      ...(options.timelineBatchLimit !== undefined ? { limit: options.timelineBatchLimit } : {}),
      ...(options.vacuumPages !== undefined ? { vacuumPages: options.vacuumPages } : {}),
    });
  } catch (error) {
    options.logger.warn({ err: error }, "State GC failed to compact archived timeline rows");
  }

  let swarms: SwarmPruneResult | null = null;
  if (options.pruneSwarms) {
    try {
      const swarmCutoffIso = new Date(
        nowMs - (options.swarmRetentionMs ?? DEFAULT_SWARM_RETENTION_MS),
      ).toISOString();
      swarms = options.pruneSwarms(createArchivedOriginChecker(options.database, swarmCutoffIso), {
        limit: options.swarmRunLimit ?? DEFAULT_SWARM_RUN_LIMIT,
      });
    } catch (error) {
      options.logger.warn({ err: error }, "State GC failed to prune archived swarm artifacts");
    }
  }

  let workflows: WorkflowHistoryPruneResult | null = null;
  if (options.pruneWorkflows) {
    try {
      const workflowCutoffIso = new Date(
        nowMs - (options.workflowRetentionMs ?? DEFAULT_WORKFLOW_HISTORY_RETENTION_MS),
      ).toISOString();
      workflows = options.pruneWorkflows(
        createArchivedOriginChecker(options.database, workflowCutoffIso),
        { limit: options.workflowRunLimit ?? DEFAULT_WORKFLOW_RUN_LIMIT },
      );
    } catch (error) {
      options.logger.warn({ err: error }, "State GC failed to prune archived workflow history");
    }
  }

  let artifacts: ArtifactPruneResult = {
    removedProviderImages: 0,
    removedUploads: 0,
    removedVisuals: 0,
  };
  try {
    artifacts = pruneUnreferencedArtifacts({
      database: options.database,
      renHome: options.renHome,
      ...(options.visualsDir !== undefined ? { visualsDir: options.visualsDir } : {}),
      nowMs,
      ...(options.artifactRetentionMs !== undefined ? { ttlMs: options.artifactRetentionMs } : {}),
      ...(options.artifactFileLimit !== undefined ? { limit: options.artifactFileLimit } : {}),
    });
  } catch (error) {
    options.logger.warn({ err: error }, "State GC failed to prune unreferenced artifacts");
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
  return { handoffsRemoved, timeline, swarms, workflows, artifacts };
}

export function createStateGc(options: StateGcOptions) {
  let stopped = false;
  let cancelSchedule: (() => void) | null = null;
  const intervalMs = options.intervalMs ?? DEFAULT_STATE_GC_INTERVAL_MS;
  const schedule =
    options.schedule ??
    ((tick, ms) => {
      const timer = setInterval(tick, ms);
      timer.unref();
      return () => clearInterval(timer);
    });

  const runNow = (): StateGcPassResult | null => {
    if (stopped) return null;
    return runStateGcPass(options);
  };

  return {
    runNow,
    start() {
      if (stopped || cancelSchedule) return;
      runNow();
      cancelSchedule = schedule(() => {
        runNow();
      }, intervalMs);
    },
    stop() {
      stopped = true;
      cancelSchedule?.();
      cancelSchedule = null;
    },
  };
}
