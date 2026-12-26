import type { AgentProvider } from "../../agent/agent-sdk-types.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import {
  describeToolCallLabel,
  extractToolOutputText,
  formatToolErrorSummary,
  scopeTimelineRowsForCutoff,
  type HandoffBundleRef,
  type HandoffSurface,
} from "./bundle-files.js";
import {
  extractInlineDeliveredMessage,
  formatBundleHeaderLines,
  headTailTruncateText,
  sanitizeHeaderValue,
  sliceSafeHead,
} from "./curate-source.js";
import { escapeEnvelopeTags, quoteSlashCommands } from "./escape-inline.js";
import { renderWorkspaceGroundingSection, type WorkspaceGrounding } from "./workspace-grounding.js";

export interface RenderUniformHandoffInput {
  readonly agentId: string;
  readonly surface: HandoffSurface;
  readonly rows: readonly ProjectedTimelineRow[];
  readonly fromProvider?: AgentProvider;
  readonly toProvider?: AgentProvider;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly epoch?: string | null;
  readonly maxSeq?: number | null;
  readonly workspace?: WorkspaceGrounding | null;
  readonly bundle?: HandoffBundleRef | null;
  readonly budgetChars: number;
  readonly includeRetrievalHint?: boolean;
}

export interface RenderedUniformHandoff {
  readonly text: string;
  readonly attachmentText: string;
  readonly itemCount: number;
  readonly dialogueCount: number;
  readonly toolCount: number;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  readonly truncated: boolean;
  readonly omittedReasons: readonly string[];
}

interface TimelineEntry {
  readonly seq: number;
  readonly kind: "user" | "assistant" | "tool" | "event";
  readonly prefix: string;
  readonly body: string;
}

function formatByteSize(chars: number): string {
  if (chars < 1_000) return `${chars} chars`;
  return `${(chars / 1_024).toFixed(1)} KB`;
}

function buildHeaderLines(
  input: RenderUniformHandoffInput,
  firstSeq: number | null,
  lastSeq: number | null,
): string[] {
  const safeAgentId = sanitizeHeaderValue(input.agentId);
  const lead =
    input.surface === "provider_switch" && input.fromProvider && input.toProvider
      ? `Chat history from this ren thread before switching from ${input.fromProvider} to ${input.toProvider}.`
      : input.surface === "fork"
        ? "Chat history forked from an earlier ren checkpoint."
        : input.surface === "fresh_thread"
          ? "Chat history carried over from a previous ren thread."
          : "Chat history from this ren thread.";
  const lines = [lead, `Source thread: ${safeAgentId}`];
  const title = sanitizeHeaderValue(input.agentTitle, 1_000);
  const cwd = sanitizeHeaderValue(input.cwd, 1_000);
  if (title) lines.push(`Conversation: ${title}`);
  if (cwd) lines.push(`Directory: ${cwd}`);
  if (input.epoch) lines.push(`Timeline epoch: ${sanitizeHeaderValue(input.epoch)}`);
  if (input.maxSeq !== undefined && input.maxSeq !== null) {
    lines.push(`Checkpoint cutoff: seq <= ${input.maxSeq}`);
  }
  const isHistoricalCutoff =
    input.surface === "fork" || (input.maxSeq !== undefined && input.maxSeq !== null);
  if (input.bundle) {
    lines.push(...formatBundleHeaderLines(input.bundle, input.maxSeq));
  } else if (input.includeRetrievalHint !== false && !isHistoricalCutoff) {
    const range = firstSeq !== null && lastSeq !== null ? ` (seq ${firstSeq}–${lastSeq})` : "";
    lines.push(
      `If you need exact earlier logs or omitted details${range}, call get_agent_activity({ agentId: ${JSON.stringify(safeAgentId)}, afterSeq, beforeSeq }).`,
    );
  }
  return lines;
}

function buildEntries(
  rows: readonly ProjectedTimelineRow[],
  bundle: HandoffBundleRef | null,
): {
  readonly entries: TimelineEntry[];
  readonly latestTodos: readonly { readonly text: string; readonly completed: boolean }[];
  readonly toolCount: number;
  readonly dialogueCount: number;
  readonly externalizedToolOutput: boolean;
  readonly unbackedToolOutput: boolean;
} {
  const entries: TimelineEntry[] = [];
  let latestTodos: Array<{ readonly text: string; readonly completed: boolean }> = [];
  let toolCount = 0;
  let dialogueCount = 0;
  let externalizedToolOutput = false;
  let unbackedToolOutput = false;

  for (const row of rows) {
    const seq = row.seqStart;
    const item = row.item;
    if (item.type === "user_message") {
      const text = item.text.trim();
      if (!text) continue;
      dialogueCount += 1;
      entries.push({ seq, kind: "user", prefix: `[seq ${seq}] [User] `, body: text });
      continue;
    }
    if (item.type === "assistant_message") {
      const text = item.text.trim();
      if (!text) continue;
      dialogueCount += 1;
      entries.push({ seq, kind: "assistant", prefix: `[seq ${seq}] [Assistant] `, body: text });
      continue;
    }
    if (item.type === "error") {
      const msg = item.message.trim();
      if (!msg) continue;
      entries.push({ seq, kind: "event", prefix: `[seq ${seq}] [Error] `, body: msg });
      continue;
    }
    if (item.type === "todo") {
      latestTodos = item.items
        .map((todo) => ({ text: todo.text.trim(), completed: todo.completed }))
        .filter((todo) => todo.text.length > 0);
      continue;
    }
    if (item.type === "provider_switch") {
      entries.push({
        seq,
        kind: "event",
        prefix: `[seq ${seq}] `,
        body: `Switched from ${item.fromProvider} to ${item.toProvider}.`,
      });
      continue;
    }
    if (item.type === "compaction") {
      entries.push({
        seq,
        kind: "event",
        prefix: `[seq ${seq}] `,
        body: `Compaction (${item.status}).`,
      });
      continue;
    }
    if (item.type === "tool_call") {
      const inlineDelivered = extractInlineDeliveredMessage(item);
      if (inlineDelivered) {
        dialogueCount += 1;
        entries.push({
          seq,
          kind: "user",
          prefix: `[seq ${seq}] ${inlineDelivered.label} `,
          body: inlineDelivered.body,
        });
        continue;
      }
      toolCount += 1;
      const label = describeToolCallLabel(item);
      const rawOutput = extractToolOutputText(item);
      const errText = formatToolErrorSummary(item.error);
      const outputChars = rawOutput.length > 0 ? rawOutput.length : errText.length;
      const outputPath = bundle?.outputPathBySeq.get(seq);
      if (outputChars > 0) {
        if (outputPath) externalizedToolOutput = true;
        else unbackedToolOutput = true;
      }

      let refPart = "";
      if (outputPath) {
        refPart =
          outputChars > 0
            ? ` (${formatByteSize(outputChars)} -> ${outputPath})`
            : ` (-> ${outputPath})`;
      } else if (outputChars > 0) {
        refPart = ` (${formatByteSize(outputChars)} omitted)`;
      }
      const errPart =
        item.status === "failed" || errText
          ? ` [FAILED${errText ? `: ${sliceSafeHead(errText.replace(/\s+/gu, " "), 160)}` : ""}]`
          : "";
      entries.push({
        seq,
        kind: "tool",
        prefix: `[seq ${seq}] `,
        body: `${label.summary}${errPart}${refPart}`,
      });
    }
  }

  return {
    entries,
    latestTodos,
    toolCount,
    dialogueCount,
    externalizedToolOutput,
    unbackedToolOutput,
  };
}

function renderTasksSection(
  todos: readonly { readonly text: string; readonly completed: boolean }[],
): string | null {
  if (todos.length === 0) return null;
  const open = todos.filter((todo) => !todo.completed);
  const doneCount = todos.length - open.length;
  const lines = ["## Tasks"];
  for (const todo of open) {
    lines.push(`- [ ] ${todo.text}`);
  }
  if (doneCount > 0) {
    lines.push(`- (${doneCount} completed task${doneCount === 1 ? "" : "s"})`);
  }
  return lines.join("\n");
}

function formatEntry(
  entry: TimelineEntry,
  options: { readonly assistantCap?: number; readonly allCap?: number },
): { readonly line: string; readonly truncated: boolean } {
  let limit: number | undefined;
  if (entry.kind === "assistant" && options.assistantCap !== undefined) {
    limit = options.assistantCap;
  }
  if (options.allCap !== undefined) {
    limit = limit !== undefined ? Math.min(limit, options.allCap) : options.allCap;
  }
  if (limit === undefined || entry.body.length <= limit) {
    return { line: `${entry.prefix}${entry.body}`, truncated: false };
  }
  const clipped = headTailTruncateText(entry.body, limit);
  return { line: `${entry.prefix}${clipped.text}`, truncated: clipped.truncated };
}

function strideSelect<T>(items: readonly T[], count: number): T[] {
  if (count <= 0 || items.length === 0) return [];
  if (count >= items.length) return [...items];
  if (count === 1) {
    const only = items.at(-1);
    return only !== undefined ? [only] : [];
  }
  const out: T[] = [];
  const step = (items.length - 1) / (count - 1);
  let lastIdx = -1;
  for (let i = 0; i < count; i += 1) {
    const idx = Math.min(items.length - 1, Math.round(i * step));
    if (idx === lastIdx) continue;
    lastIdx = idx;
    const item = items.at(idx);
    if (item !== undefined) out.push(item);
  }
  return out;
}

function wrapAndEscape(
  headerLines: readonly string[],
  body: string,
): { readonly text: string; readonly attachmentText: string } {
  const safeBody = escapeEnvelopeTags(body);
  const text = `<chat-history-summary>\n${headerLines.join("\n")}\n\n${safeBody}\n</chat-history-summary>`;
  return {
    text,
    attachmentText: quoteSlashCommands(text),
  };
}

export function renderUniformHandoff(input: RenderUniformHandoffInput): RenderedUniformHandoff {
  const budgetChars =
    typeof input.budgetChars === "number" &&
    Number.isFinite(input.budgetChars) &&
    input.budgetChars > 0
      ? Math.floor(input.budgetChars)
      : 0;
  const bundle = input.bundle ?? null;
  const scopedRows = scopeTimelineRowsForCutoff(input.rows, {
    maxSeq: input.maxSeq ?? null,
  });

  const {
    entries,
    latestTodos,
    toolCount,
    dialogueCount,
    externalizedToolOutput,
    unbackedToolOutput,
  } = buildEntries(scopedRows, bundle);
  const firstSeq = entries.at(0)?.seq ?? null;
  const lastSeq = entries.at(-1)?.seq ?? null;
  const headerLines = buildHeaderLines(input, firstSeq, lastSeq);
  const tasksSection = renderTasksSection(latestTodos);
  const baseOmittedReasons = new Set<string>();
  if (externalizedToolOutput) baseOmittedReasons.add("tool_outputs_externalized");
  if (unbackedToolOutput) baseOmittedReasons.add("tool_outputs_omitted");
  if (bundle?.truncated === true) baseOmittedReasons.add("bundle_size_limit");
  const lostToolOutput = unbackedToolOutput || bundle?.truncated === true;

  const assemble = (opts: {
    readonly selectedEntries: readonly TimelineEntry[];
    readonly includeDiffExcerpt: boolean;
    readonly includeTasks: boolean;
    readonly note?: string | null;
    readonly assistantCap?: number;
    readonly allCap?: number;
  }) => {
    const sections: string[] = [];
    if (input.workspace) {
      const ws = renderWorkspaceGroundingSection(input.workspace, opts.includeDiffExcerpt);
      if (ws) sections.push(ws);
    }
    if (opts.includeTasks && tasksSection) {
      sections.push(tasksSection);
    }
    const historyLines = ["## History"];
    if (opts.note) historyLines.push(opts.note);
    let anyClipped = false;
    for (const entry of opts.selectedEntries) {
      const formatted = formatEntry(entry, {
        ...(opts.assistantCap !== undefined ? { assistantCap: opts.assistantCap } : {}),
        ...(opts.allCap !== undefined ? { allCap: opts.allCap } : {}),
      });
      if (formatted.truncated) anyClipped = true;
      historyLines.push(formatted.line);
    }
    if (opts.selectedEntries.length === 0 && !opts.note) {
      historyLines.push("No chat history to display.");
    }
    sections.push(historyLines.join("\n\n"));
    const wrapped = wrapAndEscape(headerLines, sections.join("\n\n"));
    return { ...wrapped, anyClipped };
  };

  const full = assemble({
    selectedEntries: entries,
    includeDiffExcerpt: true,
    includeTasks: true,
  });
  if (full.attachmentText.length <= budgetChars) {
    return {
      text: full.text,
      attachmentText: full.attachmentText,
      itemCount: entries.length,
      dialogueCount,
      toolCount,
      firstSeq,
      lastSeq,
      truncated: lostToolOutput,
      omittedReasons: [...baseOmittedReasons],
    };
  }

  const nonToolEntries = entries.filter((entry) => entry.kind !== "tool");
  const droppedTools = entries.length - nonToolEntries.length;
  const droppedToolsNote =
    droppedTools > 0
      ? bundle
        ? `(${droppedTools} tool call${droppedTools === 1 ? "" : "s"} omitted inline; inspect ${bundle.indexPath}${bundle.outputsDir ? ` and ${bundle.outputsDir}` : ""})`
        : `(${droppedTools} tool call${droppedTools === 1 ? "" : "s"} omitted inline)`
      : null;

  if (droppedTools > 0) {
    const dialogueOnly = assemble({
      selectedEntries: nonToolEntries,
      includeDiffExcerpt: true,
      includeTasks: true,
      note: droppedToolsNote,
    });
    if (dialogueOnly.attachmentText.length <= budgetChars) {
      baseOmittedReasons.add("char_budget");
      return {
        text: dialogueOnly.text,
        attachmentText: dialogueOnly.attachmentText,
        itemCount: nonToolEntries.length,
        dialogueCount,
        toolCount,
        firstSeq,
        lastSeq,
        truncated: true,
        omittedReasons: [...baseOmittedReasons],
      };
    }
  }

  baseOmittedReasons.add("char_budget");

  const assistantLengths = nonToolEntries
    .filter((entry) => entry.kind === "assistant")
    .map((entry) => entry.body.length);
  const maxAssistantLen = assistantLengths.reduce((max, len) => Math.max(max, len), 0);

  if (maxAssistantLen > 120) {
    let lo = 120;
    let hi = maxAssistantLen;
    let best: { readonly text: string; readonly attachmentText: string } | null = null;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const attempt = assemble({
        selectedEntries: nonToolEntries,
        includeDiffExcerpt: false,
        includeTasks: true,
        note: droppedToolsNote,
        assistantCap: mid,
      });
      if (attempt.attachmentText.length <= budgetChars) {
        best = attempt;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best) {
      return {
        text: best.text,
        attachmentText: best.attachmentText,
        itemCount: nonToolEntries.length,
        dialogueCount,
        toolCount,
        firstSeq,
        lastSeq,
        truncated: true,
        omittedReasons: [...baseOmittedReasons],
      };
    }
  }

  const maxAnyLen = nonToolEntries.reduce((max, entry) => Math.max(max, entry.body.length), 0);
  if (nonToolEntries.length > 0 && maxAnyLen > 60) {
    let lo = 60;
    let hi = maxAnyLen;
    let best: { readonly text: string; readonly attachmentText: string } | null = null;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const attempt = assemble({
        selectedEntries: nonToolEntries,
        includeDiffExcerpt: false,
        includeTasks: true,
        note: droppedToolsNote,
        allCap: mid,
      });
      if (attempt.attachmentText.length <= budgetChars) {
        best = attempt;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best) {
      return {
        text: best.text,
        attachmentText: best.attachmentText,
        itemCount: nonToolEntries.length,
        dialogueCount,
        toolCount,
        firstSeq,
        lastSeq,
        truncated: true,
        omittedReasons: [...baseOmittedReasons],
      };
    }
  }

  if (nonToolEntries.length > 1) {
    let lo = 1;
    let hi = nonToolEntries.length;
    let best: {
      readonly text: string;
      readonly attachmentText: string;
      readonly count: number;
    } | null = null;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const sampled = strideSelect(nonToolEntries, mid);
      const omittedTurns = nonToolEntries.length - sampled.length;
      const sampleNote = bundle
        ? `(Showing ${sampled.length} of ${nonToolEntries.length} dialogue turns evenly across seq ${firstSeq ?? 0}–${lastSeq ?? 0}; read ${bundle.conversationPath} for all turns)`
        : `(Showing ${sampled.length} of ${nonToolEntries.length} dialogue turns evenly; ${omittedTurns} omitted)`;
      const attempt = assemble({
        selectedEntries: sampled,
        includeDiffExcerpt: false,
        includeTasks: false,
        note: sampleNote,
        allCap: 60,
      });
      if (attempt.attachmentText.length <= budgetChars) {
        best = { ...attempt, count: sampled.length };
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best) {
      return {
        text: best.text,
        attachmentText: best.attachmentText,
        itemCount: best.count,
        dialogueCount,
        toolCount,
        firstSeq,
        lastSeq,
        truncated: true,
        omittedReasons: [...baseOmittedReasons],
      };
    }
  }

  const minimal = assemble({
    selectedEntries: [],
    includeDiffExcerpt: false,
    includeTasks: false,
    note: bundle
      ? `(History omitted inline for budget; inspect ${bundle.conversationPath})`
      : "(History omitted inline for budget)",
  });
  if (minimal.attachmentText.length <= budgetChars) {
    return {
      text: minimal.text,
      attachmentText: minimal.attachmentText,
      itemCount: 0,
      dialogueCount,
      toolCount,
      firstSeq,
      lastSeq,
      truncated: true,
      omittedReasons: [...baseOmittedReasons],
    };
  }

  const clamped = sliceSafeHead(minimal.attachmentText, budgetChars);
  return {
    text: clamped,
    attachmentText: clamped,
    itemCount: 0,
    dialogueCount,
    toolCount,
    firstSeq,
    lastSeq,
    truncated: true,
    omittedReasons: [...baseOmittedReasons],
  };
}
