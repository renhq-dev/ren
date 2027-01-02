import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { ForkSourceMetadata } from "@ren/protocol/messages";
import { isRecord } from "@ren/protocol/ren/records";
import type { AgentTimelineRow } from "../../agent/agent-timeline-store-types.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import type { HandoffBundleRef } from "./bundle-files.js";
import {
  buildHandoffHeaderLines,
  type HandoffHeaderInput,
  scopedHandoffRows,
  type HandoffRows,
  formatHandoffEnvelope,
  formatTimelineRevision,
  headTailTruncateText,
  isValidTimelineItem,
  normalizeProjectedTimelineRows,
  sliceSafeHead,
} from "./curate-source.js";
import {
  chatHistoryAttachment,
  formatInlineHandoffAttachment,
  type TextAgentAttachment,
} from "./escape-inline.js";
import { prepareHistory, type HandoffOptions } from "./prepare-handoff.js";
import {
  captureWorkspaceGrounding,
  isWorkspaceGrounded,
  renderWorkspaceGroundingSection,
} from "./workspace-grounding.js";

interface UnifiedForkCursorBoundary {
  readonly timelineEpoch: string;
  readonly cursor: { readonly epoch: string; readonly seq: number };
}

interface BuildUnifiedForkHandoffInput extends HandoffOptions {
  readonly rows:
    | readonly (AgentTimelineRow | ProjectedTimelineRow)[]
    | AsyncIterable<ProjectedTimelineRow>;
  readonly epoch?: string | null;
  readonly retirementCount?: number;
  readonly cursorBoundary?: UnifiedForkCursorBoundary | null;
  readonly boundaryMessageId?: string | null;
  readonly portable?: boolean;
}

interface UnifiedForkHandoffBase {
  readonly attachment: TextAgentAttachment;
  readonly itemCount: number;
  readonly boundaryCursor: { readonly epoch: string; readonly seq: number } | null;
  readonly boundaryMessageId: string | null;
  readonly mode: "verbatim" | "masked";
  readonly bundle?: HandoffBundleRef;
}

type UnifiedForkHandoffResult =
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

async function resolveForkBoundarySelection(
  input: BuildUnifiedForkHandoffInput,
  rows: HandoffRows,
) {
  const boundaryCursor = input.cursorBoundary?.cursor ?? null;
  const boundaryMessageId = input.boundaryMessageId?.trim() || null;
  if (input.cursorBoundary && boundaryCursor?.epoch !== input.cursorBoundary.timelineEpoch) {
    throw new Error("Selected timeline position is no longer available.");
  }
  if (!boundaryCursor && !boundaryMessageId) {
    return { boundaryCursor, boundaryMessageId, boundarySeq: null, totalUserTurns: null };
  }
  let boundarySeq: number | null = null;
  let totalUserTurns = 0;
  for await (const { item, seqEnd } of scopedHandoffRows(rows)) {
    if (item.type === "user_message" && item.text.trim()) totalUserTurns++;
    if (
      boundaryCursor
        ? seqEnd === boundaryCursor.seq
        : (item.type === "assistant_message" && item.messageId === boundaryMessageId) ||
          (item.type === "user_message" &&
            (item.messageId === boundaryMessageId || item.clientMessageId === boundaryMessageId))
    )
      boundarySeq = seqEnd;
  }
  if (boundarySeq === null) {
    throw new Error(
      boundaryCursor
        ? "Selected timeline position is no longer available."
        : "Selected message is no longer available.",
    );
  }
  return { boundarySeq, boundaryCursor, boundaryMessageId, totalUserTurns };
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
  return value.replace(pattern, PORTABLE_HANDOFF_PATH_PLACEHOLDER);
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
  if (isRecord(value)) {
    let changed = false;
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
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

function scrubRowsForPortable(rows: HandoffRows, pattern: RegExp | null): HandoffRows {
  if (!pattern) return rows;
  return {
    async *[Symbol.asyncIterator]() {
      for await (const row of rows) {
        const scrubbed = scrubStringValues(row.item, pattern);
        yield scrubbed === row.item || !isValidTimelineItem(scrubbed)
          ? row
          : { ...row, item: scrubbed };
      }
    },
  };
}

function renderVerbatimForkEnvelope(
  header: HandoffHeaderInput,
  fullBody: string,
  budgetChars: number,
  forkSource: ForkSourceMetadata,
): TextAgentAttachment {
  const headerLines = buildHandoffHeaderLines(header);
  const wrap = (body: string) =>
    formatInlineHandoffAttachment(formatHandoffEnvelope(headerLines, body), { forkSource });
  const initial = wrap(fullBody);
  if (initial.text.length <= budgetChars) return initial;
  const trimmed = headTailTruncateText(
    fullBody,
    Math.max(0, budgetChars - wrap("").text.length),
  ).text;
  const fitted = wrap(trimmed);
  if (fitted.text.length <= budgetChars) return fitted;
  return { ...fitted, text: sliceSafeHead(fitted.text, budgetChars) };
}

export async function buildUnifiedForkHandoff(
  input: BuildUnifiedForkHandoffInput,
): Promise<UnifiedForkHandoffResult> {
  const projected =
    Symbol.asyncIterator in input.rows ? input.rows : normalizeProjectedTimelineRows(input.rows);
  const { boundarySeq, boundaryCursor, boundaryMessageId, totalUserTurns } =
    await resolveForkBoundarySelection(input, projected);
  const { portable, handoffsDir, ...options } = input;
  const pattern = portable ? buildPortableHandoffPathPattern(handoffsDir) : null;
  const title = typeof input.agentTitle === "string" ? input.agentTitle.trim() || null : null;
  const agentTitle = title && pattern ? scrubString(title, pattern) : title;
  const cwd = portable ? null : (input.cwd ?? null);
  const workspace =
    boundarySeq === null && input.captureWorkspace !== false && cwd
      ? await captureWorkspaceGrounding({ cwd })
      : null;
  const boundary =
    boundarySeq === null
      ? ({
          surface: "fresh_thread",
          boundarySeq,
          workspaceGrounded: isWorkspaceGrounded(workspace),
        } as const)
      : ({ surface: "fork", boundarySeq, workspaceGrounded: false } as const);
  const header = {
    agentId: input.agentId,
    surface: boundary.surface,
    agentTitle,
    cwd,
    epoch: formatTimelineRevision(input.epoch, input.retirementCount),
    maxSeq: boundarySeq,
    includeRetrievalHint: !portable,
  };
  const scopedRows = scopedHandoffRows(projected, boundarySeq);
  const history = await prepareHistory({
    ...options,
    ...header,
    workspace,
    rows: scrubRowsForPortable(scopedRows, pattern),
    ...(!portable && handoffsDir ? { handoffsDir } : {}),
  });
  const { curated, budgetChars } = history;
  const forkSource: ForkSourceMetadata = {
    agentId: input.agentId,
    title: agentTitle,
    turnNumber: boundarySeq !== null && curated.userTurns ? curated.userTurns : null,
    totalTurns: (totalUserTurns ?? curated.userTurns) || null,
  };
  const base = { ...boundary, boundaryCursor, boundaryMessageId };

  if (history.verbatim) {
    const section = workspace && renderWorkspaceGroundingSection(workspace);
    const fits = curated.text.length + (section?.length ?? 0) + 600 <= budgetChars;
    const bundle = fits ? null : await history.materialize();
    const body = [section, curated.text || "No chat history to display."]
      .filter(Boolean)
      .join("\n\n");
    return {
      ...base,
      attachment: renderVerbatimForkEnvelope(
        { ...header, includeRetrievalHint: !portable && !fits, bundle },
        body,
        budgetChars,
        forkSource,
      ),
      itemCount: curated.itemCount,
      mode: "verbatim",
      ...(bundle ? { bundle } : {}),
    };
  }

  const rendered = await history.masked();
  return {
    ...base,
    attachment: chatHistoryAttachment(rendered.attachmentText, forkSource),
    itemCount: rendered.itemCount,
    mode: "masked",
    ...(rendered.bundle ? { bundle: rendered.bundle } : {}),
  };
}
