import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { ForkSourceMetadata } from "@ren/protocol/messages";
import type { AgentTimelineRow } from "../../agent/agent-timeline-store-types.js";
import { projectTimelineRows, type ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import {
  materializeHandoffBundle,
  scopeTimelineRowsForCutoff,
  type HandoffBundleRef,
} from "./bundle-files.js";
import {
  curateHandoffSource,
  formatBundleHeaderLines,
  formatTimelineRevision,
  headTailTruncateText,
  sanitizeHeaderValue,
  sliceSafeHead,
  VERBATIM_HANDOFF_TOKEN_THRESHOLD,
} from "./curate-source.js";
import {
  escapeEnvelopeTags,
  formatInlineHandoffAttachment,
  type TextAgentAttachment,
} from "./escape-inline.js";
import { DEFAULT_HANDOFF_BUDGET_CHARS } from "./prepare-handoff.js";
import { renderUniformHandoff } from "./render-uniform.js";
import {
  captureWorkspaceGrounding,
  isWorkspaceGrounded,
  renderWorkspaceGroundingSection,
  type WorkspaceGrounding,
} from "./workspace-grounding.js";

export const DEFAULT_FORK_HANDOFF_BUDGET_CHARS = DEFAULT_HANDOFF_BUDGET_CHARS;

export interface UnifiedForkCursorBoundary {
  readonly timelineEpoch: string;
  readonly cursor: { readonly epoch: string; readonly seq: number };
}

export interface BuildUnifiedForkHandoffInput {
  readonly agentId: string;
  readonly rows: readonly (AgentTimelineRow | ProjectedTimelineRow)[];
  readonly epoch?: string | null;
  readonly retirementCount?: number;
  readonly cursorBoundary?: UnifiedForkCursorBoundary | null;
  readonly boundaryMessageId?: string | null;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly portable?: boolean;
  readonly workspace?: WorkspaceGrounding | null;
  readonly captureWorkspace?: boolean;
  readonly handoffsDir?: string;
  readonly budgetChars?: number;
  readonly verbatimTokenThreshold?: number;
  readonly includeRetrievalHint?: boolean;
  readonly onWarn?: (obj: Record<string, unknown>, message: string) => void;
}

interface UnifiedForkHandoffBase {
  readonly attachment: TextAgentAttachment;
  readonly itemCount: number;
  readonly boundaryCursor: { readonly epoch: string; readonly seq: number } | null;
  readonly boundaryMessageId: string | null;
  readonly mode: "verbatim" | "masked";
  readonly bundle?: HandoffBundleRef;
}

export type UnifiedForkHandoffResult =
  | (UnifiedForkHandoffBase & {
      readonly surface: "fork";
      readonly boundarySeq: number;
      readonly workspaceGrounded: false;
    })
  | (UnifiedForkHandoffBase & {
      readonly surface: "fresh_thread";
      readonly boundarySeq: null;
      readonly workspaceGrounded: boolean;
    });

function toProjectedRows(
  rows: readonly (AgentTimelineRow | ProjectedTimelineRow)[],
): ProjectedTimelineRow[] {
  let alreadyProjected = rows.length > 0;
  const projected: ProjectedTimelineRow[] = [];
  for (const row of rows) {
    if (!("seqStart" in row) || typeof row.seqStart !== "number") {
      alreadyProjected = false;
      break;
    }
    projected.push({
      seq: row.seq,
      seqStart: row.seqStart,
      seqEnd: row.seqEnd,
      sourceSeqRanges: row.sourceSeqRanges,
      collapsed: row.collapsed,
      timestamp: row.timestamp,
      ...(row.rejected === true ? { rejected: true } : {}),
      item: row.item,
    });
  }
  if (alreadyProjected) return projected;
  return projectTimelineRows({
    rows: rows.map((row) => ({
      seq: row.seq,
      timestamp: row.timestamp,
      ...(row.rejected === true ? { rejected: true } : {}),
      item: row.item,
    })),
    mode: "projected",
  }).map((entry) => ({
    ...entry,
    seq: entry.seqEnd,
  }));
}

function findMessageRowIndex(rows: readonly ProjectedTimelineRow[], messageId: string): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows.at(index);
    if (!row) continue;
    const item = row.item;
    if (item.type === "assistant_message" && item.messageId === messageId) {
      return index;
    }
    if (
      item.type === "user_message" &&
      (item.messageId === messageId || item.clientMessageId === messageId)
    ) {
      return index;
    }
  }
  return -1;
}

function resolveForkBoundarySelection(input: {
  readonly rows: readonly ProjectedTimelineRow[];
  readonly cursorBoundary?: UnifiedForkCursorBoundary | null;
  readonly boundaryMessageId?: string | null;
}): {
  readonly boundarySeq: number | null;
  readonly boundaryCursor: { readonly epoch: string; readonly seq: number } | null;
  readonly boundaryMessageId: string | null;
} {
  const boundaryCursor = input.cursorBoundary?.cursor ?? null;
  const boundaryMessageId = input.boundaryMessageId?.trim() || null;
  if (!boundaryCursor && !boundaryMessageId) {
    return {
      boundarySeq: null,
      boundaryCursor: null,
      boundaryMessageId: null,
    };
  }
  if (
    input.cursorBoundary &&
    input.cursorBoundary.cursor.epoch !== input.cursorBoundary.timelineEpoch
  ) {
    throw new Error("Selected timeline position is no longer available.");
  }
  const boundaryIndex = boundaryCursor
    ? input.rows.findIndex((row) => row.seqEnd === boundaryCursor.seq)
    : findMessageRowIndex(input.rows, boundaryMessageId ?? "");
  if (boundaryIndex < 0) {
    throw new Error(
      boundaryCursor
        ? "Selected timeline position is no longer available."
        : "Selected message is no longer available.",
    );
  }
  const matched = input.rows.at(boundaryIndex);
  return {
    boundarySeq: matched?.seqEnd ?? null,
    boundaryCursor,
    boundaryMessageId,
  };
}

function countNonEmptyUserMessages(rows: readonly ProjectedTimelineRow[]): number {
  let count = 0;
  for (const row of rows) {
    if (row.item.type === "user_message" && row.item.text.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

const PORTABLE_HANDOFF_PATH_PLACEHOLDER = "[source-host handoff path omitted]";

function stripTrailingSeparators(value: string): string {
  return value.replace(/[/\\]+$/u, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function buildShellAwarePrefixRegex(prefix: string): string {
  let out = "";
  for (const ch of prefix) {
    const escaped = escapeRegExp(ch);
    out += /[^a-zA-Z0-9/\\]/u.test(ch) ? `\\\\?${escaped}` : escaped;
  }
  return out;
}

function buildPortableHandoffPathPattern(handoffsDir: string | undefined): RegExp | null {
  const raw = typeof handoffsDir === "string" ? handoffsDir.trim() : "";
  if (!raw) return null;
  const prefixes = new Set<string>();
  const addPrefix = (candidate: string) => {
    const normalized = stripTrailingSeparators(candidate);
    if (normalized.length > 1) prefixes.add(normalized);
  };
  addPrefix(raw);
  const resolved = path.resolve(raw);
  addPrefix(resolved);
  try {
    let probe = resolved;
    const tailSegments: string[] = [];
    while (!existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      tailSegments.unshift(path.basename(probe));
      probe = parent;
    }
    if (existsSync(probe)) {
      addPrefix(path.join(realpathSync(probe), ...tailSegments));
    }
  } catch {
    void 0;
  }
  if (prefixes.size === 0) return null;
  const sorted = [...prefixes].sort((left, right) => right.length - left.length);
  const boundaryChars = String.raw`[/\\\s"'` + "`" + String.raw`<>)}\],;:|&]|\.(?=\s|$)`;
  const pathTailChar = String.raw`\\[^\r\n]|[^\s"'` + "`" + String.raw`<>)}\],;:|&.]|\.(?!\s|$)`;
  return new RegExp(
    `(?:${sorted.map(buildShellAwarePrefixRegex).join("|")})(?=$|${boundaryChars})(?:[/\\\\](?:${pathTailChar})*)?`,
    "gu",
  );
}

function scrubString(value: string, pattern: RegExp): string {
  pattern.lastIndex = 0;
  return pattern.test(value) ? value.replace(pattern, PORTABLE_HANDOFF_PATH_PLACEHOLDER) : value;
}

function scrubStringValues(value: unknown, pattern: RegExp): unknown {
  if (typeof value === "string") {
    return scrubString(value, pattern);
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next: unknown[] = [];
    for (const entry of value) {
      const scrubbed = scrubStringValues(entry, pattern);
      if (scrubbed !== entry) changed = true;
      next.push(scrubbed);
    }
    return changed ? next : value;
  }
  if (value !== null && typeof value === "object") {
    let changed = false;
    const record = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      const scrubbedKey = scrubString(key, pattern);
      const scrubbedEntry = scrubStringValues(entry, pattern);
      if (scrubbedKey !== key || scrubbedEntry !== entry) changed = true;
      let targetKey = scrubbedKey;
      if (Object.hasOwn(copy, targetKey)) {
        let suffix = 2;
        while (Object.hasOwn(copy, `${scrubbedKey}#${suffix}`)) suffix += 1;
        targetKey = `${scrubbedKey}#${suffix}`;
      }
      copy[targetKey] = scrubbedEntry;
    }
    return changed ? copy : value;
  }
  return value;
}

function scrubRowsForPortable(
  rows: readonly ProjectedTimelineRow[],
  pattern: RegExp | null,
): readonly ProjectedTimelineRow[] {
  if (!pattern) return rows;
  let changed = false;
  const next: ProjectedTimelineRow[] = [];
  for (const row of rows) {
    const scrubbedItem = scrubStringValues(row.item, pattern);
    if (scrubbedItem === row.item) {
      next.push(row);
    } else {
      changed = true;
      next.push({
        ...row,
        item: scrubbedItem as ProjectedTimelineRow["item"],
      });
    }
  }
  return changed ? next : rows;
}

function renderVerbatimForkEnvelope(input: {
  readonly agentId: string;
  readonly surface: "fork" | "fresh_thread";
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly epoch?: string | null;
  readonly boundarySeq: number | null;
  readonly workspace: WorkspaceGrounding | null;
  readonly body: string;
  readonly budgetChars: number;
  readonly includeRetrievalHint: boolean;
  readonly bundle: HandoffBundleRef | null;
  readonly forkSource?: ForkSourceMetadata;
}): TextAgentAttachment {
  const safeAgentId = sanitizeHeaderValue(input.agentId);
  const lead =
    input.surface === "fork"
      ? "Chat history forked from an earlier ren checkpoint."
      : "Chat history carried over from a previous ren thread.";
  const headerLines = [lead, `Source thread: ${safeAgentId}`];
  const title = sanitizeHeaderValue(input.agentTitle, 1_000);
  const cwd = sanitizeHeaderValue(input.cwd, 1_000);
  if (title) headerLines.push(`Conversation: ${title}`);
  if (cwd) headerLines.push(`Directory: ${cwd}`);
  if (input.epoch) headerLines.push(`Timeline epoch: ${sanitizeHeaderValue(input.epoch)}`);
  if (input.boundarySeq !== null) {
    headerLines.push(`Checkpoint cutoff: seq <= ${input.boundarySeq}`);
  }
  const isHistoricalCutoff = input.surface === "fork" || input.boundarySeq !== null;
  if (input.bundle) {
    headerLines.push(...formatBundleHeaderLines(input.bundle, input.boundarySeq));
  } else if (input.includeRetrievalHint && !isHistoricalCutoff) {
    headerLines.push(
      `If you need exact earlier logs or omitted details, call get_agent_activity({ agentId: ${JSON.stringify(safeAgentId)}, afterSeq, beforeSeq }).`,
    );
  }

  const wsSection = input.workspace ? renderWorkspaceGroundingSection(input.workspace) : null;
  const fullBody = [wsSection, input.body || "No chat history to display."]
    .filter(Boolean)
    .join("\n\n");
  const wrap = (body: string) =>
    `<chat-history-summary>\n${headerLines.join("\n")}\n\n${escapeEnvelopeTags(body)}\n</chat-history-summary>`;

  const attachmentOptions = input.forkSource ? { forkSource: input.forkSource } : undefined;
  const initial = formatInlineHandoffAttachment(wrap(fullBody), attachmentOptions);
  if (initial.text.length <= input.budgetChars) return initial;

  const overhead = formatInlineHandoffAttachment(wrap("")).text.length;
  const trimmed = headTailTruncateText(fullBody, Math.max(0, input.budgetChars - overhead)).text;
  const fitted = formatInlineHandoffAttachment(wrap(trimmed), attachmentOptions);
  if (fitted.text.length <= input.budgetChars) return fitted;
  return { ...fitted, text: sliceSafeHead(fitted.text, input.budgetChars) };
}

export async function buildUnifiedForkHandoff(
  input: BuildUnifiedForkHandoffInput,
): Promise<UnifiedForkHandoffResult> {
  const projected = toProjectedRows(input.rows);
  const selection = resolveForkBoundarySelection({
    rows: projected,
    ...(input.cursorBoundary !== undefined ? { cursorBoundary: input.cursorBoundary } : {}),
    ...(input.boundaryMessageId !== undefined
      ? { boundaryMessageId: input.boundaryMessageId }
      : {}),
  });

  const boundarySeq = selection.boundarySeq;
  const surface: "fork" | "fresh_thread" = boundarySeq !== null ? "fork" : "fresh_thread";
  const revision = formatTimelineRevision(input.epoch, input.retirementCount);
  const portable = input.portable === true;
  const budgetChars = input.budgetChars ?? DEFAULT_HANDOFF_BUDGET_CHARS;
  const threshold = input.verbatimTokenThreshold ?? VERBATIM_HANDOFF_TOKEN_THRESHOLD;
  const includeRetrievalHint = !portable && input.includeRetrievalHint !== false;
  const effectiveCwd = portable ? null : (input.cwd ?? null);

  let workspace: WorkspaceGrounding | null = null;
  if (!portable && boundarySeq === null) {
    if (input.workspace !== undefined) {
      workspace = input.workspace;
    } else if (input.captureWorkspace !== false && input.cwd) {
      workspace = await captureWorkspaceGrounding({ cwd: input.cwd });
    }
  }
  const workspaceGrounded = isWorkspaceGrounded(workspace);

  const validProjectedRows = scopeTimelineRowsForCutoff(projected);
  const scopedRows =
    boundarySeq === null
      ? validProjectedRows
      : scopeTimelineRowsForCutoff(validProjectedRows, { maxSeq: boundarySeq });
  const portablePathPattern = portable ? buildPortableHandoffPathPattern(input.handoffsDir) : null;
  const renderRows = scrubRowsForPortable(scopedRows, portablePathPattern);
  const curated = curateHandoffSource({ rows: renderRows });

  const rawTitle = typeof input.agentTitle === "string" ? input.agentTitle.trim() : "";
  const effectiveTitle =
    rawTitle.length > 0
      ? portablePathPattern
        ? scrubString(rawTitle, portablePathPattern)
        : rawTitle
      : null;
  const totalUserTurns = countNonEmptyUserMessages(validProjectedRows);
  const scopedUserTurns =
    boundarySeq === null ? totalUserTurns : countNonEmptyUserMessages(scopedRows);
  const forkSource: ForkSourceMetadata = {
    agentId: input.agentId,
    title: effectiveTitle,
    turnNumber: boundarySeq !== null ? (scopedUserTurns > 0 ? scopedUserTurns : null) : null,
    totalTurns: totalUserTurns > 0 ? totalUserTurns : null,
  };

  const materializeBundle = (): HandoffBundleRef | null => {
    if (portable || !input.handoffsDir || scopedRows.length === 0) return null;
    return materializeHandoffBundle({
      handoffsDir: input.handoffsDir,
      agentId: input.agentId,
      surface,
      rows: projected,
      epoch: revision,
      maxSeq: boundarySeq,
      agentTitle: input.agentTitle ?? null,
      cwd: effectiveCwd,
      ...(input.onWarn !== undefined ? { onWarn: input.onWarn } : {}),
    });
  };

  const buildResult = (base: UnifiedForkHandoffBase): UnifiedForkHandoffResult =>
    boundarySeq !== null
      ? {
          ...base,
          surface: "fork",
          boundarySeq,
          workspaceGrounded: false,
        }
      : {
          ...base,
          surface: "fresh_thread",
          boundarySeq: null,
          workspaceGrounded,
        };

  if (
    curated.estimatedTokens <= threshold &&
    !curated.truncatedForInput &&
    !curated.sourceTruncated
  ) {
    const wsLen = workspace ? (renderWorkspaceGroundingSection(workspace)?.length ?? 0) : 0;
    const fitsInlineWithoutBundle = curated.text.length + wsLen + 600 <= budgetChars;
    const bundle = fitsInlineWithoutBundle ? null : materializeBundle();
    const attachment = renderVerbatimForkEnvelope({
      agentId: input.agentId,
      surface,
      agentTitle: effectiveTitle,
      cwd: effectiveCwd,
      epoch: revision,
      boundarySeq,
      workspace,
      body: curated.text,
      budgetChars,
      includeRetrievalHint: includeRetrievalHint && !fitsInlineWithoutBundle,
      bundle,
      forkSource,
    });
    return buildResult({
      attachment,
      itemCount: curated.itemCount,
      boundaryCursor: selection.boundaryCursor,
      boundaryMessageId: selection.boundaryMessageId,
      mode: "verbatim",
      ...(bundle ? { bundle } : {}),
    });
  }

  const bundle = materializeBundle();
  const rendered = renderUniformHandoff({
    agentId: input.agentId,
    surface,
    rows: portable ? renderRows : projected,
    agentTitle: effectiveTitle,
    cwd: effectiveCwd,
    epoch: revision,
    maxSeq: boundarySeq,
    workspace,
    bundle,
    budgetChars,
    includeRetrievalHint,
  });

  return buildResult({
    attachment: {
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: rendered.attachmentText,
      forkSource,
    },
    itemCount: rendered.itemCount,
    boundaryCursor: selection.boundaryCursor,
    boundaryMessageId: selection.boundaryMessageId,
    mode: "masked",
    ...(bundle ? { bundle } : {}),
  });
}
