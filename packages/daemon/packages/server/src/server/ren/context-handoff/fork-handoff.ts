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
import { renderUniformHandoff } from "./render-uniform.js";
import {
  captureWorkspaceGrounding,
  isWorkspaceGrounded,
  renderWorkspaceGroundingSection,
  type WorkspaceGrounding,
} from "./workspace-grounding.js";

export const DEFAULT_FORK_HANDOFF_BUDGET_CHARS = 60_000;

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

  const initial = formatInlineHandoffAttachment(wrap(fullBody));
  if (initial.text.length <= input.budgetChars) return initial;

  const overhead = formatInlineHandoffAttachment(wrap("")).text.length;
  const trimmed = headTailTruncateText(fullBody, Math.max(0, input.budgetChars - overhead)).text;
  const fitted = formatInlineHandoffAttachment(wrap(trimmed));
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
  const budgetChars = input.budgetChars ?? DEFAULT_FORK_HANDOFF_BUDGET_CHARS;
  const threshold = input.verbatimTokenThreshold ?? VERBATIM_HANDOFF_TOKEN_THRESHOLD;
  const includeRetrievalHint = input.includeRetrievalHint !== false;

  let workspace: WorkspaceGrounding | null = null;
  if (boundarySeq === null) {
    if (input.workspace !== undefined) {
      workspace = input.workspace;
    } else if (input.captureWorkspace !== false && input.cwd) {
      workspace = await captureWorkspaceGrounding({ cwd: input.cwd });
    }
  }
  const workspaceGrounded = isWorkspaceGrounded(workspace);

  const scopedRows = scopeTimelineRowsForCutoff(projected, {
    maxSeq: boundarySeq,
  });
  const curated = curateHandoffSource({ rows: scopedRows });

  const materializeBundle = (): HandoffBundleRef | null => {
    if (!input.handoffsDir || scopedRows.length === 0) return null;
    return materializeHandoffBundle({
      handoffsDir: input.handoffsDir,
      agentId: input.agentId,
      surface,
      rows: projected,
      epoch: revision,
      maxSeq: boundarySeq,
      agentTitle: input.agentTitle ?? null,
      cwd: input.cwd ?? null,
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
      agentTitle: input.agentTitle ?? null,
      cwd: input.cwd ?? null,
      epoch: revision,
      boundarySeq,
      workspace,
      body: curated.text,
      budgetChars,
      includeRetrievalHint: includeRetrievalHint && !fitsInlineWithoutBundle,
      bundle,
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
    rows: projected,
    agentTitle: input.agentTitle ?? null,
    cwd: input.cwd ?? null,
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
    },
    itemCount: rendered.itemCount,
    boundaryCursor: selection.boundaryCursor,
    boundaryMessageId: selection.boundaryMessageId,
    mode: "masked",
    ...(bundle ? { bundle } : {}),
  });
}
